// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-date, t3code/no-wall-clock-in-tests -- End-to-end integration test against live self-hosted relay HTTP/WS server.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { describe, expect, it } from "@effect/vitest";
import * as Headers from "effect/http/Headers";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";

import {
  SELF_HOSTED_FORWARDED_PREFIX_HEADER,
  SELF_HOSTED_TUNNEL_SECRET,
  SELF_HOSTED_TUNNEL_SECRET_HEADER,
  dpopRequestUrl,
} from "../requestUrl.ts";
import { SelfHostedTunnelClient } from "./SelfHostedTunnelClient.ts";

// Import the real self-hosted relay server to test the tunnel end-to-end.
const relayModuleUrl = new URL(
  "../../../../infra/self-hosted-relay/src/server.mjs",
  import.meta.url,
);
const cryptoModuleUrl = new URL(
  "../../../../infra/self-hosted-relay/src/crypto.mjs",
  import.meta.url,
);

describe("SelfHostedTunnelClient", () => {
  it("connects to self-hosted relay and proxies HTTP + WebSocket with verified DPoP prefix headers", async () => {
    const { createSelfHostedRelayServer } = (await import(relayModuleUrl.href)) as {
      createSelfHostedRelayServer: (options: Record<string, unknown>) => {
        server: NodeHttp.Server;
        close: () => Promise<void>;
      };
    };
    const { generateEd25519KeyPair, signEd25519Jwt } = (await import(cryptoModuleUrl.href)) as {
      generateEd25519KeyPair: () => { publicKeyPem: string; privateKeyPem: string };
      signEd25519Jwt: (input: Record<string, unknown>) => string;
    };

    const relay = createSelfHostedRelayServer({
      dbPath: ":memory:",
      relayToken: "e2e-relay-token",
    });
    await new Promise<void>((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    const relayPort = (relay.server.address() as { port: number }).port;
    const relayOrigin = `http://127.0.0.1:${relayPort}`;

    let capturedSecret: string | undefined;
    let capturedPrefix: string | undefined;

    const localServer = NodeHttp.createServer(async (req, res) => {
      capturedSecret = String(req.headers[SELF_HOSTED_TUNNEL_SECRET_HEADER] ?? "");
      capturedPrefix = String(req.headers[SELF_HOSTED_FORWARDED_PREFIX_HEADER] ?? "");
      const chunks: Array<Buffer> = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          method: req.method,
          path: req.url,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", resolve));
    const localPort = (localServer.address() as { port: number }).port;

    let tunnelClient: SelfHostedTunnelClient | null = null;
    try {
      const loginRes = await fetch(`${relayOrigin}/v1/self-auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "e2e-relay-token" }),
      });
      const loginBody = (await loginRes.json()) as { accessToken: string };

      const chalRes = await fetch(`${relayOrigin}/v1/client/environment-link-challenges`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${loginBody.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: true,
        }),
      });
      const { challenge } = (await chalRes.json()) as { challenge: string };

      const envId = "env_tunnel_client_e2e";
      const envKeys = generateEd25519KeyPair();
      const now = Math.floor(Date.now() / 1000);
      const proof = signEd25519Jwt({
        privateKeyPem: envKeys.privateKeyPem,
        typ: "t3-env-link+jwt",
        kid: "env-k1",
        payload: {
          iss: `t3-env:${envId}`,
          aud: relayOrigin,
          sub: envId,
          jti: NodeCrypto.randomUUID(),
          iat: now,
          exp: now + 300,
          challenge,
          descriptor: { environmentId: envId, label: "E2E Host" },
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

      const linkRes = await fetch(`${relayOrigin}/v1/client/environment-links`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${loginBody.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          proof,
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: true,
        }),
      });
      const linkBody = (await linkRes.json()) as {
        endpoint: { httpBaseUrl: string; providerKind: string };
        endpointRuntime: { connectorToken: string };
      };
      expect(linkBody.endpoint.providerKind).toBe("t3_relay");

      let resolveConnected!: () => void;
      const connectedPromise = new Promise<void>((resolve) => {
        resolveConnected = resolve;
      });
      tunnelClient = new SelfHostedTunnelClient({
        relayUrl: relayOrigin,
        connectorToken: linkBody.endpointRuntime.connectorToken,
        localOrigin: `http://127.0.0.1:${localPort}`,
        onConnected: () => resolveConnected(),
      });
      tunnelClient.start();
      await connectedPromise;

      const res = await fetch(`${linkBody.endpoint.httpBaseUrl}/hello?x=1`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "via-tunnel",
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        method: "POST",
        path: "/hello?x=1",
        body: "via-tunnel",
      });
      expect(capturedSecret).toBe(SELF_HOSTED_TUNNEL_SECRET);
      expect(capturedPrefix).toBe(`/v1/t/${envId}`);
    } finally {
      tunnelClient?.stop();
      await new Promise<void>((resolve) => localServer.close(() => resolve()));
      await relay.close();
    }
  });

  it("dpopRequestUrl only prepends forwarded prefix when tunnel secret matches", () => {
    const trusted = HttpServerRequest.fromWeb(
      new Request("http://47.100.0.130/oauth/token"),
    ).modify({
      headers: Headers.fromInput({
        host: "47.100.0.130",
        [SELF_HOSTED_TUNNEL_SECRET_HEADER]: SELF_HOSTED_TUNNEL_SECRET,
        [SELF_HOSTED_FORWARDED_PREFIX_HEADER]: "/v1/t/env-1",
      }),
    });
    expect(Option.getOrNull(dpopRequestUrl(trusted))?.href).toBe(
      "http://47.100.0.130/v1/t/env-1/oauth/token",
    );

    const forged = HttpServerRequest.fromWeb(new Request("http://47.100.0.130/oauth/token")).modify(
      {
        headers: Headers.fromInput({
          host: "47.100.0.130",
          [SELF_HOSTED_TUNNEL_SECRET_HEADER]: "wrong-secret",
          [SELF_HOSTED_FORWARDED_PREFIX_HEADER]: "/v1/t/env-1",
        }),
      },
    );
    expect(Option.getOrNull(dpopRequestUrl(forged))?.href).toBe("http://47.100.0.130/oauth/token");
  });
});
