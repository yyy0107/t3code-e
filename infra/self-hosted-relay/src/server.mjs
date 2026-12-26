import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  buildSignedKeyManifest,
  decodeJwtUnverified,
  randomToken,
  signEd25519Jwt,
  verifyDpopProof,
  verifyEd25519Jwt,
} from "./crypto.mjs";
import { RelayStore } from "./store.mjs";

const USER_ACCESS_TOKEN_TYP = "t3-self-auth+jwt";
const DPOP_ACCESS_TOKEN_TYP = "t3-relay-dpop+jwt";
const RELAY_LINK_PROOF_TYP = "t3-env-link+jwt";
const RELAY_HEALTH_REQUEST_TYP = "t3-cloud-health+jwt";
const RELAY_HEALTH_RESPONSE_TYP = "t3-env-health+jwt";
const RELAY_MINT_REQUEST_TYP = "t3-cloud-mint+jwt";
const RELAY_MINT_RESPONSE_TYP = "t3-env-mint+jwt";

const ACCESS_TOKEN_TTL_SECONDS = 3600;
const DPOP_ACCESS_TOKEN_TTL_SECONDS = 3600;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600;
const ENDPOINT_TIMEOUT_MS = 10_000;

function traceId() {
  return NodeCrypto.randomUUID();
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, DPoP, Content-Type, X-T3-Trace-Id",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendAuthError(res, reason, dpopFailureReason) {
  sendJson(res, 401, {
    _tag: "RelayAuthInvalidError",
    code: "auth_invalid",
    reason,
    ...(dpopFailureReason ? { dpopFailureReason } : {}),
    traceId: traceId(),
  });
}

async function readBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readParsedBody(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (contentType.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(raw).entries());
  }
  return JSON.parse(raw);
}

function requestOrigin(req, configuredIssuer) {
  if (configuredIssuer) return configuredIssuer.replace(/\/+$/u, "");
  const proto = String(req.headers["x-forwarded-proto"] || "http")
    .split(",")[0]
    .trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "127.0.0.1")
    .split(",")[0]
    .trim();
  return `${proto}://${host}`;
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  const realIp = String(req.headers["x-real-ip"] || "").trim();
  const raw = forwarded || realIp || req.socket?.remoteAddress || "";
  return raw.replace(/^::ffff:/u, "") || "unknown";
}

function contentTypeForFile(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".html")) return "text/html; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "text/yaml; charset=utf-8";
  if (lower.endsWith(".apk")) return "application/vnd.android.package-archive";
  if (lower.endsWith(".dmg")) return "application/x-apple-diskimage";
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".exe")) return "application/vnd.microsoft.portable-executable";
  if (lower.endsWith(".gz") || lower.endsWith(".tgz")) return "application/gzip";
  return "application/octet-stream";
}

function classifyReleasePath(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".yml") || lower.endsWith(".yaml") || lower.endsWith(".json")) {
    return { category: "update", event: "check" };
  }
  if (lower === "index.html") {
    return { category: "download", event: "page" };
  }
  return { category: "download", event: "file" };
}

function parseBearer(req) {
  const header = String(req.headers.authorization || "").trim();
  const match = /^Bearer\s+(.+)$/iu.exec(header);
  return match ? match[1].trim() : null;
}

function parseDpopAuth(req) {
  const header = String(req.headers.authorization || "").trim();
  const match = /^DPoP\s+(.+)$/iu.exec(header);
  return match ? match[1].trim() : null;
}

function classifyEndpointError(err) {
  const message = String(err?.cause?.code || err?.code || err?.message || "");
  if (message.includes("AbortError") || message.includes("Timeout")) return "timeout";
  if (message.includes("ECONNREFUSED")) return "refused";
  if (message.includes("ENOTFOUND")) return "dns";
  return "unknown";
}

export function createSelfHostedRelayServer(options = {}) {
  const dbPath = options.dbPath ?? NodePath.resolve(process.cwd(), "data/relay.sqlite");
  const releasesDir = options.releasesDir ? NodePath.resolve(options.releasesDir) : null;
  const configuredIssuer = options.issuer ? options.issuer.replace(/\/+$/u, "") : null;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const store = new RelayStore(dbPath);
  const mintKeys = store.getOrCreateMintKeyPair();

  function recordAudit(entry) {
    const saved = store.appendAuditLog(entry);
    const parts = [
      `[${saved.createdAt}]`,
      `[${saved.category}.${saved.event}]`,
      `status=${saved.outcome}`,
      saved.username ? `user=${saved.username}` : null,
      saved.ip ? `ip=${saved.ip}` : null,
      saved.target ? `target=${JSON.stringify(saved.target)}` : null,
      saved.detail ? `detail=${JSON.stringify(saved.detail)}` : null,
    ].filter(Boolean);
    console.log(`[self-hosted-relay] ${parts.join(" ")}`);
    return saved;
  }

  if (options.initUsername && options.initPassword) {
    store.ensureUser({
      username: options.initUsername,
      password: options.initPassword,
      displayName: options.initDisplayName || options.initUsername,
    });
  }

  function issueUserAccessToken(user, issuer) {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + ACCESS_TOKEN_TTL_SECONDS;
    const token = signEd25519Jwt({
      privateKeyPem: mintKeys.privateKeyPem,
      typ: USER_ACCESS_TOKEN_TYP,
      kid: mintKeys.kid,
      payload: {
        iss: issuer,
        aud: "t3-code-relay",
        sub: user.id,
        username: user.username,
        name: user.displayName,
        jti: NodeCrypto.randomUUID(),
        iat: now,
        exp,
      },
    });
    return {
      accessToken: token,
      expiresAt: new Date(exp * 1000).toISOString(),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  function verifyUserBearerToken(token) {
    const { payload } = verifyEd25519Jwt({
      token,
      publicKeyPem: mintKeys.publicKeyPem,
      expectedTyp: USER_ACCESS_TOKEN_TYP,
      expectedAudience: "t3-code-relay",
    });
    if (typeof payload.sub !== "string" || !payload.sub) {
      throw new Error("Missing sub");
    }
    const user = store.getUserById(payload.sub);
    if (!user || user.disabled) {
      throw new Error("User not active");
    }
    return {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      token,
    };
  }

  function requireUserBearer(req, res) {
    const token = parseBearer(req);
    if (!token) {
      sendAuthError(res, "missing_bearer");
      return null;
    }
    try {
      return verifyUserBearerToken(token);
    } catch {
      sendAuthError(res, "invalid_bearer");
      return null;
    }
  }

  function requireDpopClient(req, res, expectedScope, fullUrl) {
    const accessToken = parseDpopAuth(req);
    if (!accessToken) {
      sendAuthError(res, "missing_bearer");
      return null;
    }
    let tokenPayload;
    try {
      const verified = verifyEd25519Jwt({
        token: accessToken,
        publicKeyPem: mintKeys.publicKeyPem,
        expectedTyp: DPOP_ACCESS_TOKEN_TYP,
      });
      tokenPayload = verified.payload;
    } catch {
      sendAuthError(res, "invalid_bearer");
      return null;
    }
    let dpop;
    try {
      dpop = verifyDpopProof({
        dpopHeader: req.headers.dpop,
        expectedMethod: req.method,
        expectedUrl: fullUrl,
        accessToken,
      });
    } catch {
      sendAuthError(res, "invalid_dpop", "invalid_proof");
      return null;
    }
    if (!tokenPayload.cnf || tokenPayload.cnf.jkt !== dpop.thumbprint) {
      sendAuthError(res, "invalid_dpop", "thumbprint_mismatch");
      return null;
    }
    const scopes = String(tokenPayload.scope || "")
      .split(/\s+/u)
      .filter(Boolean);
    if (expectedScope && !scopes.includes(expectedScope)) {
      sendAuthError(res, "not_authorized");
      return null;
    }
    const user = store.getUserById(tokenPayload.sub);
    if (!user || user.disabled) {
      sendAuthError(res, "not_authorized");
      return null;
    }
    return {
      userId: user.id,
      username: user.username,
      proofKeyThumbprint: dpop.thumbprint,
      scopes,
    };
  }

  function requireEnvironmentBearer(req, res) {
    const token = parseBearer(req);
    if (!token) {
      sendAuthError(res, "missing_bearer");
      return null;
    }
    const env = store.authenticateEnvironment(token);
    if (!env) {
      sendAuthError(res, "invalid_bearer");
      return null;
    }
    return env;
  }

  async function callEnvironmentEndpoint(url, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ENDPOINT_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: controller.signal,
      });
      const text = await response.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return { status: response.status, ok: response.ok, json, text };
    } finally {
      clearTimeout(timer);
    }
  }

  const server = NodeHttp.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, DPoP, Content-Type, X-T3-Trace-Id",
        "Access-Control-Max-Age": "86400",
      });
      res.end();
      return;
    }

    const origin = requestOrigin(req, configuredIssuer);
    const ip = clientIp(req);
    const parsedUrl = new URL(req.url || "/", origin);
    const pathname = parsedUrl.pathname;
    const fullUrl = `${origin}${pathname}`;

    try {
      // Root status page
      if (req.method === "GET" && pathname === "/") {
        const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>T3 Code Self-Hosted Relay</title></head><body style="font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;line-height:1.6"><h1>T3 Code Self-Hosted Auth &amp; Relay</h1><p>Status: <strong>OK</strong></p><p>Issuer: <code>${origin}</code></p><p>Key ID: <code>${mintKeys.kid}</code></p><p>Use this URL as <code>T3CODE_RELAY_URL</code> in T3 Code Mobile, Web/Desktop, and CLI.</p></body></html>`;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "relay" });
        return;
      }

      // ─── Self-hosted Releases & Update Feed (with update/download audit logs) ───
      if (releasesDir && (req.method === "GET" || req.method === "HEAD") && (pathname === "/releases" || pathname.startsWith("/releases/"))) {
        if (pathname === "/releases") {
          res.writeHead(308, { Location: "/releases/" });
          res.end();
          return;
        }
        let relName;
        try {
          relName = decodeURIComponent(pathname.slice("/releases/".length));
        } catch {
          sendJson(res, 400, { code: "bad_request", message: "Invalid path encoding." });
          return;
        }
        if (!relName || relName.endsWith("/")) relName = `${relName}index.html`;
        if (relName.includes("\0") || relName.includes("..")) {
          sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
          return;
        }
        let rootReal;
        let fileReal;
        try {
          rootReal = NodeFS.realpathSync(releasesDir);
          const candidate = NodePath.resolve(rootReal, relName);
          if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${NodePath.sep}`)) {
            sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
            return;
          }
          fileReal = NodeFS.realpathSync(candidate);
          if (fileReal !== rootReal && !fileReal.startsWith(`${rootReal}${NodePath.sep}`)) {
            sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
            return;
          }
        } catch {
          sendJson(res, 404, { code: "not_found", message: `Not found: ${pathname}` });
          return;
        }
        const stat = NodeFS.statSync(fileReal);
        if (!stat.isFile()) {
          sendJson(res, 404, { code: "not_found", message: `Not found: ${pathname}` });
          return;
        }
        const totalSize = stat.size;
        const resolvedName = NodePath.basename(fileReal);
        const requestedName = NodePath.basename(relName);
        const ua = String(req.headers["user-agent"] || "").slice(0, 120);
        const { category, event } = classifyReleasePath(requestedName);
        const rangeHeader = String(req.headers.range || "").trim();
        let start = 0;
        let end = totalSize - 1;
        let statusCode = 200;
        if (rangeHeader.startsWith("bytes=") && totalSize > 0) {
          const [rawStart, rawEnd] = rangeHeader.slice(6).split("-").map((s) => s.trim());
          const parsedStart = rawStart === "" ? totalSize - Number(rawEnd) : Number(rawStart);
          const parsedEnd = rawEnd === "" ? totalSize - 1 : Number(rawEnd);
          if (
            Number.isFinite(parsedStart) &&
            Number.isFinite(parsedEnd) &&
            parsedStart >= 0 &&
            parsedEnd >= parsedStart &&
            parsedStart < totalSize
          ) {
            start = parsedStart;
            end = Math.min(parsedEnd, totalSize - 1);
            statusCode = 206;
          } else {
            res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
            res.end();
            return;
          }
        }
        const chunkLength = totalSize === 0 ? 0 : end - start + 1;
        const headers = {
          "Content-Type": contentTypeForFile(resolvedName),
          "Content-Length": String(chunkLength),
          "Accept-Ranges": "bytes",
          "Last-Modified": stat.mtime.toUTCString(),
          "Cache-Control": category === "update" ? "no-cache" : "public, max-age=300",
          ...(statusCode === 206 ? { "Content-Range": `bytes ${start}-${end}/${totalSize}` } : {}),
        };
        if (req.method === "GET") {
          const detailParts = [
            resolvedName !== requestedName ? `file=${resolvedName}` : null,
            statusCode === 206 ? `range=${start}-${end}/${totalSize}` : `size=${totalSize}`,
            ua ? `ua=${ua}` : null,
          ].filter(Boolean);
          recordAudit({
            category,
            event,
            outcome: "ok",
            ip,
            target: requestedName,
            detail: detailParts.join(" "),
          });
        }
        res.writeHead(statusCode, headers);
        if (req.method === "HEAD" || chunkLength === 0) {
          res.end();
          return;
        }
        await new Promise((resolve, reject) => {
          const stream = NodeFS.createReadStream(fileReal, { start, end });
          stream.on("error", reject);
          res.on("close", resolve);
          stream.on("end", resolve);
          stream.pipe(res);
        });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/cloud-mint-keys") {
        const after = Number(parsedUrl.searchParams.get("after") || "0");
        const manifest = buildSignedKeyManifest({
          privateKeyPem: mintKeys.privateKeyPem,
          publicKeyPem: mintKeys.publicKeyPem,
          issuer: origin,
          generation: 1,
        });
        sendJson(res, 200, { manifests: after >= 1 ? [] : [manifest] });
        return;
      }

      if (req.method === "GET" && pathname === "/.well-known/oauth-authorization-server") {
        sendJson(res, 200, {
          issuer: origin,
          token_endpoint: `${origin}/v1/client/dpop-token`,
          grant_types_supported: ["urn:ietf:params:oauth:grant-type:token-exchange"],
          token_endpoint_auth_methods_supported: ["none"],
          dpop_signing_alg_values_supported: ["ES256"],
          scopes_supported: ["environment:connect", "environment:status", "mobile:registration"],
        });
        return;
      }

      if (req.method === "GET" && pathname === "/.well-known/oauth-protected-resource") {
        sendJson(res, 200, {
          resource: origin,
          authorization_servers: [origin],
          scopes_supported: ["environment:connect", "environment:status", "mobile:registration"],
          dpop_bound_access_tokens_required: true,
          dpop_signing_alg_values_supported: ["ES256"],
        });
        return;
      }

      // ─── Self-hosted User Authentication ───────────────────────────────
      if (req.method === "POST" && pathname === "/v1/self-auth/login") {
        const body = await readParsedBody(req);
        const attemptedUser = String(body.username || "").trim();
        const deviceLabel = body.deviceLabel ? String(body.deviceLabel) : null;
        const user = store.authenticateUser(attemptedUser, body.password || "");
        if (!user) {
          recordAudit({
            category: "auth",
            event: "login",
            outcome: "fail",
            username: attemptedUser || null,
            ip,
            target: deviceLabel,
            detail: "invalid_credentials",
          });
          sendJson(res, 401, {
            code: "invalid_credentials",
            message: "Invalid username or password.",
          });
          return;
        }
        const issued = issueUserAccessToken(user, origin);
        const refresh = store.createRefreshToken({
          userId: user.id,
          deviceLabel,
          ttlSeconds: REFRESH_TOKEN_TTL_SECONDS,
        });
        recordAudit({
          category: "auth",
          event: "login",
          outcome: "ok",
          userId: user.id,
          username: user.username,
          ip,
          target: deviceLabel,
        });
        sendJson(res, 200, {
          ...issued,
          refreshToken: refresh.rawToken,
          user,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/self-auth/refresh") {
        const body = await readParsedBody(req);
        const rotated = store.consumeAndRotateRefreshToken(
          body.refreshToken || "",
          REFRESH_TOKEN_TTL_SECONDS,
        );
        if (!rotated) {
          recordAudit({
            category: "auth",
            event: "refresh",
            outcome: "fail",
            ip,
            detail: "invalid_refresh_token",
          });
          sendJson(res, 401, {
            code: "invalid_refresh_token",
            message: "Session expired. Sign in again.",
          });
          return;
        }
        const issued = issueUserAccessToken(rotated.user, origin);
        recordAudit({
          category: "auth",
          event: "refresh",
          outcome: "ok",
          userId: rotated.user.id,
          username: rotated.user.username,
          ip,
        });
        sendJson(res, 200, {
          ...issued,
          refreshToken: rotated.refreshToken,
          user: rotated.user,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/self-auth/logout") {
        const body = await readParsedBody(req);
        if (body.refreshToken) {
          store.revokeRefreshToken(body.refreshToken);
        }
        recordAudit({
          category: "auth",
          event: "logout",
          outcome: "ok",
          ip,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/self-auth/audit-logs") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        const category = parsedUrl.searchParams.get("category") || "all";
        const limit = Number(parsedUrl.searchParams.get("limit") || "50");
        sendJson(res, 200, {
          logs: store.listAuditLogs({ category, userId: principal.userId, limit }),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/self-auth/me") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, {
          user: {
            id: principal.userId,
            username: principal.username,
            displayName: principal.displayName,
          },
        });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/self-auth/password") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        const body = await readParsedBody(req);
        if (!store.authenticateUser(principal.username, body.currentPassword || "")) {
          recordAudit({
            category: "auth",
            event: "password_change",
            outcome: "fail",
            userId: principal.userId,
            username: principal.username,
            ip,
            detail: "invalid_current_password",
          });
          sendJson(res, 401, {
            code: "invalid_credentials",
            message: "Current password is incorrect.",
          });
          return;
        }
        try {
          store.updatePassword(principal.username, body.newPassword || "");
        } catch (err) {
          recordAudit({
            category: "auth",
            event: "password_change",
            outcome: "fail",
            userId: principal.userId,
            username: principal.username,
            ip,
            detail: err.message,
          });
          sendJson(res, 400, { code: "invalid_password", message: err.message });
          return;
        }
        recordAudit({
          category: "auth",
          event: "password_change",
          outcome: "ok",
          userId: principal.userId,
          username: principal.username,
          ip,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      // ─── Relay Token Exchange (DPoP) ───────────────────────────────────
      if (req.method === "POST" && pathname === "/v1/client/dpop-token") {
        const body = await readParsedBody(req);
        if (
          body.grant_type !== "urn:ietf:params:oauth:grant-type:token-exchange" ||
          body.subject_token_type !== "urn:ietf:params:oauth:token-type:jwt" ||
          body.requested_token_type !== "urn:ietf:params:oauth:token-type:access_token"
        ) {
          sendAuthError(res, "invalid_bearer");
          return;
        }
        let user;
        try {
          user = verifyUserBearerToken(body.subject_token || "");
        } catch {
          recordAudit({
            category: "auth",
            event: "dpop_token",
            outcome: "fail",
            ip,
            target: body.client_id || null,
            detail: "invalid_bearer",
          });
          sendAuthError(res, "invalid_bearer");
          return;
        }
        let dpop;
        try {
          dpop = verifyDpopProof({
            dpopHeader: req.headers.dpop,
            expectedMethod: "POST",
            expectedUrl: fullUrl,
          });
        } catch {
          recordAudit({
            category: "auth",
            event: "dpop_token",
            outcome: "fail",
            userId: user.userId,
            username: user.username,
            ip,
            target: body.client_id || null,
            detail: "invalid_dpop_proof",
          });
          sendAuthError(res, "invalid_dpop", "invalid_proof");
          return;
        }
        const allowedScopes = new Set([
          "environment:connect",
          "environment:status",
          "mobile:registration",
        ]);
        const requestedScopes = String(body.scope || "")
          .split(/\s+/u)
          .filter((s) => allowedScopes.has(s));
        const scope = requestedScopes.join(" ") || "environment:connect environment:status";
        const now = Math.floor(Date.now() / 1000);
        const accessToken = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: DPOP_ACCESS_TOKEN_TYP,
          kid: mintKeys.kid,
          payload: {
            iss: origin,
            aud: origin,
            sub: user.userId,
            client_id: body.client_id || "t3-web",
            scope,
            cnf: { jkt: dpop.thumbprint },
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + DPOP_ACCESS_TOKEN_TTL_SECONDS,
          },
        });
        recordAudit({
          category: "auth",
          event: "dpop_token",
          outcome: "ok",
          userId: user.userId,
          username: user.username,
          ip,
          target: body.client_id || "t3-web",
          detail: scope,
        });
        sendJson(res, 200, {
          access_token: accessToken,
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "DPoP",
          expires_in: DPOP_ACCESS_TOKEN_TTL_SECONDS,
          scope,
        });
        return;
      }

      // ─── Relay Client Routes (Bearer) ──────────────────────────────────
      if (req.method === "GET" && pathname === "/v1/environments") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, {
          environments: store.listEnvironmentsForUser(principal.userId),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/client/devices") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        const devices = store
          .listMobileDevices(principal.userId)
          .filter((d) => d.platform === "ios" && typeof d.iosMajorVersion === "number");
        sendJson(res, 200, { devices });
        return;
      }

      if (req.method === "GET" && pathname === "/v2/client/devices") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, { devices: store.listMobileDevices(principal.userId) });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/client/host-requests") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, { requests: [] });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/client/t3chat-link") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, { available: false, link: null });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/client/environment-link-challenges") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        const now = Math.floor(Date.now() / 1000);
        const challenge = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: "t3-link-challenge+jwt",
          kid: mintKeys.kid,
          payload: {
            iss: origin,
            sub: principal.userId,
            jti: NodeCrypto.randomUUID(),
            nonce: randomToken(16),
            iat: now,
            exp: now + 300,
          },
        });
        const record = store.createLinkChallenge({
          challenge,
          userId: principal.userId,
          ttlSeconds: 300,
        });
        sendJson(res, 200, record);
        return;
      }

      if (req.method === "POST" && pathname === "/v1/client/environment-links") {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        const body = await readParsedBody(req);
        let unverified;
        try {
          unverified = decodeJwtUnverified(body.proof || "");
        } catch {
          sendJson(res, 400, {
            _tag: "RelayEnvironmentLinkProofInvalidError",
            code: "environment_link_proof_invalid",
            reason: "invalid_signature_or_scope",
            traceId: traceId(),
          });
          return;
        }
        const envPublicKey = unverified.payload?.environmentPublicKey;
        const environmentId = unverified.payload?.environmentId;
        if (typeof envPublicKey !== "string" || typeof environmentId !== "string") {
          sendJson(res, 400, {
            _tag: "RelayEnvironmentLinkProofInvalidError",
            code: "environment_link_proof_invalid",
            reason: "invalid_signature_or_scope",
            traceId: traceId(),
          });
          return;
        }
        let verified;
        try {
          verified = verifyEd25519Jwt({
            token: body.proof,
            publicKeyPem: envPublicKey,
            expectedTyp: RELAY_LINK_PROOF_TYP,
            expectedIssuer: `t3-env:${environmentId}`,
            expectedAudience: origin,
            maxTokenAgeSeconds: 300,
          });
        } catch (err) {
          if (String(err.message).includes("expired")) {
            sendJson(res, 401, {
              _tag: "RelayEnvironmentLinkProofExpiredError",
              code: "environment_link_proof_expired",
              traceId: traceId(),
            });
            return;
          }
          sendJson(res, 400, {
            _tag: "RelayEnvironmentLinkProofInvalidError",
            code: "environment_link_proof_invalid",
            reason: "invalid_signature_or_scope",
            traceId: traceId(),
          });
          return;
        }

        const p = verified.payload;
        const challengeCheck = store.consumeLinkChallenge({
          challenge: p.challenge,
          userId: principal.userId,
        });
        if (!challengeCheck.ok) {
          if (challengeCheck.reason === "expired") {
            sendJson(res, 401, {
              _tag: "RelayEnvironmentLinkProofExpiredError",
              code: "environment_link_proof_expired",
              traceId: traceId(),
            });
          } else {
            sendJson(res, 400, {
              _tag: "RelayEnvironmentLinkProofInvalidError",
              code: "environment_link_proof_invalid",
              reason: "challenge_invalid",
              traceId: traceId(),
            });
          }
          return;
        }

        const endpoint = {
          httpBaseUrl: p.endpoint.httpBaseUrl,
          wsBaseUrl: p.endpoint.wsBaseUrl,
          providerKind: "manual",
        };
        const label = p.descriptor?.label || environmentId;
        const saved = store.upsertEnvironmentLink({
          environmentId,
          userId: principal.userId,
          label,
          httpBaseUrl: endpoint.httpBaseUrl,
          wsBaseUrl: endpoint.wsBaseUrl,
          providerKind: endpoint.providerKind,
          environmentPublicKey: envPublicKey,
        });
        if (!saved.ok) {
          sendJson(res, 400, {
            _tag: "RelayEnvironmentLinkProofInvalidError",
            code: "environment_link_proof_invalid",
            reason: saved.reason,
            traceId: traceId(),
          });
          return;
        }

        recordAudit({
          category: "env",
          event: "link",
          outcome: "ok",
          userId: principal.userId,
          username: principal.username,
          ip,
          target: label,
          detail: `${endpoint.httpBaseUrl} (${environmentId})`,
        });

        sendJson(res, 200, {
          ok: true,
          cloudUserId: principal.userId,
          environmentId,
          endpoint,
          endpointRuntime: null,
          relayIssuer: origin,
          environmentCredential: saved.environmentCredential,
          cloudMintPublicKey: mintKeys.publicKeyPem,
        });
        return;
      }

      const unlinkMatch = /^\/v1\/client\/environment-links\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && unlinkMatch) {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        const environmentId = decodeURIComponent(unlinkMatch[1]);
        const existingLink = store.getEnvironmentLinkById(environmentId);
        store.deleteEnvironmentLink({ environmentId, userId: principal.userId });
        recordAudit({
          category: "env",
          event: "unlink",
          outcome: "ok",
          userId: principal.userId,
          username: principal.username,
          ip,
          target: existingLink?.label || environmentId,
          detail: environmentId,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      const releaseTunnelMatch = /^\/v1\/client\/environment-links\/([^/]+)\/tunnel$/.exec(
        pathname,
      );
      if (req.method === "DELETE" && releaseTunnelMatch) {
        const principal = requireUserBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, { ok: true });
        return;
      }

      // ─── Relay DPoP Client Routes (Status & Connect) ───────────────────
      const statusMatch = /^\/v1\/environments\/([^/]+)\/status$/.exec(pathname);
      if (req.method === "POST" && statusMatch) {
        const principal = requireDpopClient(req, res, "environment:status", fullUrl);
        if (!principal) return;
        const environmentId = decodeURIComponent(statusMatch[1]);
        const link = store.getEnvironmentLinkById(environmentId);
        if (!link || link.userId !== principal.userId) {
          sendJson(res, 403, {
            _tag: "RelayEnvironmentConnectNotAuthorizedError",
            code: "environment_connect_not_authorized",
            reason: "environment_link_not_found",
            traceId: traceId(),
          });
          return;
        }
        const endpoint = {
          httpBaseUrl: link.httpBaseUrl,
          wsBaseUrl: link.wsBaseUrl,
          providerKind: link.providerKind,
        };
        const now = Math.floor(Date.now() / 1000);
        const nonce = randomToken(18);
        const healthProof = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: RELAY_HEALTH_REQUEST_TYP,
          kid: mintKeys.kid,
          payload: {
            iss: origin,
            aud: `t3-env:${environmentId}`,
            sub: principal.userId,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 60,
            environmentId,
            nonce,
            scope: ["environment:status"],
          },
        });
        const healthUrl = `${link.httpBaseUrl.replace(/\/+$/u, "")}/api/t3-connect/health`;
        try {
          const resp = await callEnvironmentEndpoint(healthUrl, { proof: healthProof });
          if (!resp.ok || !resp.json || typeof resp.json.proof !== "string") {
            sendJson(res, 200, {
              environmentId,
              endpoint,
              status: "offline",
              checkedAt: new Date().toISOString(),
              error: `Environment health returned HTTP ${resp.status}`,
              endpointFailure: "origin_unreachable",
              endpointStatus: resp.status,
              traceId: traceId(),
            });
            return;
          }
          const verified = verifyEd25519Jwt({
            token: resp.json.proof,
            publicKeyPem: link.environmentPublicKey,
            expectedTyp: RELAY_HEALTH_RESPONSE_TYP,
            expectedIssuer: `t3-env:${environmentId}`,
            expectedAudience: origin,
            maxTokenAgeSeconds: 300,
          });
          if (
            verified.payload.environmentId !== environmentId ||
            verified.payload.requestNonce !== nonce ||
            verified.payload.status !== "online"
          ) {
            throw new Error("Health proof mismatch");
          }
          recordAudit({
            category: "connect",
            event: "status",
            outcome: "ok",
            userId: principal.userId,
            username: principal.username,
            ip,
            target: link.label,
            detail: `online (${link.httpBaseUrl})`,
          });
          sendJson(res, 200, {
            environmentId,
            endpoint,
            status: "online",
            checkedAt: resp.json.checkedAt || new Date().toISOString(),
            descriptor: resp.json.descriptor,
          });
        } catch (err) {
          recordAudit({
            category: "connect",
            event: "status",
            outcome: "fail",
            userId: principal.userId,
            username: principal.username,
            ip,
            target: link.label,
            detail: `${classifyEndpointError(err)}: ${err?.message || "unreachable"}`,
          });
          sendJson(res, 200, {
            environmentId,
            endpoint,
            status: "offline",
            checkedAt: new Date().toISOString(),
            error: err?.message || "Could not reach environment over EasyTier/network",
            endpointFailure: classifyEndpointError(err),
            traceId: traceId(),
          });
        }
        return;
      }

      const connectMatch = /^\/v1\/environments\/([^/]+)\/connect$/.exec(pathname);
      if (req.method === "POST" && connectMatch) {
        const principal = requireDpopClient(req, res, "environment:connect", fullUrl);
        if (!principal) return;
        const environmentId = decodeURIComponent(connectMatch[1]);
        const link = store.getEnvironmentLinkById(environmentId);
        if (!link || link.userId !== principal.userId) {
          sendJson(res, 403, {
            _tag: "RelayEnvironmentConnectNotAuthorizedError",
            code: "environment_connect_not_authorized",
            reason: "environment_link_not_found",
            traceId: traceId(),
          });
          return;
        }
        const body = await readParsedBody(req);
        const requestedJkt = body.clientProofKeyThumbprint || body.clientKeyThumbprint;
        const clientProofKeyThumbprint = requestedJkt || principal.proofKeyThumbprint;
        if (
          !clientProofKeyThumbprint ||
          clientProofKeyThumbprint !== principal.proofKeyThumbprint
        ) {
          sendJson(res, 403, {
            _tag: "RelayEnvironmentConnectNotAuthorizedError",
            code: "environment_connect_not_authorized",
            reason: "client_proof_key_thumbprint_missing",
            traceId: traceId(),
          });
          return;
        }
        const now = Math.floor(Date.now() / 1000);
        const nonce = randomToken(18);
        const mintProof = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: RELAY_MINT_REQUEST_TYP,
          kid: mintKeys.kid,
          payload: {
            iss: origin,
            aud: `t3-env:${environmentId}`,
            sub: principal.userId,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 60,
            environmentId,
            clientProofKeyThumbprint,
            cnf: { jkt: clientProofKeyThumbprint },
            ...(body.deviceId ? { deviceId: body.deviceId } : {}),
            nonce,
            scope: ["environment:connect"],
          },
        });
        const mintUrl = `${link.httpBaseUrl.replace(/\/+$/u, "")}/api/t3-connect/mint-credential`;
        try {
          const resp = await callEnvironmentEndpoint(mintUrl, { proof: mintProof });
          if (!resp.ok || !resp.json || typeof resp.json.proof !== "string") {
            sendJson(res, 502, {
              _tag: "RelayEnvironmentEndpointUnavailableError",
              code: "environment_endpoint_unavailable",
              reason: "endpoint_request_failed",
              endpointFailure: "origin_unreachable",
              endpointStatus: resp.status,
              traceId: traceId(),
            });
            return;
          }
          const verified = verifyEd25519Jwt({
            token: resp.json.proof,
            publicKeyPem: link.environmentPublicKey,
            expectedTyp: RELAY_MINT_RESPONSE_TYP,
            expectedIssuer: `t3-env:${environmentId}`,
            expectedAudience: origin,
            maxTokenAgeSeconds: 300,
          });
          if (
            verified.payload.environmentId !== environmentId ||
            verified.payload.requestNonce !== nonce ||
            verified.payload.clientProofKeyThumbprint !== clientProofKeyThumbprint ||
            verified.payload.credential !== resp.json.credential
          ) {
            sendJson(res, 502, {
              _tag: "RelayEnvironmentEndpointUnavailableError",
              code: "environment_endpoint_unavailable",
              reason: "endpoint_response_invalid",
              endpointFailure: "invalid_response",
              traceId: traceId(),
            });
            return;
          }
          recordAudit({
            category: "connect",
            event: "mint",
            outcome: "ok",
            userId: principal.userId,
            username: principal.username,
            ip,
            target: link.label,
            detail: `${link.httpBaseUrl}${body.deviceId ? ` device=${body.deviceId}` : ""}`,
          });
          sendJson(res, 200, {
            environmentId,
            endpoint: {
              httpBaseUrl: link.httpBaseUrl,
              wsBaseUrl: link.wsBaseUrl,
              providerKind: link.providerKind,
            },
            credential: resp.json.credential,
            expiresAt: resp.json.expiresAt,
          });
        } catch (err) {
          const failure = classifyEndpointError(err);
          recordAudit({
            category: "connect",
            event: "mint",
            outcome: "fail",
            userId: principal.userId,
            username: principal.username,
            ip,
            target: link.label,
            detail: `${failure}: ${err?.message || "endpoint_request_failed"}`,
          });
          if (failure === "timeout") {
            sendJson(res, 504, {
              _tag: "RelayEnvironmentEndpointTimedOutError",
              code: "environment_endpoint_timed_out",
              traceId: traceId(),
            });
          } else {
            sendJson(res, 502, {
              _tag: "RelayEnvironmentEndpointUnavailableError",
              code: "environment_endpoint_unavailable",
              reason: "endpoint_request_failed",
              endpointFailure: failure,
              traceId: traceId(),
            });
          }
        }
        return;
      }

      // ─── Relay Mobile Device Routes (DPoP) ─────────────────────────────
      if (req.method === "POST" && pathname === "/v1/mobile/devices") {
        const principal = requireDpopClient(req, res, "mobile:registration", fullUrl);
        if (!principal) return;
        const body = await readParsedBody(req);
        store.upsertMobileDevice(principal.userId, body);
        recordAudit({
          category: "device",
          event: "register",
          outcome: "ok",
          userId: principal.userId,
          username: principal.username,
          ip,
          target: body.label || body.deviceId || null,
          detail: `${body.platform || "unknown"}${body.appVersion ? ` v${body.appVersion}` : ""}`,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/mobile/live-activities") {
        const principal = requireDpopClient(req, res, "mobile:registration", fullUrl);
        if (!principal) return;
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/mobile/agent-activity") {
        const principal = requireDpopClient(req, res, "mobile:registration", fullUrl);
        if (!principal) return;
        sendJson(res, 200, { aggregate: null });
        return;
      }

      const unregisterDeviceMatch = /^\/v1\/mobile\/devices\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && unregisterDeviceMatch) {
        const principal = requireDpopClient(req, res, "mobile:registration", fullUrl);
        if (!principal) return;
        const deviceId = decodeURIComponent(unregisterDeviceMatch[1]);
        store.deleteMobileDevice(principal.userId, deviceId);
        recordAudit({
          category: "device",
          event: "unregister",
          outcome: "ok",
          userId: principal.userId,
          username: principal.username,
          ip,
          target: deviceId,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      // ─── Relay Environment-Authenticated Server Routes ─────────────────
      const readinessMatch = /^\/v1\/environments\/([^/]+)\/mint-key-readiness$/.exec(pathname);
      if (req.method === "POST" && readinessMatch) {
        const env = requireEnvironmentBearer(req, res);
        if (!env) return;
        sendJson(res, 200, { manifests: [], retryAfterSeconds: 86400 });
        return;
      }

      const activityMatch = /^\/v1\/environments\/([^/]+)\/threads\/([^/]+)\/agent-activity$/.exec(
        pathname,
      );
      if (req.method === "POST" && activityMatch) {
        const env = requireEnvironmentBearer(req, res);
        if (!env) return;
        sendJson(res, 200, { ok: true, deliveries: [] });
        return;
      }

      const linkPrefsMatch = /^\/v1\/environments\/([^/]+)\/link-preferences$/.exec(pathname);
      if (req.method === "POST" && linkPrefsMatch) {
        const env = requireEnvironmentBearer(req, res);
        if (!env) return;
        const body = await readParsedBody(req);
        store.updateEnvironmentPreferences({
          environmentId: env.environmentId,
          holdWebhooksWhileOffline: Boolean(body.holdWebhooksWhileOffline),
        });
        sendJson(res, 200, { holdWebhooksWhileOffline: Boolean(body.holdWebhooksWhileOffline) });
        return;
      }

      const liveActPrefMatch = /^\/v1\/environments\/([^/]+)\/live-activity-preference$/.exec(
        pathname,
      );
      if (req.method === "POST" && liveActPrefMatch) {
        const env = requireEnvironmentBearer(req, res);
        if (!env) return;
        const body = await readParsedBody(req);
        store.updateEnvironmentPreferences({
          environmentId: env.environmentId,
          liveActivitiesEnabled: Boolean(body.liveActivitiesEnabled),
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      const wakeHooksMatch = /^\/v1\/environments\/([^/]+)\/hooks\/wake$/.exec(pathname);
      if (req.method === "POST" && wakeHooksMatch) {
        const env = requireEnvironmentBearer(req, res);
        if (!env) return;
        sendJson(res, 200, { pending: false });
        return;
      }

      if (req.method === "POST" && pathname.startsWith("/v1/mobile/observe/")) {
        res.writeHead(204);
        res.end();
        return;
      }

      sendJson(res, 404, { code: "not_found", message: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      console.error("[self-hosted-relay] unhandled error:", err);
      sendJson(res, 500, {
        _tag: "RelayInternalError",
        code: "internal_error",
        reason: "internal_error",
        traceId: traceId(),
      });
    }
  });

  return {
    server,
    store,
    mintKeys,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
      }),
  };
}

const isMain =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  const host = process.env.HOST || "0.0.0.0";
  const port = Number(process.env.PORT || "8787");
  const dbPath = process.env.DB_PATH || NodePath.resolve(process.cwd(), "data/relay.sqlite");
  const releasesDir = process.env.RELEASES_DIR || undefined;
  const issuer = process.env.RELAY_PUBLIC_URL || undefined;
  const instance = createSelfHostedRelayServer({
    dbPath,
    releasesDir,
    issuer,
    initUsername: process.env.INIT_USERNAME,
    initPassword: process.env.INIT_PASSWORD,
    initDisplayName: process.env.INIT_DISPLAY_NAME,
  });
  instance.server.listen(port, host, () => {
    console.log(`[self-hosted-relay] listening on http://${host}:${port}`);
    console.log(`[self-hosted-relay] db: ${dbPath}`);
    if (releasesDir) console.log(`[self-hosted-relay] releases: ${releasesDir}`);
    console.log(`[self-hosted-relay] mint kid: ${instance.mintKeys.kid}`);
    if (issuer) console.log(`[self-hosted-relay] public issuer: ${issuer}`);
  });
}
