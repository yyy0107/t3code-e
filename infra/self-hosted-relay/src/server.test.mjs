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

NodeTest.test("full self-hosted auth + T3 relay link, status, and connect flow", async () => {
  const relay = createSelfHostedRelayServer({
    dbPath: ":memory:",
    initUsername: "alice",
    initPassword: "super-secret-password",
    initDisplayName: "Alice",
  });
  await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
  const relayPort = relay.server.address().port;
  const relayOrigin = `http://127.0.0.1:${relayPort}`;

  // Spin up a mock T3 Code environment server on localhost (simulating an EasyTier node)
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
      const descriptor = {
        environmentId,
        label: "Alice Mac",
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
      res.end(JSON.stringify({ environmentId, status: "online", descriptor, checkedAt, proof }));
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
    // 1. Login with wrong password fails
    const badLogin = await fetch(`${relayOrigin}/v1/self-auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "wrong" }),
    });
    NodeAssert.equal(badLogin.status, 401);

    // 2. Login with valid password succeeds
    const loginRes = await fetch(`${relayOrigin}/v1/self-auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "super-secret-password" }),
    });
    NodeAssert.equal(loginRes.status, 200);
    const login = await loginRes.json();
    NodeAssert.equal(login.user.username, "alice");
    NodeAssert.ok(login.accessToken);
    NodeAssert.ok(login.refreshToken);

    // 3. Refresh token rotates
    const refreshRes = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: login.refreshToken }),
    });
    NodeAssert.equal(refreshRes.status, 200);
    const refreshed = await refreshRes.json();
    NodeAssert.notEqual(refreshed.refreshToken, login.refreshToken);
    // Old refresh token is revoked
    const replayRefresh = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: login.refreshToken }),
    });
    NodeAssert.equal(replayRefresh.status, 401);

    const bearer = refreshed.accessToken;

    // 4. Environment link challenge + signed Ed25519 link proof
    const challengeRes = await fetch(`${relayOrigin}/v1/client/environment-link-challenges`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: false,
      }),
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
          label: "Alice Mac",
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
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        proof: linkProof,
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: false,
      }),
    });
    NodeAssert.equal(linkRes.status, 200);
    const linked = await linkRes.json();
    NodeAssert.equal(linked.ok, true);
    NodeAssert.equal(linked.endpoint.httpBaseUrl, envOrigin);
    NodeAssert.equal(linked.endpointRuntime, null);
    pinnedMintKeyPem = linked.cloudMintPublicKey;

    // 5. List environments
    const listRes = await fetch(`${relayOrigin}/v1/environments`, {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    NodeAssert.equal(listRes.status, 200);
    const listed = await listRes.json();
    NodeAssert.equal(listed.environments.length, 1);
    NodeAssert.equal(listed.environments[0].environmentId, environmentId);

    // 6. Exchange user JWT for DPoP access token
    const dpop = makeDpopSigner();
    const tokenUrl = `${relayOrigin}/v1/client/dpop-token`;
    const dpopTokenRes = await fetch(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        DPoP: dpop.sign({ method: "POST", url: tokenUrl }),
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: bearer,
        subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        resource: relayOrigin,
        scope: "environment:connect environment:status",
        client_id: "t3-mobile",
      }),
    });
    NodeAssert.equal(dpopTokenRes.status, 200);
    const dpopToken = await dpopTokenRes.json();
    NodeAssert.equal(dpopToken.token_type, "DPoP");

    // 7. Check environment status over DPoP -> triggers mutual Ed25519 health check
    const statusUrl = `${relayOrigin}/v1/environments/${environmentId}/status`;
    const statusRes = await fetch(statusUrl, {
      method: "POST",
      headers: {
        Authorization: `DPoP ${dpopToken.access_token}`,
        DPoP: dpop.sign({ method: "POST", url: statusUrl, accessToken: dpopToken.access_token }),
      },
    });
    NodeAssert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    NodeAssert.equal(statusBody.status, "online");
    NodeAssert.equal(statusBody.descriptor.label, "Alice Mac");

    // 8. Connect to environment over DPoP -> mints DPoP-bound bootstrap credential
    const connectUrl = `${relayOrigin}/v1/environments/${environmentId}/connect`;
    const connectRes = await fetch(connectUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `DPoP ${dpopToken.access_token}`,
        DPoP: dpop.sign({ method: "POST", url: connectUrl, accessToken: dpopToken.access_token }),
      },
      body: JSON.stringify({ clientProofKeyThumbprint: dpop.thumbprint }),
    });
    NodeAssert.equal(connectRes.status, 200);
    const connected = await connectRes.json();
    NodeAssert.equal(connected.credential, "bootstrap-cred-xyz");
    NodeAssert.equal(connected.endpoint.httpBaseUrl, envOrigin);
  } finally {
    await new Promise((resolve) => mockEnvServer.close(resolve));
    await relay.close();
  }
});

async function loginUser(origin, username, password, deviceLabel = "Test Browser") {
  const res = await fetch(`${origin}/v1/self-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, deviceLabel }),
  });
  const json = await res.json();
  return { status: res.status, json };
}

NodeTest.test(
  "role migration from legacy DB, initial admin promotion, and CLI user role",
  async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-mig-"));
    const dbPath = NodePath.join(tmpDir, "legacy.sqlite");
    const cliPath = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "./cli.mjs",
    );

    try {
      // Create a legacy database WITHOUT the role column
      const legacyDb = new NodeSqlite.DatabaseSync(dbPath);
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
          hashPassword("password123"),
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
          hashPassword("password123"),
          "2025-01-02T00:00:00.000Z",
          "2025-01-02T00:00:00.000Z",
        );
      legacyDb.close();

      // Boot server without initUsername -> earliest active user should be promoted to admin
      const relay = createSelfHostedRelayServer({ dbPath });
      try {
        const early = relay.store.getUserByUsername("early");
        const late = relay.store.getUserByUsername("late");
        NodeAssert.equal(early.role, "admin");
        NodeAssert.equal(late.role, "user");

        // Last active admin guardrails on store
        NodeAssert.throws(
          () => relay.store.updateUser(early.id, { role: "user" }),
          /last active admin/i,
        );
        NodeAssert.throws(
          () => relay.store.updateUser(early.id, { disabled: true }),
          /last active admin/i,
        );
        NodeAssert.throws(() => relay.store.deleteUser("early"), /last active admin/i);
        NodeAssert.throws(() => relay.store.deleteUserById(early.id), /last active admin/i);
      } finally {
        await relay.close();
      }

      // CLI user role & user list commands
      const promoteOut = NodeChildProcess.execFileSync(
        process.execPath,
        [cliPath, "user", "role", "late", "admin"],
        { env: { ...process.env, DB_PATH: dbPath }, encoding: "utf8" },
      );
      NodeAssert.match(promoteOut, /late -> admin/);

      const listOut = NodeChildProcess.execFileSync(process.execPath, [cliPath, "user", "list"], {
        env: { ...process.env, DB_PATH: dbPath },
        encoding: "utf8",
      });
      NodeAssert.match(listOut, /early\tadmin\tactive/);
      NodeAssert.match(listOut, /late\tadmin\tactive/);
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "admin API RBAC, users, environments probe/unlink, devices, sessions, and audit logs export",
  async () => {
    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      initUsername: "admin",
      initPassword: "admin-password",
      initDisplayName: "Admin User",
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const relayOrigin = `http://127.0.0.1:${relay.server.address().port}`;

    // Mock healthy environment server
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
          expectedAudience: "t3-env:env_admin_host",
        });
        const proof = signEd25519Jwt({
          privateKeyPem: envKeys.privateKeyPem,
          typ: "t3-env-health+jwt",
          payload: {
            iss: "t3-env:env_admin_host",
            aud: relayOrigin,
            sub: "env_admin_host",
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 300,
            environmentId: "env_admin_host",
            requestNonce: verified.payload.nonce,
            status: "online",
            descriptor: { environmentId: "env_admin_host", label: "Admin Host" },
            checkedAt: new Date().toISOString(),
          },
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ environmentId: "env_admin_host", status: "online", proof }));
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

      // Admin login returns role: "admin"
      const adminLogin = await loginUser(relayOrigin, "admin", "admin-password", "Admin Mac");
      NodeAssert.equal(adminLogin.status, 200);
      NodeAssert.equal(adminLogin.json.user.role, "admin");
      const adminToken = adminLogin.json.accessToken;
      const adminId = adminLogin.json.user.id;

      // /v1/self-auth/me includes role
      const meRes = await fetch(`${relayOrigin}/v1/self-auth/me`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      NodeAssert.equal(meRes.status, 200);
      NodeAssert.equal((await meRes.json()).user.role, "admin");

      // Admin creates normal user bob
      const createBobRes = await fetch(`${relayOrigin}/admin/api/users`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "bob",
          password: "bob-password",
          displayName: "Bob Dev",
          role: "user",
        }),
      });
      NodeAssert.equal(createBobRes.status, 201);
      const bob = (await createBobRes.json()).user;
      NodeAssert.equal(bob.role, "user");

      // Duplicate user returns 409
      const dupRes = await fetch(`${relayOrigin}/admin/api/users`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ username: "bob", password: "bob-password" }),
      });
      NodeAssert.equal(dupRes.status, 409);

      // Self-demote, self-disable, self-delete blocked (400)
      const selfDemote = await fetch(`${relayOrigin}/admin/api/users/${adminId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ role: "user" }),
      });
      NodeAssert.equal(selfDemote.status, 400);

      const selfDisable = await fetch(`${relayOrigin}/admin/api/users/${adminId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ disabled: true }),
      });
      NodeAssert.equal(selfDisable.status, 400);

      const selfDelete = await fetch(`${relayOrigin}/admin/api/users/${adminId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      NodeAssert.equal(selfDelete.status, 400);

      // Bob logs in
      const bobLogin = await loginUser(relayOrigin, "bob", "bob-password", "Bob iPhone");
      NodeAssert.equal(bobLogin.status, 200);
      NodeAssert.equal(bobLogin.json.user.role, "user");
      const bobToken = bobLogin.json.accessToken;
      const bobRefresh = bobLogin.json.refreshToken;

      // Normal user gets 403 on admin-only user endpoints
      const bobUsersRes = await fetch(`${relayOrigin}/admin/api/users`, {
        headers: { Authorization: `Bearer ${bobToken}` },
      });
      NodeAssert.equal(bobUsersRes.status, 403);

      // Seed environments and devices for both admin and bob
      relay.store.upsertEnvironmentLink({
        environmentId: "env_admin_host",
        userId: adminId,
        label: "Admin Host",
        httpBaseUrl: envOrigin,
        wsBaseUrl: envOrigin.replace("http", "ws"),
        providerKind: "manual",
        environmentPublicKey: envKeys.publicKeyPem,
      });
      relay.store.upsertEnvironmentLink({
        environmentId: "env_bob_offline",
        userId: bob.id,
        label: "Bob Offline Host",
        httpBaseUrl: "http://127.0.0.1:1",
        wsBaseUrl: "ws://127.0.0.1:1",
        providerKind: "manual",
        environmentPublicKey: envKeys.publicKeyPem,
      });
      relay.store.upsertMobileDevice(adminId, {
        deviceId: "dev_admin_1",
        label: "Admin iPhone",
        platform: "ios",
        iosMajorVersion: 18,
        appVersion: "1.0.0",
      });
      relay.store.upsertMobileDevice(bob.id, {
        deviceId: "dev_bob_1",
        label: "Bob Pixel",
        platform: "android",
        androidApiLevel: 35,
        appVersion: "1.0.1",
      });

      // Environments scoping: admin sees 2, bob sees 1
      const adminEnvs = await (
        await fetch(`${relayOrigin}/admin/api/environments`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json();
      NodeAssert.equal(adminEnvs.environments.length, 2);

      const bobEnvs = await (
        await fetch(`${relayOrigin}/admin/api/environments`, {
          headers: { Authorization: `Bearer ${bobToken}` },
        })
      ).json();
      NodeAssert.equal(bobEnvs.environments.length, 1);
      NodeAssert.equal(bobEnvs.environments[0].environmentId, "env_bob_offline");

      // Bob cannot probe or delete admin's environment (403)
      const bobProbeAdmin = await fetch(
        `${relayOrigin}/admin/api/environments/env_admin_host/probe`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${bobToken}` },
        },
      );
      NodeAssert.equal(bobProbeAdmin.status, 403);

      const bobDeleteAdminEnv = await fetch(
        `${relayOrigin}/admin/api/environments/env_admin_host`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${bobToken}` },
        },
      );
      NodeAssert.equal(bobDeleteAdminEnv.status, 403);

      // Admin probes live host -> online with latencyMs
      const probeOnlineRes = await fetch(
        `${relayOrigin}/admin/api/environments/env_admin_host/probe`,
        { method: "POST", headers: { Authorization: `Bearer ${adminToken}` } },
      );
      NodeAssert.equal(probeOnlineRes.status, 200);
      const probeOnline = await probeOnlineRes.json();
      NodeAssert.equal(probeOnline.status, "online");
      NodeAssert.equal(typeof probeOnline.latencyMs, "number");
      NodeAssert.ok(probeOnline.checkedAt);

      // Bob probes unreachable host -> offline with endpointFailure
      const probeOfflineRes = await fetch(
        `${relayOrigin}/admin/api/environments/env_bob_offline/probe`,
        { method: "POST", headers: { Authorization: `Bearer ${bobToken}` } },
      );
      NodeAssert.equal(probeOfflineRes.status, 200);
      const probeOffline = await probeOfflineRes.json();
      NodeAssert.equal(probeOffline.status, "offline");
      NodeAssert.ok(probeOffline.endpointFailure);

      // Admin unlinks Bob's environment
      const unlinkRes = await fetch(`${relayOrigin}/admin/api/environments/env_bob_offline`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      NodeAssert.equal(unlinkRes.status, 200);
      NodeAssert.equal(relay.store.getEnvironmentLinkById("env_bob_offline"), null);

      // Devices scoping + deletion
      const adminDevices = await (
        await fetch(`${relayOrigin}/admin/api/devices`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json();
      NodeAssert.equal(adminDevices.devices.length, 2);

      const bobDevices = await (
        await fetch(`${relayOrigin}/admin/api/devices`, {
          headers: { Authorization: `Bearer ${bobToken}` },
        })
      ).json();
      NodeAssert.equal(bobDevices.devices.length, 1);
      NodeAssert.equal(bobDevices.devices[0].deviceId, "dev_bob_1");

      // Bob cannot delete admin's device
      const bobDelAdminDev = await fetch(
        `${relayOrigin}/admin/api/devices/${adminId}/dev_admin_1`,
        { method: "DELETE", headers: { Authorization: `Bearer ${bobToken}` } },
      );
      NodeAssert.equal(bobDelAdminDev.status, 403);

      // Bob deletes own device
      const bobDelOwnDev = await fetch(`${relayOrigin}/admin/api/devices/${bob.id}/dev_bob_1`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${bobToken}` },
      });
      NodeAssert.equal(bobDelOwnDev.status, 200);

      // Sessions list & kick
      const adminSessions = await (
        await fetch(`${relayOrigin}/admin/api/sessions`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json();
      NodeAssert.equal(adminSessions.sessions.length, 2);
      const bobSession = adminSessions.sessions.find((s) => s.userId === bob.id);
      const adminSession = adminSessions.sessions.find((s) => s.userId === adminId);
      NodeAssert.ok(bobSession);
      NodeAssert.ok(adminSession);

      // Bob cannot kick admin's session
      const bobKickAdmin = await fetch(`${relayOrigin}/admin/api/sessions/${adminSession.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${bobToken}` },
      });
      NodeAssert.equal(bobKickAdmin.status, 404);

      // Admin kicks Bob's session -> Bob's refresh token immediately fails
      const adminKickBob = await fetch(`${relayOrigin}/admin/api/sessions/${bobSession.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      NodeAssert.equal(adminKickBob.status, 200);

      const bobRefreshAfterKick = await fetch(`${relayOrigin}/v1/self-auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: bobRefresh }),
      });
      NodeAssert.equal(bobRefreshAfterKick.status, 401);

      // Admin resets Bob's password
      const resetPwdRes = await fetch(`${relayOrigin}/admin/api/users/${bob.id}/password`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: "new-bob-password" }),
      });
      NodeAssert.equal(resetPwdRes.status, 200);
      const bobNewLogin = await loginUser(relayOrigin, "bob", "new-bob-password");
      NodeAssert.equal(bobNewLogin.status, 200);

      // Add log with special CSV characters (comma & quotes) to verify RFC-4180 export + search
      relay.store.appendAuditLog({
        category: "auth",
        event: "custom_note",
        outcome: "fail",
        userId: bob.id,
        username: "bob",
        ip: "10.0.0.9",
        target: 'Host, "Alpha"',
        detail: "line1, 100%_check",
      });

      // Audit log filtering, search, pagination
      const failLogs = await (
        await fetch(
          `${relayOrigin}/admin/api/logs?outcome=fail&q=${encodeURIComponent("100%_check")}`,
          {
            headers: { Authorization: `Bearer ${adminToken}` },
          },
        )
      ).json();
      NodeAssert.equal(failLogs.total, 1);
      NodeAssert.equal(failLogs.logs.length, 1);
      NodeAssert.equal(failLogs.logs[0].event, "custom_note");

      // Pagination check
      const page1 = await (
        await fetch(`${relayOrigin}/admin/api/logs?limit=2&offset=0`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json();
      const page2 = await (
        await fetch(`${relayOrigin}/admin/api/logs?limit=2&offset=2`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json();
      NodeAssert.ok(page1.total >= 4);
      NodeAssert.equal(page1.logs.length, 2);
      NodeAssert.equal(page2.logs.length, 2);
      NodeAssert.notEqual(page1.logs[0].id, page2.logs[0].id);

      // Normal user log scoping ignores ?userId=<adminId>
      const bobScopedLogs = await (
        await fetch(`${relayOrigin}/admin/api/logs?userId=${adminId}`, {
          headers: { Authorization: `Bearer ${bobNewLogin.json.accessToken}` },
        })
      ).json();
      NodeAssert.ok(bobScopedLogs.logs.length > 0);
      NodeAssert.ok(bobScopedLogs.logs.every((l) => l.userId === bob.id));

      // CSV export (UTF-8 BOM + RFC-4180 quoting)
      const csvRes = await fetch(
        `${relayOrigin}/admin/api/logs/export?format=csv&q=${encodeURIComponent("Alpha")}`,
        { headers: { Authorization: `Bearer ${adminToken}` } },
      );
      NodeAssert.equal(csvRes.status, 200);
      NodeAssert.equal(
        csvRes.headers.get("content-disposition"),
        'attachment; filename="t3-relay-logs.csv"',
      );
      const csvBuf = Buffer.from(await csvRes.arrayBuffer());
      NodeAssert.deepEqual(Array.from(csvBuf.subarray(0, 3)), [0xef, 0xbb, 0xbf]);
      const csvText = csvBuf.toString("utf8");
      NodeAssert.ok(csvText.startsWith("\uFEFFid,createdAt,category,event,outcome,"));
      NodeAssert.ok(csvText.includes('"Host, ""Alpha"""'));
      NodeAssert.ok(csvText.includes('"line1, 100%_check"'));

      const jsonExportRes = await fetch(
        `${relayOrigin}/admin/api/logs/export?format=json&outcome=fail`,
        { headers: { Authorization: `Bearer ${adminToken}` } },
      );
      NodeAssert.equal(jsonExportRes.status, 200);
      NodeAssert.equal(
        jsonExportRes.headers.get("content-disposition"),
        'attachment; filename="t3-relay-logs.json"',
      );
      const jsonExport = await jsonExportRes.json();
      NodeAssert.ok(Array.isArray(jsonExport.logs));
      NodeAssert.ok(jsonExport.logs.every((l) => l.outcome === "fail"));

      const overviewRes = await fetch(`${relayOrigin}/admin/api/overview`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      NodeAssert.equal(overviewRes.status, 200);
      const overview = await overviewRes.json();
      NodeAssert.equal(overview.user.role, "admin");
      NodeAssert.equal(overview.counts.users, 2);
      NodeAssert.equal(overview.counts.environments, 1);
      NodeAssert.equal(overview.counts.devices, 1);

      // Disable user revokes refresh tokens and blocks further API access
      const disableBob = await fetch(`${relayOrigin}/admin/api/users/${bob.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ disabled: true }),
      });
      NodeAssert.equal(disableBob.status, 200);
      const bobAfterDisable = await fetch(`${relayOrigin}/admin/api/overview`, {
        headers: { Authorization: `Bearer ${bobNewLogin.json.accessToken}` },
      });
      NodeAssert.equal(bobAfterDisable.status, 401);

      const deleteBob = await fetch(`${relayOrigin}/admin/api/users/${bob.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      NodeAssert.equal(deleteBob.status, 200);
      NodeAssert.equal(relay.store.getUserById(bob.id), null);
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

    // Active & historical Android APKs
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

    // Active & historical macOS DMG + companions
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
      initUsername: "admin",
      initPassword: "admin-password",
    });
    relay.store.createUser({ username: "viewer", password: "viewer-password", role: "user" });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;

    try {
      const adminToken = (await loginUser(origin, "admin", "admin-password")).json.accessToken;
      const viewerToken = (await loginUser(origin, "viewer", "viewer-password")).json.accessToken;

      // Trigger 1 symlink download + 1 direct download of active APK
      const symDl = await fetch(`${origin}/releases/t3code-nitro-nightly-latest-arm64-release.apk`);
      NodeAssert.equal(symDl.status, 200);
      await symDl.text();

      const directDl = await fetch(
        `${origin}/releases/t3code-nitro-nightly-0.2.0-arm64-release.apk`,
      );
      NodeAssert.equal(directDl.status, 200);
      await directDl.text();

      // GET /admin/api/releases as admin
      const relRes = await fetch(`${origin}/admin/api/releases`, {
        headers: { Authorization: `Bearer ${adminToken}` },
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
      NodeAssert.equal(activeApk.downloads, 2);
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

      const oldDmg = relJson.releases.find((r) => r.fileName === "T3-Code-0.1.0-arm64.dmg");
      NodeAssert.ok(oldDmg);
      NodeAssert.equal(oldDmg.isLatest, false);
      NodeAssert.equal(oldDmg.protected, false);

      // Viewer sees canDelete: false and gets 403 on DELETE
      const viewerRel = await (
        await fetch(`${origin}/admin/api/releases`, {
          headers: { Authorization: `Bearer ${viewerToken}` },
        })
      ).json();
      NodeAssert.equal(viewerRel.canDelete, false);

      const viewerDel = await fetch(`${origin}/admin/api/releases/T3-Code-0.1.0-arm64.dmg`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${viewerToken}` },
      });
      NodeAssert.equal(viewerDel.status, 403);

      // Admin blocked from deleting active latest APK, active DMG, symlink, or feed files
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
          { method: "DELETE", headers: { Authorization: `Bearer ${adminToken}` } },
        );
        NodeAssert.equal(blocked.status, 403, `Expected 403 for ${protectedTarget}`);
      }

      // Admin deletes historical macOS DMG + all 3 companion files
      const delOldDmgRes = await fetch(`${origin}/admin/api/releases/T3-Code-0.1.0-arm64.dmg`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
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

      // Verify release.delete audit entry recorded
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
  "static /admin SPA serving, immutable assets, SPA fallback, and path traversal rejection",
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

    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      publicDir,
    });
    await new Promise((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${relay.server.address().port}`;

    try {
      // GET /admin -> 302 to /admin/
      const redirectRes = await fetch(`${origin}/admin`, { redirect: "manual" });
      NodeAssert.equal(redirectRes.status, 302);
      NodeAssert.equal(redirectRes.headers.get("location"), "/admin/");

      // GET /admin/ -> index.html with no-cache
      const indexRes = await fetch(`${origin}/admin/`);
      NodeAssert.equal(indexRes.status, 200);
      NodeAssert.match(indexRes.headers.get("content-type"), /text\/html/);
      NodeAssert.equal(indexRes.headers.get("cache-control"), "no-cache");
      NodeAssert.match(await indexRes.text(), /id='root'/);

      // GET /admin/assets/app.js -> immutable cache + JS mime
      const jsRes = await fetch(`${origin}/admin/assets/app.js`);
      NodeAssert.equal(jsRes.status, 200);
      NodeAssert.match(jsRes.headers.get("content-type"), /application\/javascript/);
      NodeAssert.equal(jsRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
      NodeAssert.equal(await jsRes.text(), "console.log('admin');");

      // SPA client route -> index.html with no-cache
      const spaRes = await fetch(`${origin}/admin/users/settings`);
      NodeAssert.equal(spaRes.status, 200);
      NodeAssert.equal(spaRes.headers.get("cache-control"), "no-cache");
      NodeAssert.match(await spaRes.text(), /id='root'/);

      // Missing asset with extension -> 404 (not index.html)
      const missingAsset = await fetch(`${origin}/admin/assets/does-not-exist.js`);
      NodeAssert.equal(missingAsset.status, 404);

      // Path traversal blocked (403) using raw HTTP request so client doesn't normalize %2e%2e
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

      // Unknown /admin/api/* returns JSON 404 (not SPA HTML)
      const unknownApi = await fetch(`${origin}/admin/api/unknown-route`);
      NodeAssert.equal(unknownApi.status, 404);
      NodeAssert.equal((await unknownApi.json()).code, "not_found");

      // Missing publicDir returns friendly 404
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
