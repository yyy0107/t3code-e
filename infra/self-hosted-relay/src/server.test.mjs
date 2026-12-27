// oxlint-disable t3code/no-wall-clock-in-tests -- integration test verifies live JWT exp/iat against real server clock
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  base64UrlEncode,
  computeJwkThumbprint,
  generateEd25519KeyPair,
  hashPassword,
  sha256Base64Url,
  signEd25519Jwt,
  verifyEd25519Jwt,
} from "./crypto.mjs";
import { createSelfHostedRelayServer } from "./server.mjs";
import { RelayStore } from "./store.mjs";
import {
  RawWebSocket,
  acceptWebSocketUpgrade,
  decodeTunnelPacket,
  encodeTunnelPacket,
} from "./tunnel.mjs";

function makeDpopSigner() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const thumbprint = computeJwkThumbprint(jwk);
  return {
    thumbprint,
    sign({ method, url, accessToken }) {
      const header = { alg: "ES256", typ: "dpop+jwt", jwk };
      const payload = {
        htm: method.toUpperCase(),
        htu: url,
        iat: Math.floor(Date.now() / 1000),
        jti: NodeCrypto.randomUUID(),
        ...(accessToken ? { ath: sha256Base64Url(accessToken) } : {}),
      };
      const input = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
      const sig = NodeCrypto.sign("sha256", Buffer.from(input, "utf8"), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      });
      return `${input}.${base64UrlEncode(sig)}`;
    },
  };
}

async function loginWithToken(origin, token, deviceLabel = "Test Client") {
  const res = await fetch(`${origin}/v1/self-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, deviceLabel }),
  });
  const json = await res.json();
  return { status: res.status, headers: res.headers, json };
}

NodeTest.test("token-only auth, rotation, logout, and shared pool across two clients", async () => {
  const relay = createSelfHostedRelayServer({
    dbPath: ":memory:",
    relayToken: "super-secret-relay-token",
  });
  await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
  const relayPort = relay.server.address().port;
  const relayOrigin = `http://127.0.0.1:${relayPort}`;

  const envKeys = generateEd25519KeyPair();
  const environmentId = "env_test_mac";
  let pinnedMintKeyPem = null;

  const mockEnvServer = NodeHttp.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const now = Math.floor(Date.now() / 1000);

    if (req.url === "/api/t3-connect/health") {
      const verified = verifyEd25519Jwt({
        token: body.proof,
        publicKeyPem: pinnedMintKeyPem,
        expectedTyp: "t3-cloud-health+jwt",
        expectedIssuer: relayOrigin,
        expectedAudience: `t3-env:${environmentId}`,
      });
      NodeAssert.equal(verified.payload.sub, relay.workspaceId);
      const descriptor = {
        environmentId,
        label: "Studio Mac",
        platform: { os: "darwin", arch: "arm64" },
      };
      const checkedAt = new Date().toISOString();
      const proof = signEd25519Jwt({
        privateKeyPem: envKeys.privateKeyPem,
        typ: "t3-env-health+jwt",
        payload: {
          iss: `t3-env:${environmentId}`,
          aud: relayOrigin,
          sub: environmentId,
          jti: NodeCrypto.randomUUID(),
          iat: now,
          exp: now + 300,
          environmentId,
          requestNonce: verified.payload.nonce,
          status: "online",
          descriptor,
          checkedAt,
        },
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      const metrics = verified.payload.refreshMetrics
        ? { sampledAt: checkedAt, cpuPercent: 42, memoryUsedBytes: 1024, memoryTotalBytes: 4096 }
        : null;
      res.end(
        JSON.stringify({ environmentId, status: "online", descriptor, checkedAt, proof, metrics }),
      );
      return;
    }

    if (req.url === "/api/t3-connect/mint-credential") {
      const verified = verifyEd25519Jwt({
        token: body.proof,
        publicKeyPem: pinnedMintKeyPem,
        expectedTyp: "t3-cloud-mint+jwt",
        expectedIssuer: relayOrigin,
        expectedAudience: `t3-env:${environmentId}`,
      });
      NodeAssert.equal(verified.payload.sub, relay.workspaceId);
      const credential = "bootstrap-cred-xyz";
      const expiresAt = new Date((now + 120) * 1000).toISOString();
      const proof = signEd25519Jwt({
        privateKeyPem: envKeys.privateKeyPem,
        typ: "t3-env-mint+jwt",
        payload: {
          iss: `t3-env:${environmentId}`,
          aud: relayOrigin,
          sub: environmentId,
          jti: NodeCrypto.randomUUID(),
          iat: now,
          exp: now + 120,
          environmentId,
          clientProofKeyThumbprint: verified.payload.clientProofKeyThumbprint,
          requestNonce: verified.payload.nonce,
          credential,
        },
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ credential, expiresAt, proof }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => mockEnvServer.listen(0, "127.0.0.1", resolve));
  const envOrigin = `http://127.0.0.1:${mockEnvServer.address().port}`;
  const envWsOrigin = `ws://127.0.0.1:${mockEnvServer.address().port}`;

  try {
    // 1. Login with invalid token fails with 401 invalid_token
    const badLogin = await loginWithToken(relayOrigin, "wrong-token");
    NodeAssert.equal(badLogin.status, 401);
    NodeAssert.equal(badLogin.json.code, "invalid_token");

    // 2. Client A logs in with valid token
    const loginA = await loginWithToken(relayOrigin, "super-secret-relay-token", "Client A Mac");
    NodeAssert.equal(loginA.status, 200);
    NodeAssert.equal(loginA.json.user.id, relay.workspaceId);
    NodeAssert.equal(loginA.json.user.username, "self-hosted");
    NodeAssert.equal(loginA.json.user.displayName, `127.0.0.1:${relayPort}`);
    NodeAssert.ok(loginA.json.accessToken);
    NodeAssert.ok(loginA.json.refreshToken);

    // 3. Refresh token rotates and revokes old refresh token
    const refreshRes = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: loginA.json.refreshToken }),
    });
    NodeAssert.equal(refreshRes.status, 200);
    const refreshed = await refreshRes.json();
    NodeAssert.notEqual(refreshed.refreshToken, loginA.json.refreshToken);
    NodeAssert.equal(refreshed.user.id, relay.workspaceId);

    // Immediate retry within the rotation grace window returns the same replacement token
    const replayRefresh = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: loginA.json.refreshToken }),
    });
    NodeAssert.equal(replayRefresh.status, 200);
    const replayed = await replayRefresh.json();
    NodeAssert.equal(replayed.refreshToken, refreshed.refreshToken);

    const bearerA = refreshed.accessToken;

    // 4. Client A links host + registers mobile device
    const challengeRes = await fetch(`${relayOrigin}/v1/client/environment-link-challenges`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearerA}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    NodeAssert.equal(challengeRes.status, 200);
    const { challenge } = await challengeRes.json();

    const now = Math.floor(Date.now() / 1000);
    const linkProof = signEd25519Jwt({
      privateKeyPem: envKeys.privateKeyPem,
      typ: "t3-env-link+jwt",
      payload: {
        iss: `t3-env:${environmentId}`,
        aud: relayOrigin,
        sub: environmentId,
        jti: NodeCrypto.randomUUID(),
        iat: now,
        exp: now + 300,
        challenge,
        descriptor: {
          environmentId,
          label: "Studio Mac",
          platform: { os: "darwin", arch: "arm64" },
        },
        environmentId,
        environmentPublicKey: envKeys.publicKeyPem,
        endpoint: {
          httpBaseUrl: envOrigin,
          wsBaseUrl: envWsOrigin,
          providerKind: "manual",
        },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: mockEnvServer.address().port },
        scopes: ["agent_activity_notifications"],
      },
    });

    const linkRes = await fetch(`${relayOrigin}/v1/client/environment-links`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearerA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ proof: linkProof }),
    });
    NodeAssert.equal(linkRes.status, 200);
    const linked = await linkRes.json();
    NodeAssert.equal(linked.ok, true);
    NodeAssert.equal(linked.cloudUserId, relay.workspaceId);
    pinnedMintKeyPem = linked.cloudMintPublicKey;

    // Register a mobile device via DPoP from Client A
    const dpopA = makeDpopSigner();
    const tokenUrl = `${relayOrigin}/v1/client/dpop-token`;
    const dpopARes = await fetch(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        DPoP: dpopA.sign({ method: "POST", url: tokenUrl }),
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: bearerA,
        subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        resource: relayOrigin,
        scope: "environment:connect environment:status mobile:registration",
        client_id: "t3-mobile-a",
      }),
    });
    NodeAssert.equal(dpopARes.status, 200);
    const dpopAToken = await dpopARes.json();

    const regDevUrl = `${relayOrigin}/v1/mobile/devices`;
    const regDevRes = await fetch(regDevUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `DPoP ${dpopAToken.access_token}`,
        DPoP: dpopA.sign({ method: "POST", url: regDevUrl, accessToken: dpopAToken.access_token }),
      },
      body: JSON.stringify({
        deviceId: "dev_shared_pixel",
        label: "Shared Pixel 9",
        platform: "android",
        androidApiLevel: 35,
        appVersion: "1.2.0",
      }),
    });
    NodeAssert.equal(regDevRes.status, 200);

    // 5. Client B logs in with the same server token (also tests legacy `password` field fallback)
    const loginBRes = await fetch(`${relayOrigin}/v1/self-auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        password: "super-secret-relay-token",
        deviceLabel: "Client B iPhone",
      }),
    });
    NodeAssert.equal(loginBRes.status, 200);
    const loginB = await loginBRes.json();
    const bearerB = loginB.accessToken;

    // Browser Effect HttpClient sends b3 + traceparent on traced relay requests
    const preflightRes = await fetch(`${relayOrigin}/v1/environments`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization, b3, traceparent",
      },
    });
    NodeAssert.equal(preflightRes.status, 204);
    const allowedHeaders = (preflightRes.headers.get("access-control-allow-headers") || "")
      .toLowerCase()
      .split(",")
      .map((header) => header.trim());
    NodeAssert.ok(allowedHeaders.includes("b3"));
    NodeAssert.ok(allowedHeaders.includes("traceparent"));

    // Client B sees the SAME linked host, mobile devices, and both sessions
    const listEnvsB = await (
      await fetch(`${relayOrigin}/v1/environments`, {
        headers: { Authorization: `Bearer ${bearerB}` },
      })
    ).json();
    NodeAssert.equal(listEnvsB.environments.length, 1);
    NodeAssert.equal(listEnvsB.environments[0].environmentId, environmentId);

    const listDevsB = await (
      await fetch(`${relayOrigin}/v2/client/devices`, {
        headers: { Authorization: `Bearer ${bearerB}` },
      })
    ).json();
    NodeAssert.equal(listDevsB.devices.length, 1);
    NodeAssert.equal(listDevsB.devices[0].deviceId, "dev_shared_pixel");
    const removeUrl = `${relayOrigin}/v2/client/devices/dev_shared_pixel`;
    NodeAssert.equal((await fetch(removeUrl, { method: "DELETE" })).status, 401);
    NodeAssert.equal(relay.store.listMobileDevices().length, 1);
    const removed = await fetch(removeUrl, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${bearerB}` },
    });
    NodeAssert.equal(removed.status, 200);
    NodeAssert.deepEqual(relay.store.listMobileDevices(), []);

    const sessionsB = await (
      await fetch(`${relayOrigin}/admin/api/sessions`, {
        headers: { Authorization: `Bearer ${bearerB}` },
      })
    ).json();
    NodeAssert.equal(sessionsB.sessions.length, 2);

    // Client B exchanges DPoP token and checks status + connects to Client A's linked host
    const dpopB = makeDpopSigner();
    const dpopBRes = await fetch(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        DPoP: dpopB.sign({ method: "POST", url: tokenUrl }),
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: bearerB,
        subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        resource: relayOrigin,
        scope: "environment:connect environment:status",
        client_id: "t3-mobile-b",
      }),
    });
    NodeAssert.equal(dpopBRes.status, 200);
    const dpopBToken = await dpopBRes.json();

    const statusUrl = `${relayOrigin}/v1/environments/${environmentId}/status`;
    const statusRes = await fetch(statusUrl, {
      method: "POST",
      headers: {
        Authorization: `DPoP ${dpopBToken.access_token}`,
        DPoP: dpopB.sign({ method: "POST", url: statusUrl, accessToken: dpopBToken.access_token }),
      },
    });
    NodeAssert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    NodeAssert.equal(statusBody.status, "online");
    NodeAssert.equal(statusBody.descriptor.label, "Studio Mac");
    NodeAssert.equal(statusBody.metrics, null);
    const freshStatus = await fetch(`${statusUrl}?refreshMetrics=1`, {
      method: "POST",
      headers: {
        Authorization: `DPoP ${dpopBToken.access_token}`,
        DPoP: dpopB.sign({ method: "POST", url: statusUrl, accessToken: dpopBToken.access_token }),
      },
    });
    NodeAssert.equal((await freshStatus.json()).metrics.cpuPercent, 42);

    const connectUrl = `${relayOrigin}/v1/environments/${environmentId}/connect`;
    const connectRes = await fetch(connectUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `DPoP ${dpopBToken.access_token}`,
        DPoP: dpopB.sign({ method: "POST", url: connectUrl, accessToken: dpopBToken.access_token }),
      },
      body: JSON.stringify({ clientProofKeyThumbprint: dpopB.thumbprint }),
    });
    NodeAssert.equal(connectRes.status, 200);
    const connected = await connectRes.json();
    NodeAssert.equal(connected.credential, "bootstrap-cred-xyz");
    NodeAssert.equal(connected.endpoint.httpBaseUrl, envOrigin);

    // 6. Logout revokes Client B's refresh token
    const logoutRes = await fetch(`${relayOrigin}/v1/self-auth/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: loginB.refreshToken }),
    });
    NodeAssert.equal(logoutRes.status, 200);
    const refreshAfterLogout = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: loginB.refreshToken }),
    });
    NodeAssert.equal(refreshAfterLogout.status, 401);

    // 7. Rotate access token via POST /v1/self-auth/token -> revokes remaining refresh tokens
    const badRotate = await fetch(`${relayOrigin}/v1/self-auth/token`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearerA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ currentToken: "wrong-token", newToken: "new-relay-token-2026" }),
    });
    NodeAssert.equal(badRotate.status, 401);

    const rotateRes = await fetch(`${relayOrigin}/v1/self-auth/token`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearerA}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        currentToken: "super-secret-relay-token",
        newToken: "new-relay-token-2026",
      }),
    });
    NodeAssert.equal(rotateRes.status, 200);

    // Old token no longer works; old refresh token revoked; new token succeeds
    const oldTokenLogin = await loginWithToken(relayOrigin, "super-secret-relay-token");
    NodeAssert.equal(oldTokenLogin.status, 401);

    const oldRefreshAfterRotate = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: refreshed.refreshToken }),
    });
    NodeAssert.equal(oldRefreshAfterRotate.status, 401);

    const newTokenLogin = await loginWithToken(relayOrigin, "new-relay-token-2026");
    NodeAssert.equal(newTokenLogin.status, 200);
  } finally {
    await new Promise((resolve) => mockEnvServer.close(resolve));
    await relay.close();
  }
});

NodeTest.test(
  "legacy DB migration preserves workspaceId, password_hash as relay token, legacy host sub, and CLI commands",
  async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-mig-"));
    const dbPath = NodePath.join(tmpDir, "legacy.sqlite");
    const cliPath = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "./cli.mjs",
    );

    const envKeys = generateEd25519KeyPair();
    let relayOrigin = "";
    let observedHealthSub = null;
    let relayMintPubKey = null;

    const mockEnvServer = NodeHttp.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const now = Math.floor(Date.now() / 1000);
      if (req.url === "/api/t3-connect/health") {
        const verified = verifyEd25519Jwt({
          token: body.proof,
          publicKeyPem: relayMintPubKey,
          expectedTyp: "t3-cloud-health+jwt",
          expectedIssuer: relayOrigin,
          expectedAudience: "t3-env:env_legacy_host",
        });
        observedHealthSub = verified.payload.sub;
        const proof = signEd25519Jwt({
          privateKeyPem: envKeys.privateKeyPem,
          typ: "t3-env-health+jwt",
          payload: {
            iss: "t3-env:env_legacy_host",
            aud: relayOrigin,
            sub: "env_legacy_host",
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 300,
            environmentId: "env_legacy_host",
            requestNonce: verified.payload.nonce,
            status: "online",
            descriptor: { environmentId: "env_legacy_host", label: "Legacy Host" },
            checkedAt: new Date().toISOString(),
          },
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ environmentId: "env_legacy_host", status: "online", proof }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => mockEnvServer.listen(0, "127.0.0.1", resolve));
    const envOrigin = `http://127.0.0.1:${mockEnvServer.address().port}`;

    try {
      // Create a legacy multi-user DB with FK constraints referencing users(id)
      const legacyDb = new NodeSqlite.DatabaseSync(dbPath);
      legacyDb.exec("PRAGMA foreign_keys = ON;");
      legacyDb.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          disabled INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE refresh_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          device_label TEXT,
          expires_at INTEGER NOT NULL,
          revoked_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE environment_links (
          environment_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          label TEXT NOT NULL,
          http_base_url TEXT NOT NULL,
          ws_base_url TEXT NOT NULL,
          provider_kind TEXT NOT NULL,
          environment_public_key TEXT NOT NULL,
          environment_credential_hash TEXT NOT NULL,
          hold_webhooks_while_offline INTEGER NOT NULL DEFAULT 0,
          live_activities_enabled INTEGER NOT NULL DEFAULT 0,
          linked_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE mobile_devices (
          device_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          label TEXT NOT NULL,
          platform TEXT NOT NULL,
          ios_major_version INTEGER,
          android_api_level INTEGER,
          app_version TEXT,
          notifications_json TEXT NOT NULL,
          live_activities_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, device_id)
        );
      `);
      legacyDb
        .prepare(
          `INSERT INTO users (id, username, display_name, password_hash, disabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          "usr_early",
          "early",
          "Early User",
          hashPassword("legacy-pass-123"),
          "2025-01-01T00:00:00.000Z",
          "2025-01-01T00:00:00.000Z",
        );
      legacyDb
        .prepare(
          `INSERT INTO users (id, username, display_name, password_hash, disabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          "usr_late",
          "late",
          "Late User",
          hashPassword("other-pass-456"),
          "2025-01-02T00:00:00.000Z",
          "2025-01-02T00:00:00.000Z",
        );
      legacyDb
        .prepare(
          `INSERT INTO environment_links (
             environment_id, user_id, label, http_base_url, ws_base_url, provider_kind,
             environment_public_key, environment_credential_hash, linked_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "env_legacy_host",
          "usr_late",
          "Legacy Host",
          envOrigin,
          envOrigin.replace("http", "ws"),
          "manual",
          envKeys.publicKeyPem,
          "hash_legacy",
          "2025-01-03T00:00:00.000Z",
          "2025-01-03T00:00:00.000Z",
        );
      legacyDb.close();

      // Boot migrated server WITHOUT relayToken -> adopts usr_early id and password_hash
      const relay = createSelfHostedRelayServer({ dbPath });
      relayMintPubKey = relay.mintKeys.publicKeyPem;
      await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
      relayOrigin = `http://127.0.0.1:${relay.server.address().port}`;
      try {
        NodeAssert.equal(relay.workspaceId, "usr_early");
        NodeAssert.equal(relay.generatedToken, null);

        // Login with migrated legacy password works and creates refresh_token under FK constraints
        const login = await loginWithToken(relayOrigin, "legacy-pass-123", "Migrated Browser");
        NodeAssert.equal(login.status, 200);
        const token = login.json.accessToken;

        // Probing legacy host uses link.userId ("usr_late") as proof.sub
        const probeRes = await fetch(
          `${relayOrigin}/admin/api/environments/env_legacy_host/probe`,
          { method: "POST", headers: { Authorization: `Bearer ${token}` } },
        );
        NodeAssert.equal(probeRes.status, 200);
        const probe = await probeRes.json();
        NodeAssert.equal(probe.status, "online");
        NodeAssert.equal(observedHealthSub, "usr_late");

        // Upserting a mobile device under FK constraints also succeeds
        relay.store.upsertMobileDevice({
          deviceId: "dev_after_mig",
          label: "Phone",
          platform: "ios",
          iosMajorVersion: 18,
          appVersion: "1.0.0",
        });
        NodeAssert.equal(relay.store.listMobileDevices().length, 1);
      } finally {
        await relay.close();
      }

      // Restarting with a different RELAY_TOKEN env does NOT overwrite already-set token hash
      const restarted = createSelfHostedRelayServer({
        dbPath,
        relayToken: "should-not-overwrite",
      });
      try {
        NodeAssert.equal(restarted.store.verifyRelayToken("legacy-pass-123"), true);
        NodeAssert.equal(restarted.store.verifyRelayToken("should-not-overwrite"), false);
      } finally {
        await restarted.close();
      }

      // CLI: token set, env list, logs
      const setOut = NodeChildProcess.execFileSync(
        process.execPath,
        [cliPath, "token", "set", "cli-updated-token-99"],
        { env: { ...process.env, DB_PATH: dbPath }, encoding: "utf8" },
      );
      NodeAssert.match(setOut, /Updated relay access token/);

      const envOut = NodeChildProcess.execFileSync(process.execPath, [cliPath, "env", "list"], {
        env: { ...process.env, DB_PATH: dbPath },
        encoding: "utf8",
      });
      NodeAssert.match(envOut, /Legacy Host\t.*\tenv_legacy_host/);

      const logsOut = NodeChildProcess.execFileSync(
        process.execPath,
        [cliPath, "logs", "all", "10"],
        {
          env: { ...process.env, DB_PATH: dbPath },
          encoding: "utf8",
        },
      );
      NodeAssert.match(logsOut, /auth\.login/);

      // Verify CLI-updated token works
      const verifyRelay = createSelfHostedRelayServer({ dbPath });
      try {
        NodeAssert.equal(verifyRelay.store.verifyRelayToken("cli-updated-token-99"), true);
        NodeAssert.equal(verifyRelay.store.verifyRelayToken("legacy-pass-123"), false);
      } finally {
        await verifyRelay.close();
      }
    } finally {
      await new Promise((resolve) => mockEnvServer.close(resolve));
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "admin API overview, host probe/unlink, device removal, session revoke, token rotate, logs export, and /admin/api/users 404",
  async () => {
    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      relayToken: "admin-relay-token",
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const relayOrigin = `http://127.0.0.1:${relay.server.address().port}`;

    const envKeys = generateEd25519KeyPair();
    const mockEnvServer = NodeHttp.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const now = Math.floor(Date.now() / 1000);
      if (req.url === "/api/t3-connect/health") {
        const verified = verifyEd25519Jwt({
          token: body.proof,
          publicKeyPem: relay.mintKeys.publicKeyPem,
          expectedTyp: "t3-cloud-health+jwt",
          expectedIssuer: relayOrigin,
          expectedAudience: "t3-env:env_online_host",
        });
        const proof = signEd25519Jwt({
          privateKeyPem: envKeys.privateKeyPem,
          typ: "t3-env-health+jwt",
          payload: {
            iss: "t3-env:env_online_host",
            aud: relayOrigin,
            sub: "env_online_host",
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 300,
            environmentId: "env_online_host",
            requestNonce: verified.payload.nonce,
            status: "online",
            descriptor: { environmentId: "env_online_host", label: "Online Host" },
            checkedAt: new Date().toISOString(),
          },
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ environmentId: "env_online_host", status: "online", proof }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => mockEnvServer.listen(0, "127.0.0.1", resolve));
    const envOrigin = `http://127.0.0.1:${mockEnvServer.address().port}`;

    try {
      // Unauthenticated request returns 401
      const unauth = await fetch(`${relayOrigin}/admin/api/overview`);
      NodeAssert.equal(unauth.status, 401);

      // Login two sessions
      const session1 = await loginWithToken(relayOrigin, "admin-relay-token", "Desktop Console");
      NodeAssert.equal(session1.status, 200);
      const token = session1.json.accessToken;

      const session2 = await loginWithToken(relayOrigin, "admin-relay-token", "Mobile App");
      NodeAssert.equal(session2.status, 200);

      // /admin/api/users is completely removed (404)
      const usersRoute = await fetch(`${relayOrigin}/admin/api/users`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(usersRoute.status, 404);

      // /v1/self-auth/me returns shared server user payload
      const meRes = await fetch(`${relayOrigin}/v1/self-auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(meRes.status, 200);
      const meJson = await meRes.json();
      NodeAssert.equal(meJson.user.id, relay.workspaceId);
      NodeAssert.equal(meJson.user.username, "self-hosted");

      // Seed environments and devices
      relay.store.upsertEnvironmentLink({
        environmentId: "env_online_host",
        label: "Online Host",
        httpBaseUrl: envOrigin,
        wsBaseUrl: envOrigin.replace("http", "ws"),
        providerKind: "manual",
        environmentPublicKey: envKeys.publicKeyPem,
      });
      relay.store.upsertEnvironmentLink({
        environmentId: "env_offline_host",
        label: "Offline Host",
        httpBaseUrl: "http://127.0.0.1:1",
        wsBaseUrl: "ws://127.0.0.1:1",
        providerKind: "manual",
        environmentPublicKey: envKeys.publicKeyPem,
      });
      relay.store.upsertMobileDevice({
        deviceId: "dev_ios_1",
        label: "iPhone 16",
        platform: "ios",
        iosMajorVersion: 18,
        appVersion: "1.0.0",
      });
      relay.store.upsertMobileDevice({
        deviceId: "dev_android_1",
        label: "Pixel 9",
        platform: "android",
        androidApiLevel: 35,
        appVersion: "1.0.1",
      });

      // Environments list
      const envsJson = await (
        await fetch(`${relayOrigin}/admin/api/environments`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.equal(envsJson.environments.length, 2);
      NodeAssert.equal("username" in envsJson.environments[0], false);

      // Probe online & offline
      const probeOnline = await (
        await fetch(`${relayOrigin}/admin/api/environments/env_online_host/probe`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.equal(probeOnline.status, "online");
      NodeAssert.equal(typeof probeOnline.latencyMs, "number");

      const probeOffline = await (
        await fetch(`${relayOrigin}/admin/api/environments/env_offline_host/probe`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.equal(probeOffline.status, "offline");
      NodeAssert.ok(probeOffline.endpointFailure);

      // Unlink environment
      const unlinkRes = await fetch(`${relayOrigin}/admin/api/environments/env_offline_host`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(unlinkRes.status, 200);
      NodeAssert.equal(relay.store.getEnvironmentLinkById("env_offline_host"), null);

      // Devices list & removal (both /admin/api/devices/:deviceId and legacy alias)
      const devicesJson = await (
        await fetch(`${relayOrigin}/admin/api/devices`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.equal(devicesJson.devices.length, 2);

      const delDev1 = await fetch(`${relayOrigin}/admin/api/devices/dev_android_1`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(delDev1.status, 200);

      const delDev2 = await fetch(
        `${relayOrigin}/admin/api/devices/${relay.workspaceId}/dev_ios_1`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      NodeAssert.equal(delDev2.status, 200);

      const remainingDevs = await (
        await fetch(`${relayOrigin}/admin/api/devices`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.equal(remainingDevs.devices.length, 0);

      // Sessions list & revoke
      const sessionsJson = await (
        await fetch(`${relayOrigin}/admin/api/sessions`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.equal(sessionsJson.sessions.length, 2);
      const mobileSession = sessionsJson.sessions.find((s) => s.deviceLabel === "Mobile App");
      NodeAssert.ok(mobileSession);

      const kickRes = await fetch(`${relayOrigin}/admin/api/sessions/${mobileSession.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(kickRes.status, 200);

      const mobileRefresh = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: session2.json.refreshToken }),
      });
      NodeAssert.equal(mobileRefresh.status, 401);

      // Audit logs filter, search, pagination, CSV & JSON export
      relay.store.appendAuditLog({
        category: "auth",
        event: "custom_note",
        outcome: "fail",
        ip: "10.0.0.9",
        target: 'Host, "Alpha"',
        detail: "line1, 100%_check",
      });

      const failLogs = await (
        await fetch(
          `${relayOrigin}/admin/api/logs?outcome=fail&q=${encodeURIComponent("100%_check")}`,
          { headers: { Authorization: `Bearer ${token}` } },
        )
      ).json();
      NodeAssert.equal(failLogs.total, 1);
      NodeAssert.equal(failLogs.logs[0].event, "custom_note");

      const page1 = await (
        await fetch(`${relayOrigin}/admin/api/logs?limit=2&offset=0`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      const page2 = await (
        await fetch(`${relayOrigin}/admin/api/logs?limit=2&offset=2`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.ok(page1.total >= 4);
      NodeAssert.equal(page1.logs.length, 2);
      NodeAssert.equal(page2.logs.length, 2);
      NodeAssert.notEqual(page1.logs[0].id, page2.logs[0].id);

      const csvRes = await fetch(
        `${relayOrigin}/admin/api/logs/export?format=csv&q=${encodeURIComponent("Alpha")}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      NodeAssert.equal(csvRes.status, 200);
      NodeAssert.equal(
        csvRes.headers.get("content-disposition"),
        'attachment; filename="t3-relay-logs.csv"',
      );
      const csvBuf = Buffer.from(await csvRes.arrayBuffer());
      NodeAssert.deepEqual(Array.from(csvBuf.subarray(0, 3)), [0xef, 0xbb, 0xbf]);
      const csvText = csvBuf.toString("utf8");
      NodeAssert.ok(
        csvText.startsWith("\uFEFFid,createdAt,category,event,outcome,ip,target,detail"),
      );
      NodeAssert.ok(csvText.includes('"Host, ""Alpha"""'));
      NodeAssert.ok(csvText.includes('"line1, 100%_check"'));

      const jsonExportRes = await fetch(
        `${relayOrigin}/admin/api/logs/export?format=json&outcome=fail`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      NodeAssert.equal(jsonExportRes.status, 200);
      const jsonExport = await jsonExportRes.json();
      NodeAssert.ok(jsonExport.logs.every((l) => l.outcome === "fail"));

      // Overview shape (no users/activeUsers)
      const overview = await (
        await fetch(`${relayOrigin}/admin/api/overview`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json();
      NodeAssert.equal(overview.issuer, relayOrigin);
      NodeAssert.equal(overview.workspaceId, relay.workspaceId);
      NodeAssert.equal("users" in overview.counts, false);
      NodeAssert.equal("activeUsers" in overview.counts, false);
      NodeAssert.equal(overview.counts.environments, 1);
      NodeAssert.equal(overview.counts.devices, 0);
      NodeAssert.equal(overview.counts.activeSessions, 1);

      // Admin API token rotation
      const rotateAdmin = await fetch(`${relayOrigin}/admin/api/token`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          currentToken: "admin-relay-token",
          newToken: "rotated-admin-token-42",
        }),
      });
      NodeAssert.equal(rotateAdmin.status, 200);
      NodeAssert.equal((await loginWithToken(relayOrigin, "rotated-admin-token-42")).status, 200);
    } finally {
      await new Promise((resolve) => mockEnvServer.close(resolve));
      await relay.close();
    }
  },
);

NodeTest.test(
  "releases listing, latest protection, symlink download stats, and historical artifact deletion",
  async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-rel-"));
    const releasesDir = NodePath.join(tmpDir, "releases");
    NodeFS.mkdirSync(releasesDir, { recursive: true });

    NodeFS.writeFileSync(
      NodePath.join(releasesDir, "t3code-nitro-nightly-0.2.0-arm64-release.apk"),
      "apk-v2-bytes",
    );
    NodeFS.writeFileSync(
      NodePath.join(releasesDir, "t3code-nitro-nightly-0.1.0-arm64-release.apk"),
      "apk-v1-bytes",
    );
    NodeFS.symlinkSync(
      "t3code-nitro-nightly-0.2.0-arm64-release.apk",
      NodePath.join(releasesDir, "t3code-nitro-nightly-latest-arm64-release.apk"),
    );
    NodeFS.writeFileSync(
      NodePath.join(releasesDir, "android-nightly.json"),
      JSON.stringify({
        version: "0.2.0",
        fileName: "t3code-nitro-nightly-0.2.0-arm64-release.apk",
      }),
    );

    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.2.0-arm64.dmg"), "dmg-v2");
    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.2.0-arm64.dmg.blockmap"), "bm-v2");
    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.2.0-arm64.zip"), "zip-v2");
    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.2.0-arm64.zip.blockmap"), "zbm-v2");
    NodeFS.writeFileSync(
      NodePath.join(releasesDir, "nightly-mac.yml"),
      `version: 0.2.0\nfiles:\n  - url: T3-Code-0.2.0-arm64.zip\n    sha512: abc\npath: T3-Code-0.2.0-arm64.zip\n`,
    );

    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.1.0-arm64.dmg"), "dmg-v1");
    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.1.0-arm64.dmg.blockmap"), "bm-v1");
    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.1.0-arm64.zip"), "zip-v1");
    NodeFS.writeFileSync(NodePath.join(releasesDir, "T3-Code-0.1.0-arm64.zip.blockmap"), "zbm-v1");
    NodeFS.writeFileSync(NodePath.join(releasesDir, "index.html"), "<html>Releases</html>");

    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      releasesDir,
      relayToken: "releases-token-123",
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;

    try {
      const loginRes = await loginWithToken(origin, "releases-token-123");
      const token = loginRes.json.accessToken;
      const setCookie = loginRes.headers.get("set-cookie") || "";
      NodeAssert.ok(setCookie.includes("t3_relay_auth="));
      const authCookie = setCookie.split(";")[0];

      // Unauthenticated binary/feed requests are blocked with 401
      const unauthApk = await fetch(
        `${origin}/releases/t3code-nitro-nightly-latest-arm64-release.apk`,
      );
      NodeAssert.equal(unauthApk.status, 401);
      const unauthFeed = await fetch(`${origin}/releases/android-nightly.json`);
      NodeAssert.equal(unauthFeed.status, 401);

      // Unauthenticated browser visit to /releases/ redirects to /admin/?tab=releases
      const unauthPage = await fetch(`${origin}/releases/`, {
        headers: { Accept: "text/html,application/xhtml+xml" },
        redirect: "manual",
      });
      NodeAssert.equal(unauthPage.status, 302);
      NodeAssert.equal(unauthPage.headers.get("location"), "/admin/?tab=releases");

      // Authenticated via Bearer token succeeds (symlink + direct file)
      const symDl = await fetch(
        `${origin}/releases/t3code-nitro-nightly-latest-arm64-release.apk`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      NodeAssert.equal(symDl.status, 200);
      NodeAssert.equal(symDl.headers.get("cache-control"), "private, no-store");
      await symDl.text();

      // Authenticated via login cookie succeeds
      const directDl = await fetch(
        `${origin}/releases/t3code-nitro-nightly-0.2.0-arm64-release.apk`,
        {
          headers: { Cookie: authCookie },
        },
      );
      NodeAssert.equal(directDl.status, 200);
      await directDl.text();

      // Short-lived file-scoped download token via query param works for matching file/symlink only
      const dlTokenRes = await fetch(`${origin}/v1/releases/download-token`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fileName: "t3code-nitro-nightly-latest-arm64-release.apk",
          ttlSeconds: 300,
        }),
      });
      NodeAssert.equal(dlTokenRes.status, 200);
      const dlTokenJson = await dlTokenRes.json();
      NodeAssert.ok(dlTokenJson.token);

      const queryDl = await fetch(
        `${origin}/releases/t3code-nitro-nightly-latest-arm64-release.apk?token=${encodeURIComponent(dlTokenJson.token)}`,
      );
      NodeAssert.equal(queryDl.status, 200);
      await queryDl.text();

      const wrongFileDl = await fetch(
        `${origin}/releases/T3-Code-0.2.0-arm64.dmg?token=${encodeURIComponent(dlTokenJson.token)}`,
      );
      NodeAssert.equal(wrongFileDl.status, 401);

      const relRes = await fetch(`${origin}/admin/api/releases`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(relRes.status, 200);
      const relJson = await relRes.json();
      NodeAssert.equal(relJson.enabled, true);
      NodeAssert.equal(relJson.canDelete, true);
      NodeAssert.equal(relJson.releases.length, 4);
      NodeAssert.equal(relJson.feeds.length, 3);

      const activeApk = relJson.releases.find(
        (r) => r.fileName === "t3code-nitro-nightly-0.2.0-arm64-release.apk",
      );
      NodeAssert.ok(activeApk);
      NodeAssert.equal(activeApk.platform, "android");
      NodeAssert.equal(activeApk.isLatest, true);
      NodeAssert.equal(activeApk.protected, true);
      NodeAssert.equal(activeApk.downloads, 3);
      NodeAssert.ok(activeApk.lastDownloadedAt);

      const activeDmg = relJson.releases.find((r) => r.fileName === "T3-Code-0.2.0-arm64.dmg");
      NodeAssert.ok(activeDmg);
      NodeAssert.equal(activeDmg.platform, "macos");
      NodeAssert.equal(activeDmg.isLatest, true);
      NodeAssert.equal(activeDmg.protected, true);
      NodeAssert.deepEqual(activeDmg.companions.sort(), [
        "T3-Code-0.2.0-arm64.dmg.blockmap",
        "T3-Code-0.2.0-arm64.zip",
        "T3-Code-0.2.0-arm64.zip.blockmap",
      ]);

      for (const protectedTarget of [
        "t3code-nitro-nightly-0.2.0-arm64-release.apk",
        "t3code-nitro-nightly-latest-arm64-release.apk",
        "T3-Code-0.2.0-arm64.dmg",
        "nightly-mac.yml",
        "android-nightly.json",
        "index.html",
      ]) {
        const blocked = await fetch(
          `${origin}/admin/api/releases/${encodeURIComponent(protectedTarget)}`,
          { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
        );
        NodeAssert.equal(blocked.status, 403, `Expected 403 for ${protectedTarget}`);
      }

      const delOldDmgRes = await fetch(`${origin}/admin/api/releases/T3-Code-0.1.0-arm64.dmg`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(delOldDmgRes.status, 200);
      const delOldDmg = await delOldDmgRes.json();
      NodeAssert.equal(delOldDmg.ok, true);
      NodeAssert.deepEqual(delOldDmg.deleted.sort(), [
        "T3-Code-0.1.0-arm64.dmg",
        "T3-Code-0.1.0-arm64.dmg.blockmap",
        "T3-Code-0.1.0-arm64.zip",
        "T3-Code-0.1.0-arm64.zip.blockmap",
      ]);
      for (const removed of delOldDmg.deleted) {
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(releasesDir, removed)), false);
      }

      const releaseLogs = relay.store.listAuditLogs({ category: "release" });
      NodeAssert.equal(releaseLogs.length, 1);
      NodeAssert.equal(releaseLogs[0].event, "delete");
      NodeAssert.equal(releaseLogs[0].target, "T3-Code-0.1.0-arm64.dmg");
    } finally {
      await relay.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "static /admin SPA serving, immutable assets, SPA fallback, path traversal rejection, and auto-generated token",
  async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-spa-"));
    const publicDir = NodePath.join(tmpDir, "admin");
    NodeFS.mkdirSync(NodePath.join(publicDir, "assets"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(tmpDir, "secret.txt"), "TOP_SECRET");
    NodeFS.writeFileSync(
      NodePath.join(publicDir, "index.html"),
      "<!doctype html><div id='root'></div>",
    );
    NodeFS.writeFileSync(NodePath.join(publicDir, "assets", "app.js"), "console.log('admin');");
    NodeFS.writeFileSync(NodePath.join(publicDir, "assets", "style.css"), "body{}");

    // No relayToken -> auto-generates 24-char token
    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      publicDir,
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;

    try {
      NodeAssert.ok(relay.generatedToken && relay.generatedToken.length === 24);
      NodeAssert.equal((await loginWithToken(origin, relay.generatedToken)).status, 200);

      const redirectRes = await fetch(`${origin}/admin`, { redirect: "manual" });
      NodeAssert.equal(redirectRes.status, 302);
      NodeAssert.equal(redirectRes.headers.get("location"), "/admin/");

      const indexRes = await fetch(`${origin}/admin/`);
      NodeAssert.equal(indexRes.status, 200);
      NodeAssert.match(indexRes.headers.get("content-type"), /text\/html/);
      NodeAssert.equal(indexRes.headers.get("cache-control"), "no-cache");
      NodeAssert.match(await indexRes.text(), /id='root'/);

      const jsRes = await fetch(`${origin}/admin/assets/app.js`);
      NodeAssert.equal(jsRes.status, 200);
      NodeAssert.match(jsRes.headers.get("content-type"), /application\/javascript/);
      NodeAssert.equal(jsRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
      NodeAssert.equal(await jsRes.text(), "console.log('admin');");

      const spaRes = await fetch(`${origin}/admin/devices`);
      NodeAssert.equal(spaRes.status, 200);
      NodeAssert.equal(spaRes.headers.get("cache-control"), "no-cache");
      NodeAssert.match(await spaRes.text(), /id='root'/);

      const missingAsset = await fetch(`${origin}/admin/assets/does-not-exist.js`);
      NodeAssert.equal(missingAsset.status, 404);

      const port = relay.server.address().port;
      const traversal = await new Promise((resolve, reject) => {
        const req = NodeHttp.get(
          { host: "127.0.0.1", port, path: "/admin/%2e%2e/secret.txt" },
          (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () =>
              resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }),
            );
          },
        );
        req.on("error", reject);
      });
      NodeAssert.equal(traversal.status, 403);
      NodeAssert.doesNotMatch(traversal.body, /TOP_SECRET/);

      const unknownApi = await fetch(`${origin}/admin/api/unknown-route`);
      NodeAssert.equal(unknownApi.status, 404);
      NodeAssert.equal((await unknownApi.json()).code, "not_found");

      const noUiRelay = createSelfHostedRelayServer({
        dbPath: ":memory:",
        publicDir: NodePath.join(tmpDir, "missing-admin-dir"),
      });
      await new Promise((resolve) => noUiRelay.server.listen(0, "127.0.0.1", resolve));
      try {
        const noUiOrigin = `http://127.0.0.1:${noUiRelay.server.address().port}`;
        const missingUi = await fetch(`${noUiOrigin}/admin/`);
        NodeAssert.equal(missingUi.status, 404);
        const missingJson = await missingUi.json();
        NodeAssert.equal(missingJson.code, "admin_ui_not_found");
      } finally {
        await noUiRelay.close();
      }
    } finally {
      await relay.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "built-in t3_relay reverse tunnel proxies HTTP, WebSocket, health probes, and credential minting",
  async () => {
    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      relayToken: "tunnel-test-token",
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const relayPort = relay.server.address().port;
    const origin = `http://127.0.0.1:${relayPort}`;
    const wsOrigin = `ws://127.0.0.1:${relayPort}`;

    const envKeys = generateEd25519KeyPair();
    const envId = "env_windows_pc";
    let pinnedMintKey = null;

    // Local mock T3 server behind NAT (only reachable by the host tunnel client)
    const localHostServer = NodeHttp.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/api/t3-connect/health") {
        const body = JSON.parse(raw);
        const verified = verifyEd25519Jwt({
          token: body.proof,
          publicKeyPem: pinnedMintKey,
          expectedTyp: "t3-cloud-health+jwt",
          expectedIssuer: origin,
          expectedAudience: `t3-env:${envId}`,
        });
        const now = Math.floor(Date.now() / 1000);
        const proof = signEd25519Jwt({
          privateKeyPem: envKeys.privateKeyPem,
          typ: "t3-env-health+jwt",
          kid: "env-k1",
          payload: {
            iss: `t3-env:${envId}`,
            aud: origin,
            sub: envId,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 300,
            environmentId: envId,
            requestNonce: verified.payload.nonce,
            status: "online",
            descriptor: { environmentId: envId, label: "Windows PC" },
            checkedAt: new Date().toISOString(),
          },
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            environmentId: envId,
            status: "online",
            descriptor: { environmentId: envId, label: "Windows PC" },
            checkedAt: new Date().toISOString(),
            proof,
          }),
        );
        return;
      }

      if (req.url === "/api/t3-connect/mint-credential") {
        const body = JSON.parse(raw);
        const verified = verifyEd25519Jwt({
          token: body.proof,
          publicKeyPem: pinnedMintKey,
          expectedTyp: "t3-cloud-mint+jwt",
          expectedIssuer: origin,
          expectedAudience: `t3-env:${envId}`,
        });
        const now = Math.floor(Date.now() / 1000);
        const credential = "t3_boot_tunnel_123";
        const proof = signEd25519Jwt({
          privateKeyPem: envKeys.privateKeyPem,
          typ: "t3-env-mint+jwt",
          kid: "env-k1",
          payload: {
            iss: `t3-env:${envId}`,
            aud: origin,
            sub: envId,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 300,
            environmentId: envId,
            clientProofKeyThumbprint: verified.payload.clientProofKeyThumbprint,
            requestNonce: verified.payload.nonce,
            credential,
          },
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            credential,
            expiresAt: new Date((now + 300) * 1000).toISOString(),
            proof,
          }),
        );
        return;
      }

      if (req.url?.startsWith("/echo")) {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Echo-Reply": "ok",
        });
        res.end(
          JSON.stringify({
            method: req.method,
            url: req.url,
            host: req.headers.host,
            prefix: req.headers["x-t3-forwarded-prefix"] ?? null,
            body: raw,
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    localHostServer.on("upgrade", (req, socket, head) => {
      const ws = acceptWebSocketUpgrade(req, socket, head);
      if (!ws) return;
      ws.on("message", (payload, opcode) => {
        if (opcode === 0x1) {
          ws.sendText(`echo:${payload.toString("utf8")}`);
        } else {
          ws.sendBinary(Buffer.concat([Buffer.from("bin:"), payload]));
        }
      });
    });

    await new Promise((resolve) => localHostServer.listen(0, "127.0.0.1", resolve));
    const localPort = localHostServer.address().port;

    let tunnelSocket = null;
    try {
      const login = await loginWithToken(origin, "tunnel-test-token", "Windows Desktop");
      NodeAssert.equal(login.status, 200);
      const token = login.json.accessToken;

      // 1. Link environment with managedTunnelsEnabled: true -> receives t3_relay endpoint & runtime
      const chalRes = await fetch(`${origin}/v1/client/environment-link-challenges`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: true,
        }),
      });
      NodeAssert.equal(chalRes.status, 200);
      const { challenge } = await chalRes.json();

      const now = Math.floor(Date.now() / 1000);
      const linkProof = signEd25519Jwt({
        privateKeyPem: envKeys.privateKeyPem,
        typ: "t3-env-link+jwt",
        kid: "env-k1",
        payload: {
          iss: `t3-env:${envId}`,
          aud: origin,
          sub: envId,
          jti: NodeCrypto.randomUUID(),
          iat: now,
          exp: now + 300,
          challenge,
          descriptor: { environmentId: envId, label: "Windows PC" },
          environmentId: envId,
          environmentPublicKey: envKeys.publicKeyPem,
          endpoint: {
            httpBaseUrl: `http://127.0.0.1:${localPort}`,
            wsBaseUrl: `ws://127.0.0.1:${localPort}`,
            providerKind: "t3_relay",
          },
          origin: { localHttpHost: "127.0.0.1", localHttpPort: localPort },
          scopes: ["agent_activity_notifications", "managed_tunnels"],
        },
      });

      const linkRes = await fetch(`${origin}/v1/client/environment-links`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          proof: linkProof,
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: true,
        }),
      });
      NodeAssert.equal(linkRes.status, 200);
      const linkBody = await linkRes.json();
      pinnedMintKey = linkBody.cloudMintPublicKey;
      NodeAssert.equal(linkBody.endpoint.providerKind, "t3_relay");
      NodeAssert.equal(linkBody.endpoint.httpBaseUrl, `${origin}/v1/t/${envId}`);
      NodeAssert.equal(linkBody.endpoint.wsBaseUrl, `${wsOrigin}/v1/t/${envId}/ws`);
      NodeAssert.deepEqual(linkBody.endpointRuntime, {
        providerKind: "t3_relay",
        connectorToken: linkBody.environmentCredential,
        tunnelId: envId,
        tunnelName: "Windows PC",
      });

      // 2. Before host tunnel connects: status reports offline/tunnel_down and HTTP proxy returns 502
      const dpopSigner = makeDpopSigner();
      const dpopUrl = `${origin}/v1/client/dpop-token`;
      const dpopRes = await fetch(dpopUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          DPoP: dpopSigner.sign({ method: "POST", url: dpopUrl }),
        },
        body: JSON.stringify({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          subject_token: token,
          subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
          requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
          client_id: "t3-mac-client",
          scope: "environment:status environment:connect",
        }),
      });
      NodeAssert.equal(dpopRes.status, 200);
      const { access_token: dpopAccessToken } = await dpopRes.json();

      const offlineStatusUrl = `${origin}/v1/environments/${envId}/status`;
      const offlineStatusRes = await fetch(offlineStatusUrl, {
        method: "POST",
        headers: {
          Authorization: `DPoP ${dpopAccessToken}`,
          DPoP: dpopSigner.sign({
            method: "POST",
            url: offlineStatusUrl,
            accessToken: dpopAccessToken,
          }),
        },
      });
      NodeAssert.equal(offlineStatusRes.status, 200);
      const offlineStatus = await offlineStatusRes.json();
      NodeAssert.equal(offlineStatus.status, "offline");
      NodeAssert.equal(offlineStatus.endpointFailure, "tunnel_down");

      const offlineProxy = await fetch(`${origin}/v1/t/${envId}/echo`);
      NodeAssert.equal(offlineProxy.status, 502);

      // 3. Connect host tunnel WebSocket to /v1/tunnel/connect
      tunnelSocket = await new Promise((resolve, reject) => {
        const key = NodeCrypto.randomBytes(16).toString("base64");
        const req = NodeHttp.request({
          hostname: "127.0.0.1",
          port: relayPort,
          path: "/v1/tunnel/connect",
          method: "GET",
          headers: {
            Authorization: `Bearer ${linkBody.environmentCredential}`,
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": key,
          },
        });
        req.on("upgrade", (_res, socket, head) => {
          resolve(new RawWebSocket(socket, head, { isClient: true }));
        });
        req.on("response", (res) => reject(new Error(`Unexpected HTTP ${res.statusCode}`)));
        req.on("error", reject);
        req.end();
      });

      // Wire mock host tunnel forwarding to localHostServer
      const activeLocalReqs = new Map();
      const activeLocalWs = new Map();
      tunnelSocket.on("close", () => {
        for (const ws of activeLocalWs.values()) ws.close();
        activeLocalWs.clear();
      });
      tunnelSocket.on("message", (payload) => {
        const packet = decodeTunnelPacket(payload);
        if (!packet) return;
        const { header, payload: body } = packet;
        if (header.t === "http_req_start") {
          const req = NodeHttp.request(
            {
              hostname: "127.0.0.1",
              port: localPort,
              method: header.method,
              path: header.path,
              headers: {
                ...header.headers,
                host: header.host,
                "x-t3-forwarded-prefix": header.prefix,
              },
            },
            (res) => {
              const chunks = [];
              res.on("data", (c) => chunks.push(c));
              res.on("end", () => {
                activeLocalReqs.delete(header.id);
                tunnelSocket.sendBinary(
                  encodeTunnelPacket(
                    {
                      t: "http_res_start",
                      id: header.id,
                      status: res.statusCode,
                      headers: res.headers,
                    },
                    Buffer.concat(chunks),
                  ),
                );
                tunnelSocket.sendBinary(encodeTunnelPacket({ t: "http_res_end", id: header.id }));
              });
            },
          );
          activeLocalReqs.set(header.id, req);
          if (body.length > 0) req.write(body);
          if (header.end) req.end();
        } else if (header.t === "http_req_body") {
          const req = activeLocalReqs.get(header.id);
          if (req && body.length > 0) req.write(body);
        } else if (header.t === "http_req_end") {
          const req = activeLocalReqs.get(header.id);
          if (req) req.end();
        } else if (header.t === "http_req_abort") {
          const req = activeLocalReqs.get(header.id);
          if (req) {
            activeLocalReqs.delete(header.id);
            req.destroy();
          }
        } else if (header.t === "ws_open") {
          const key = NodeCrypto.randomBytes(16).toString("base64");
          const req = NodeHttp.request({
            hostname: "127.0.0.1",
            port: localPort,
            path: header.path,
            method: "GET",
            headers: {
              Connection: "Upgrade",
              Upgrade: "websocket",
              "Sec-WebSocket-Version": "13",
              "Sec-WebSocket-Key": key,
            },
          });
          req.on("upgrade", (_res, socket, head) => {
            const localWs = new RawWebSocket(socket, head, { isClient: true });
            activeLocalWs.set(header.id, localWs);
            tunnelSocket.sendBinary(encodeTunnelPacket({ t: "ws_opened", id: header.id }));
            localWs.on("message", (msg, opcode) => {
              tunnelSocket.sendBinary(
                encodeTunnelPacket({ t: "ws_msg", id: header.id, opcode }, msg),
              );
            });
            localWs.on("close", (code, reason) => {
              activeLocalWs.delete(header.id);
              tunnelSocket.sendBinary(
                encodeTunnelPacket({ t: "ws_close", id: header.id, code, reason }),
              );
            });
          });
          req.end();
        } else if (header.t === "ws_msg") {
          const localWs = activeLocalWs.get(header.id);
          if (localWs) localWs.sendOpcode(header.opcode === 1 ? 0x1 : 0x2, body);
        } else if (header.t === "ws_close") {
          const localWs = activeLocalWs.get(header.id);
          if (localWs) {
            activeLocalWs.delete(header.id);
            localWs.close(header.code, header.reason);
          }
        }
      });

      // 3b. Push host resource metrics over the tunnel and verify relay exposes them
      const reportedMetrics = {
        sampledAt: "2026-12-27T04:10:00.000Z",
        cpuPercent: 21.5,
        cpuTemperatureC: 52.3,
        memoryUsedBytes: 8_589_934_592,
        memoryTotalBytes: 17_179_869_184,
        diskUsedBytes: 214_748_364_800,
        diskTotalBytes: 536_870_912_000,
      };
      const hostTunnel = relay.tunnels.getHost(envId);
      NodeAssert.ok(hostTunnel);
      const metricsReceived = new Promise((resolve) => {
        hostTunnel.ws.on("message", () => resolve());
      });
      tunnelSocket.sendBinary(encodeTunnelPacket({ t: "host_metrics", metrics: reportedMetrics }));
      await metricsReceived;

      // 4. Status & connect (mint) succeed over the reverse tunnel!
      const onlineStatusRes = await fetch(offlineStatusUrl, {
        method: "POST",
        headers: {
          Authorization: `DPoP ${dpopAccessToken}`,
          DPoP: dpopSigner.sign({
            method: "POST",
            url: offlineStatusUrl,
            accessToken: dpopAccessToken,
          }),
        },
      });
      NodeAssert.equal(onlineStatusRes.status, 200);
      const onlineStatus = await onlineStatusRes.json();
      NodeAssert.equal(onlineStatus.status, "online");
      NodeAssert.equal(typeof onlineStatus.latencyMs, "number");
      NodeAssert.equal(typeof onlineStatus.onlineSince, "string");
      NodeAssert.equal(onlineStatus.offlineSince, null);
      NodeAssert.equal(typeof onlineStatus.lastSeenAt, "string");
      NodeAssert.deepEqual(onlineStatus.metrics, reportedMetrics);
      NodeAssert.equal(onlineStatus.descriptor.label, "Windows PC");

      const onlineListRes = await fetch(`${origin}/v1/environments`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(onlineListRes.status, 200);
      const onlineListed = (await onlineListRes.json()).environments.find(
        (e) => e.environmentId === envId,
      );
      NodeAssert.equal(onlineListed.status, "online");
      NodeAssert.equal(onlineListed.onlineSince, onlineStatus.onlineSince);
      NodeAssert.equal(onlineListed.offlineSince, null);
      NodeAssert.equal(typeof onlineListed.lastSeenAt, "string");
      NodeAssert.deepEqual(onlineListed.metrics, reportedMetrics);
      NodeAssert.ok(onlineListed.latencyMs === null || typeof onlineListed.latencyMs === "number");

      const connectUrl = `${origin}/v1/environments/${envId}/connect`;
      const connectRes = await fetch(connectUrl, {
        method: "POST",
        headers: {
          Authorization: `DPoP ${dpopAccessToken}`,
          DPoP: dpopSigner.sign({
            method: "POST",
            url: connectUrl,
            accessToken: dpopAccessToken,
          }),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      NodeAssert.equal(connectRes.status, 200);
      const connectBody = await connectRes.json();
      NodeAssert.equal(connectBody.credential, "t3_boot_tunnel_123");
      NodeAssert.equal(connectBody.endpoint.httpBaseUrl, `${origin}/v1/t/${envId}`);

      // 5. HTTP proxy over /v1/t/<envId>/echo
      const httpProxyRes = await fetch(`${origin}/v1/t/${envId}/echo?foo=bar`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "hello-windows",
      });
      NodeAssert.equal(httpProxyRes.status, 200);
      NodeAssert.equal(httpProxyRes.headers.get("x-echo-reply"), "ok");
      const echoed = await httpProxyRes.json();
      NodeAssert.equal(echoed.method, "POST");
      NodeAssert.equal(echoed.url, "/echo?foo=bar");
      NodeAssert.equal(echoed.prefix, `/v1/t/${envId}`);
      NodeAssert.equal(echoed.body, "hello-windows");

      // 6. WebSocket proxy over /v1/t/<envId>/ws
      const wsReply = await new Promise((resolve, reject) => {
        const clientWs = new WebSocket(`${wsOrigin}/v1/t/${envId}/ws?ticket=abc`);
        clientWs.addEventListener("open", () => clientWs.send("ping-from-mac"));
        clientWs.addEventListener("message", (event) => {
          clientWs.close();
          resolve(event.data);
        });
        clientWs.addEventListener("error", (err) => reject(err));
      });
      NodeAssert.equal(wsReply, "echo:ping-from-mac");

      // 7. Disconnecting the tunnel marks the environment offline with an offlineSince timestamp
      const tunnelClosed = new Promise((resolve) => {
        hostTunnel.ws.on("close", () => resolve());
      });
      tunnelSocket.close();
      tunnelSocket = null;
      await tunnelClosed;
      const offlineListRes = await fetch(`${origin}/v1/environments`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(offlineListRes.status, 200);
      const offlineListed = (await offlineListRes.json()).environments.find(
        (e) => e.environmentId === envId,
      );
      NodeAssert.equal(offlineListed.status, "offline");
      NodeAssert.equal(offlineListed.latencyMs, null);
      NodeAssert.equal(offlineListed.onlineSince, null);
      NodeAssert.equal(offlineListed.metrics, null);
      NodeAssert.equal(typeof offlineListed.offlineSince, "string");
      NodeAssert.equal(typeof offlineListed.lastSeenAt, "string");

      // 8. Recovery endpoint returns ready while linked, and 401 after unlink
      const recRes = await fetch(`${origin}/v1/environments/${envId}/tunnel/recovery`, {
        method: "POST",
        headers: { Authorization: `Bearer ${linkBody.environmentCredential}` },
      });
      NodeAssert.equal(recRes.status, 200);
      NodeAssert.equal((await recRes.json()).status, "ready");

      const unlinkRes = await fetch(`${origin}/v1/client/environment-links/${envId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(unlinkRes.status, 200);
      NodeAssert.equal(relay.tunnels.hasHost(envId), false);

      const recAfterUnlink = await fetch(`${origin}/v1/environments/${envId}/tunnel/recovery`, {
        method: "POST",
        headers: { Authorization: `Bearer ${linkBody.environmentCredential}` },
      });
      NodeAssert.equal(recAfterUnlink.status, 401);
    } finally {
      if (tunnelSocket) tunnelSocket.close();
      await new Promise((resolve) => localHostServer.close(resolve));
      await relay.close();
    }
  },
);

NodeTest.test(
  "auth lockout: 5 consecutive failures lock IP for 30 minutes, isolate by IP, reset on success, and unlock after expiry",
  async () => {
    let nowMs = Date.parse("2026-12-26T12:00:00.000Z");
    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      relayToken: "lockout-secret-token",
      now: () => nowMs,
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;

    async function attemptLogin(token, ipHeader) {
      const headers = { "Content-Type": "application/json" };
      if (ipHeader) headers["X-Forwarded-For"] = ipHeader;
      const res = await fetch(`${origin}/v1/self-auth/login`, {
        method: "POST",
        headers,
        body: JSON.stringify({ token, deviceLabel: "Lockout Test" }),
      });
      const json = await res.json();
      return { status: res.status, headers: res.headers, json };
    }

    try {
      // 1. 4 failed logins return 401 with remainingAttempts decrementing 4 -> 3 -> 2 -> 1
      for (let i = 1; i <= 4; i++) {
        const res = await attemptLogin("wrong-token", "203.0.113.10");
        NodeAssert.equal(res.status, 401);
        NodeAssert.equal(res.json.code, "invalid_token");
        NodeAssert.equal(res.json.remainingAttempts, 5 - i);
      }

      // 2. 5th consecutive failure triggers 30-minute lockout (429 + Retry-After + lockedUntil)
      const fifth = await attemptLogin("wrong-token", "203.0.113.10");
      NodeAssert.equal(fifth.status, 429);
      NodeAssert.equal(fifth.headers.get("retry-after"), "1800");
      NodeAssert.equal(fifth.json.code, "too_many_attempts");
      NodeAssert.equal(fifth.json.retryAfterSeconds, 1800);
      NodeAssert.equal(fifth.json.lockedUntil, new Date(nowMs + 1800 * 1000).toISOString());
      NodeAssert.match(fifth.json.message, /30 minutes/);

      // 3. Subsequent valid token attempt during lockout is STILL rejected with 429
      nowMs += 600 * 1000; // 10 minutes elapsed -> 1200s remaining
      const blockedValid = await attemptLogin("lockout-secret-token", "203.0.113.10");
      NodeAssert.equal(blockedValid.status, 429);
      NodeAssert.equal(blockedValid.headers.get("retry-after"), "1200");
      NodeAssert.equal(blockedValid.json.code, "too_many_attempts");
      NodeAssert.equal(blockedValid.json.retryAfterSeconds, 1200);
      NodeAssert.match(blockedValid.json.message, /20 minutes/);

      // Audit logs recorded lockout events with remaining seconds
      const lockoutLogs = relay.store.listAuditLogs({ category: "auth", limit: 20 });
      const deniedLogs = lockoutLogs.filter(
        (row) => row.event === "lockout" && row.ip === "203.0.113.10",
      );
      NodeAssert.equal(deniedLogs.length, 2);
      NodeAssert.ok(deniedLogs.some((row) => row.detail?.includes("1200s")));
      NodeAssert.ok(deniedLogs.some((row) => row.detail?.includes("1800s")));

      // 4. Another IP is unaffected by the first IP's lockout
      const otherIpLogin = await attemptLogin("lockout-secret-token", "203.0.113.20");
      NodeAssert.equal(otherIpLogin.status, 200);
      NodeAssert.ok(otherIpLogin.json.accessToken);

      // 5. After lockout expires (1800s total), valid login succeeds and resets counter
      nowMs += 1200 * 1000; // Now exactly at lockedUntil
      const afterExpiryLogin = await attemptLogin("lockout-secret-token", "203.0.113.10");
      NodeAssert.equal(afterExpiryLogin.status, 200);
      NodeAssert.ok(afterExpiryLogin.json.accessToken);

      // 6. Successful login after 3 failures resets counter so next failure starts from 1 again
      for (let i = 1; i <= 3; i++) {
        const fail = await attemptLogin("wrong-token", "203.0.113.30");
        NodeAssert.equal(fail.status, 401);
        NodeAssert.equal(fail.json.remainingAttempts, 5 - i);
      }
      const okLogin = await attemptLogin("lockout-secret-token", "203.0.113.30");
      NodeAssert.equal(okLogin.status, 200);

      const failAfterReset = await attemptLogin("wrong-token", "203.0.113.30");
      NodeAssert.equal(failAfterReset.status, 401);
      NodeAssert.equal(failAfterReset.json.remainingAttempts, 4);
    } finally {
      await relay.close();
    }
  },
);

NodeTest.test(
  "auth lockout applies to token change endpoints and persists across SQLite reopen",
  async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-lockout-"));
    const dbPath = NodePath.join(tmpDir, "relay.sqlite");
    let nowMs = Date.parse("2026-12-26T14:00:00.000Z");

    const relay = createSelfHostedRelayServer({
      dbPath,
      relayToken: "initial-relay-token",
      authMaxFailures: 3,
      authLockoutSeconds: 600,
      now: () => nowMs,
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;

    try {
      // Login from IP A to obtain a valid Bearer token
      const loginRes = await fetch(`${origin}/v1/self-auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.5",
        },
        body: JSON.stringify({ token: "initial-relay-token", deviceLabel: "Admin" }),
      });
      NodeAssert.equal(loginRes.status, 200);
      const { accessToken } = await loginRes.json();

      // Wrong currentToken across /v1/self-auth/token, /v1/self-auth/password, and /admin/api/token
      const fail1 = await fetch(`${origin}/v1/self-auth/token`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.5",
        },
        body: JSON.stringify({ currentToken: "bad-1", newToken: "next-token-123" }),
      });
      NodeAssert.equal(fail1.status, 401);
      NodeAssert.equal((await fail1.json()).remainingAttempts, 2);

      const fail2 = await fetch(`${origin}/v1/self-auth/password`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.5",
        },
        body: JSON.stringify({ currentPassword: "bad-2", newPassword: "next-token-123" }),
      });
      NodeAssert.equal(fail2.status, 401);
      NodeAssert.equal((await fail2.json()).remainingAttempts, 1);

      // 3rd consecutive failure on /admin/api/token triggers lockout
      const fail3 = await fetch(`${origin}/admin/api/token`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.5",
        },
        body: JSON.stringify({ currentToken: "bad-3", newToken: "next-token-123" }),
      });
      NodeAssert.equal(fail3.status, 429);
      NodeAssert.equal(fail3.headers.get("retry-after"), "600");
      const fail3Json = await fail3.json();
      NodeAssert.equal(fail3Json.code, "too_many_attempts");
      NodeAssert.equal(fail3Json.retryAfterSeconds, 600);
      NodeAssert.equal(fail3Json.lockedUntil, new Date(nowMs + 600 * 1000).toISOString());

      // Even with correct currentToken, /admin/api/token is still rejected during lockout
      const blockedChange = await fetch(`${origin}/admin/api/token`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.5",
        },
        body: JSON.stringify({ currentToken: "initial-relay-token", newToken: "next-token-123" }),
      });
      NodeAssert.equal(blockedChange.status, 429);
    } finally {
      await relay.close();
    }

    try {
      // Reopen RelayStore directly to verify SQLite persistence across restarts
      nowMs += 120 * 1000; // 480s remaining
      const reopenedStore = new RelayStore(dbPath, { now: () => nowMs });
      try {
        const persisted = reopenedStore.getAuthLockout("198.51.100.5");
        NodeAssert.equal(persisted.locked, true);
        NodeAssert.equal(persisted.failedAttempts, 3);
        NodeAssert.equal(persisted.retryAfterSeconds, 480);
      } finally {
        reopenedStore.close();
      }

      // Reopen full server and verify IP is still locked, then unlocks after expiry
      const restarted = createSelfHostedRelayServer({
        dbPath,
        authMaxFailures: 3,
        authLockoutSeconds: 600,
        now: () => nowMs,
      });
      await new Promise((resolve) => restarted.server.listen(0, "127.0.0.1", resolve));
      const restartedOrigin = `http://127.0.0.1:${restarted.server.address().port}`;
      try {
        const stillLocked = await fetch(`${restartedOrigin}/v1/self-auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "198.51.100.5",
          },
          body: JSON.stringify({ token: "initial-relay-token" }),
        });
        NodeAssert.equal(stillLocked.status, 429);
        NodeAssert.equal(stillLocked.headers.get("retry-after"), "480");

        // Advance past lockout expiry -> failure count starts fresh from 0
        nowMs += 480 * 1000;
        const freshFailure = await fetch(`${restartedOrigin}/v1/self-auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "198.51.100.5",
          },
          body: JSON.stringify({ token: "wrong-again" }),
        });
        NodeAssert.equal(freshFailure.status, 401);
        NodeAssert.equal((await freshFailure.json()).remainingAttempts, 2);

        // Valid login succeeds and clears the failure counter
        const recoveredLogin = await fetch(`${restartedOrigin}/v1/self-auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "198.51.100.5",
          },
          body: JSON.stringify({ token: "initial-relay-token" }),
        });
        NodeAssert.equal(recoveredLogin.status, 200);
        NodeAssert.equal(restarted.store.getAuthLockout("198.51.100.5").failedAttempts, 0);
      } finally {
        await restarted.close();
      }
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "refresh token rotation allows concurrent retries within grace window but respects logout",
  async () => {
    let nowMs = Date.now();
    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      relayToken: "grace-token-123",
      now: () => nowMs,
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;
    try {
      const login = await loginWithToken(origin, "grace-token-123");
      const first = await fetch(`${origin}/v1/self-auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: login.json.refreshToken }),
      });
      NodeAssert.equal(first.status, 200);
      const firstBody = await first.json();
      NodeAssert.notEqual(firstBody.refreshToken, login.json.refreshToken);

      // Concurrent window or retried request using the just-rotated token within 60s succeeds.
      nowMs += 10_000;
      const retry = await fetch(`${origin}/v1/self-auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: login.json.refreshToken }),
      });
      NodeAssert.equal(retry.status, 200);
      const retryBody = await retry.json();
      NodeAssert.equal(retryBody.refreshToken, firstBody.refreshToken);

      // After the grace window expires, the old token is rejected.
      nowMs += 60_000;
      const expiredRetry = await fetch(`${origin}/v1/self-auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: login.json.refreshToken }),
      });
      NodeAssert.equal(expiredRetry.status, 401);

      // Explicit logout revokes the replacement immediately even inside the grace window.
      const rotated = await fetch(`${origin}/v1/self-auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: firstBody.refreshToken }),
      });
      NodeAssert.equal(rotated.status, 200);
      const rotatedBody = await rotated.json();

      await fetch(`${origin}/v1/self-auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: rotatedBody.refreshToken }),
      });
      const afterLogout = await fetch(`${origin}/v1/self-auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: firstBody.refreshToken }),
      });
      NodeAssert.equal(afterLogout.status, 401);
    } finally {
      await relay.close();
    }
  },
);

NodeTest.test(
  "agent-activity endpoint aggregates active threads for mobile snapshot and clears tombstones",
  async () => {
    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      relayToken: "activity-test-token",
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;
    try {
      const login = await loginWithToken(origin, "activity-test-token", "Mobile");
      NodeAssert.equal(login.status, 200);
      const token = login.json.accessToken;

      const envId = "env_activity_host";
      const envKeys = generateEd25519KeyPair();
      const chalRes = await fetch(`${origin}/v1/client/environment-link-challenges`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: false,
        }),
      });
      const { challenge } = await chalRes.json();
      const now = Math.floor(Date.now() / 1000);
      const linkProof = signEd25519Jwt({
        privateKeyPem: envKeys.privateKeyPem,
        typ: "t3-env-link+jwt",
        kid: "env-k1",
        payload: {
          iss: `t3-env:${envId}`,
          aud: origin,
          sub: envId,
          jti: NodeCrypto.randomUUID(),
          iat: now,
          exp: now + 300,
          challenge,
          descriptor: { environmentId: envId, label: "Mac Studio" },
          environmentId: envId,
          environmentPublicKey: envKeys.publicKeyPem,
          endpoint: {
            httpBaseUrl: "http://127.0.0.1:41234",
            wsBaseUrl: "ws://127.0.0.1:41234",
            providerKind: "manual",
          },
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 41234 },
          scopes: ["agent_activity_notifications"],
        },
      });
      const linkRes = await fetch(`${origin}/v1/client/environment-links`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          proof: linkProof,
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: false,
        }),
      });
      NodeAssert.equal(linkRes.status, 200);
      const { environmentCredential } = await linkRes.json();

      const dpopSigner = makeDpopSigner();
      const dpopUrl = `${origin}/v1/client/dpop-token`;
      const dpopRes = await fetch(dpopUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          DPoP: dpopSigner.sign({ method: "POST", url: dpopUrl }),
        },
        body: JSON.stringify({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          subject_token: token,
          subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
          requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
          client_id: "t3-mobile",
          scope: "mobile:registration",
        }),
      });
      NodeAssert.equal(dpopRes.status, 200);
      const { access_token: dpopToken } = await dpopRes.json();

      const snapshotUrl = `${origin}/v1/mobile/agent-activity`;
      const fetchSnapshot = async () => {
        const res = await fetch(snapshotUrl, {
          headers: {
            Authorization: `DPoP ${dpopToken}`,
            DPoP: dpopSigner.sign({ method: "GET", url: snapshotUrl, accessToken: dpopToken }),
          },
        });
        NodeAssert.equal(res.status, 200);
        return res.json();
      };

      NodeAssert.equal((await fetchSnapshot()).aggregate, null);

      const publish = async (threadId, phase) => {
        const res = await fetch(
          `${origin}/v1/environments/${envId}/threads/${threadId}/agent-activity`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${environmentCredential}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              state: {
                environmentId: envId,
                threadId,
                projectTitle: "t3code",
                threadTitle: "Fix notifications",
                phase,
                headline: "Approval needed",
                modelTitle: "gpt-5",
                updatedAt: new Date().toISOString(),
                deepLink: `/threads/${envId}/${threadId}`,
              },
            }),
          },
        );
        NodeAssert.equal(res.status, 200);
      };
      await publish("thread_1", "waiting_for_approval");

      const liveSnapshot = await fetchSnapshot();
      NodeAssert.equal(liveSnapshot.aggregate.activeCount, 1);
      NodeAssert.equal(liveSnapshot.aggregate.attentionCount, 1);
      NodeAssert.equal(liveSnapshot.aggregate.activities.length, 1);
      NodeAssert.equal(liveSnapshot.aggregate.activities[0].status, "Approval");
      NodeAssert.equal(liveSnapshot.aggregate.activities[0].threadTitle, "Fix notifications");

      const clearRes = await fetch(
        `${origin}/v1/environments/${envId}/threads/thread_1/agent-activity`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${environmentCredential}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ state: null }),
        },
      );
      NodeAssert.equal(clearRes.status, 200);
      NodeAssert.equal((await fetchSnapshot()).aggregate, null);

      for (let i = 0; i < 8; i++) {
        await publish(`thread_${i}`, i % 2 ? "waiting_for_input" : "waiting_for_approval");
      }
      const { aggregate } = await fetchSnapshot();
      NodeAssert.equal(aggregate.activeCount, 8);
      NodeAssert.equal(aggregate.attentionCount, 8);
      NodeAssert.equal(aggregate.activities.length, 5);
      await publish("thread_7", "completed");
      NodeAssert.equal((await fetchSnapshot()).aggregate.attentionCount, 7);
      const unlink = await fetch(`${origin}/v1/client/environment-links/${envId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      NodeAssert.equal(unlink.status, 200);
      NodeAssert.equal((await fetchSnapshot()).aggregate, null);
    } finally {
      await relay.close();
    }
  },
);
