// oxlint-disable t3code/no-wall-clock-in-tests -- integration test verifies live JWT exp/iat against real server clock
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeTest from "node:test";

import {
  base64UrlEncode,
  computeJwkThumbprint,
  generateEd25519KeyPair,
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
