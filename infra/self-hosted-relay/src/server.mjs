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
import { createAuthLockoutGuard, resolveAuthLockoutConfig } from "./auth-lockout.mjs";
import { RelayStore } from "./store.mjs";
import { TunnelRegistry, rejectUpgrade, sanitizeHostMetrics } from "./tunnel.mjs";

const USER_ACCESS_TOKEN_TYP = "t3-self-auth+jwt";
const RELEASE_DOWNLOAD_TOKEN_TYP = "t3-release-download+jwt";
const RELEASE_DOWNLOAD_TOKEN_AUD = "t3-code-releases";
const DPOP_ACCESS_TOKEN_TYP = "t3-relay-dpop+jwt";
const RELAY_LINK_PROOF_TYP = "t3-env-link+jwt";
const RELAY_HEALTH_REQUEST_TYP = "t3-cloud-health+jwt";
const RELAY_HEALTH_RESPONSE_TYP = "t3-env-health+jwt";
const RELAY_MINT_REQUEST_TYP = "t3-cloud-mint+jwt";
const RELAY_MINT_RESPONSE_TYP = "t3-env-mint+jwt";

const ACCESS_TOKEN_TTL_SECONDS = 3600;
const RELEASE_DOWNLOAD_TOKEN_DEFAULT_TTL_SECONDS = 900;
const RELEASE_DOWNLOAD_TOKEN_MAX_TTL_SECONDS = 24 * 3600;
const AUTH_COOKIE_NAME = "t3_relay_auth";
const DPOP_ACCESS_TOKEN_TTL_SECONDS = 3600;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600;
const ENDPOINT_TIMEOUT_MS = 10_000;
const AGENT_ACTIVITY_ACTIVE_TTL_MS = 2 * 60 * 60 * 1000;
const AGENT_ACTIVITY_TERMINAL_TTL_MS = 10 * 60 * 1000;
const AGENT_ACTIVITY_MAX_ENTRIES = 200;
const AGENT_ACTIVITY_PHASE_PRIORITY = {
  waiting_for_approval: 0,
  waiting_for_input: 1,
  running: 2,
  starting: 3,
  stale: 4,
  failed: 5,
  completed: 6,
};
const AGENT_ACTIVITY_STATUS_LABEL = {
  starting: "Connecting",
  running: "Working",
  waiting_for_approval: "Approval",
  waiting_for_input: "Input",
  stale: "Waiting",
  completed: "Done",
  failed: "Failed",
};

const DEFAULT_PUBLIC_DIR = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../public/admin",
);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, DPoP, Content-Type, X-T3-Trace-Id, b3, traceparent, tracestate",
  "Access-Control-Expose-Headers": "traceparent, www-authenticate, retry-after",
  "Access-Control-Max-Age": "86400",
};

function traceId() {
  return NodeCrypto.randomUUID();
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...CORS_HEADERS,
    "Cache-Control": "no-store",
    ...extraHeaders,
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
  if (lower.endsWith(".js") || lower.endsWith(".mjs"))
    return "application/javascript; charset=utf-8";
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".woff2")) return "font/woff2";
  if (lower.endsWith(".woff")) return "font/woff";
  if (lower.endsWith(".ttf")) return "font/ttf";
  if (lower.endsWith(".json") || lower.endsWith(".map")) return "application/json; charset=utf-8";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "text/yaml; charset=utf-8";
  if (lower.endsWith(".apk")) return "application/vnd.android.package-archive";
  if (lower.endsWith(".dmg")) return "application/x-apple-diskimage";
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".exe")) return "application/vnd.microsoft.portable-executable";
  if (lower.endsWith(".gz") || lower.endsWith(".tgz")) return "application/gzip";
  return "application/octet-stream";
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/u.test(str)) {
    return `"${str.replace(/"/gu, '""')}"`;
  }
  return str;
}

function formatAuditLogsCsv(logs) {
  const header = ["id", "createdAt", "category", "event", "outcome", "ip", "target", "detail"].join(
    ",",
  );
  const rows = logs.map((row) =>
    [row.id, row.createdAt, row.category, row.event, row.outcome, row.ip, row.target, row.detail]
      .map(escapeCsvCell)
      .join(","),
  );
  return `\uFEFF${[header, ...rows].join("\r\n")}\r\n`;
}

function isFeedFileName(fileName) {
  const lower = fileName.toLowerCase();
  return (
    lower === "index.html" ||
    lower.endsWith(".yml") ||
    lower.endsWith(".yaml") ||
    lower.endsWith(".json")
  );
}

function classifyReleasePlatform(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".apk")) return "android";
  if (lower.endsWith(".dmg") || lower.endsWith("-arm64.zip")) return "macos";
  if (lower.endsWith(".exe")) return "windows";
  return "other";
}

function addProtectedReason(map, fileName, reason) {
  if (!fileName) return;
  const list = map.get(fileName) || [];
  if (!list.includes(reason)) {
    list.push(reason);
    map.set(fileName, list);
  }
}

function inspectReleasesDir(releasesDir, store) {
  if (!releasesDir || !NodeFS.existsSync(releasesDir)) {
    return {
      enabled: false,
      totalSizeBytes: 0,
      releases: [],
      feeds: [],
      protectedMap: new Map(),
      symlinkNames: new Set(),
      regularFiles: new Map(),
    };
  }

  let rootReal;
  try {
    rootReal = NodeFS.realpathSync(releasesDir);
  } catch {
    return {
      enabled: false,
      totalSizeBytes: 0,
      releases: [],
      feeds: [],
      protectedMap: new Map(),
      symlinkNames: new Set(),
      regularFiles: new Map(),
    };
  }

  const entries = NodeFS.readdirSync(rootReal, { withFileTypes: true });
  const regularFiles = new Map();
  const symlinkNames = new Set();
  const protectedMap = new Map();
  let totalSizeBytes = 0;

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = NodePath.join(rootReal, entry.name);
    if (entry.isSymbolicLink()) {
      symlinkNames.add(entry.name);
      try {
        const targetReal = NodeFS.realpathSync(fullPath);
        if (targetReal.startsWith(`${rootReal}${NodePath.sep}`)) {
          const targetBase = NodePath.basename(targetReal);
          addProtectedReason(protectedMap, targetBase, `symlink:${entry.name}`);
        }
      } catch {
        // Broken symlink; ignore target resolution
      }
      continue;
    }
    if (!entry.isFile()) continue;
    const stat = NodeFS.statSync(fullPath);
    totalSizeBytes += stat.size;
    regularFiles.set(entry.name, {
      fileName: entry.name,
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
      mtimeMs: stat.mtimeMs,
    });
  }

  for (const linkName of [
    "t3code-nitro-nightly-latest-arm64-release.apk",
    "t3code-nightly-latest-arm64-release.apk",
  ]) {
    const linkPath = NodePath.join(rootReal, linkName);
    try {
      const lst = NodeFS.lstatSync(linkPath);
      if (lst.isSymbolicLink()) {
        symlinkNames.add(linkName);
        const targetReal = NodeFS.realpathSync(linkPath);
        if (targetReal.startsWith(`${rootReal}${NodePath.sep}`)) {
          addProtectedReason(protectedMap, NodePath.basename(targetReal), `symlink:${linkName}`);
        }
      }
    } catch {
      // Not present
    }
  }

  for (const ymlName of ["nightly-mac.yml", "nightly.yml"]) {
    if (!regularFiles.has(ymlName)) continue;
    try {
      const raw = NodeFS.readFileSync(NodePath.join(rootReal, ymlName), "utf8");
      const regex = /^\s*(?:-\s*)?(?:path|url):\s*['"]?([^\s'"#]+)['"]?/gmu;
      let m;
      while ((m = regex.exec(raw)) !== null) {
        const rawBase = NodePath.basename(m[1]);
        addProtectedReason(protectedMap, rawBase, `feed:${ymlName}`);
        try {
          const decodedBase = decodeURIComponent(rawBase);
          if (decodedBase !== rawBase) {
            addProtectedReason(protectedMap, decodedBase, `feed:${ymlName}`);
          }
        } catch {
          // ignore invalid URI encoding
        }
      }
    } catch {
      // ignore unreadable feed
    }
  }

  if (regularFiles.has("android-nightly.json")) {
    try {
      const parsed = JSON.parse(
        NodeFS.readFileSync(NodePath.join(rootReal, "android-nightly.json"), "utf8"),
      );
      if (parsed && typeof parsed.fileName === "string" && parsed.fileName.trim()) {
        addProtectedReason(
          protectedMap,
          NodePath.basename(parsed.fileName.trim()),
          "feed:android-nightly.json",
        );
      }
    } catch {
      // ignore malformed json
    }
  }

  const feeds = [];
  const companionSet = new Set();

  for (const [fileName, meta] of regularFiles.entries()) {
    if (isFeedFileName(fileName)) {
      feeds.push({
        fileName,
        sizeBytes: meta.sizeBytes,
        updatedAt: meta.updatedAt,
        downloadUrl: `/releases/${encodeURIComponent(fileName)}`,
      });
      continue;
    }
    const lower = fileName.toLowerCase();
    if (lower.endsWith(".blockmap")) {
      companionSet.add(fileName);
      continue;
    }
    if (lower.endsWith(".zip")) {
      const matchingDmg = `${fileName.slice(0, -4)}.dmg`;
      if (regularFiles.has(matchingDmg)) {
        companionSet.add(fileName);
      }
    }
  }

  const downloadStats = store.getReleaseDownloadStats();
  const releases = [];

  for (const [fileName, meta] of regularFiles.entries()) {
    if (isFeedFileName(fileName) || companionSet.has(fileName)) continue;

    const companions = [];
    const blockmapName = `${fileName}.blockmap`;
    if (regularFiles.has(blockmapName)) {
      companions.push(blockmapName);
    }
    if (fileName.toLowerCase().endsWith(".dmg")) {
      const zipName = `${fileName.slice(0, -4)}.zip`;
      if (regularFiles.has(zipName)) {
        companions.push(zipName);
        const zipBlockmap = `${zipName}.blockmap`;
        if (regularFiles.has(zipBlockmap)) {
          companions.push(zipBlockmap);
        }
      }
    }

    let groupSizeBytes = meta.sizeBytes;
    const reasons = new Set(protectedMap.get(fileName) || []);
    let downloads = downloadStats[fileName]?.downloads || 0;
    let lastDownloadedAt = downloadStats[fileName]?.lastDownloadedAt || null;

    for (const comp of companions) {
      const compMeta = regularFiles.get(comp);
      if (compMeta) groupSizeBytes += compMeta.sizeBytes;
      for (const r of protectedMap.get(comp) || []) {
        reasons.add(r);
      }
      if (comp.toLowerCase().endsWith(".zip") && downloadStats[comp]) {
        downloads += downloadStats[comp].downloads;
        if (
          !lastDownloadedAt ||
          (downloadStats[comp].lastDownloadedAt &&
            downloadStats[comp].lastDownloadedAt > lastDownloadedAt)
        ) {
          lastDownloadedAt = downloadStats[comp].lastDownloadedAt;
        }
      }
    }

    const protectedBy = Array.from(reasons);
    const isLatest = protectedBy.length > 0;
    if (isLatest) {
      for (const r of protectedBy) {
        addProtectedReason(protectedMap, fileName, r);
        for (const comp of companions) {
          addProtectedReason(protectedMap, comp, r);
        }
      }
    }

    releases.push({
      fileName,
      platform: classifyReleasePlatform(fileName),
      sizeBytes: meta.sizeBytes,
      totalSizeBytes: groupSizeBytes,
      updatedAt: meta.updatedAt,
      downloadUrl: `/releases/${encodeURIComponent(fileName)}`,
      companions,
      isLatest,
      protected: isLatest,
      protectedBy,
      downloads,
      lastDownloadedAt,
    });
  }

  releases.sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    return b.fileName.localeCompare(a.fileName);
  });
  feeds.sort((a, b) => a.fileName.localeCompare(b.fileName));

  return {
    enabled: true,
    totalSizeBytes,
    releases,
    feeds,
    protectedMap,
    symlinkNames,
    regularFiles,
  };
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

function parseCookie(req, name) {
  const raw = String(req.headers.cookie || "");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key !== name) continue;
    const val = part.slice(idx + 1).trim();
    if (!val) return null;
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  }
  return null;
}

function buildAuthCookieHeader(token, origin, maxAgeSeconds) {
  const attrs = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (String(origin || "").startsWith("https://")) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

function clearAuthCookieHeader(origin) {
  return buildAuthCookieHeader("", origin, 0);
}

function parseBooleanEnv(raw, defaultValue) {
  if (raw === undefined || raw === null || raw === "") return defaultValue;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
    return false;
  }
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  return defaultValue;
}

function parseDpopAuth(req) {
  const header = String(req.headers.authorization || "").trim();
  const match = /^DPoP\s+(.+)$/iu.exec(header);
  return match ? match[1].trim() : null;
}

function classifyEndpointError(err) {
  if (err?.code === "TUNNEL_DOWN") return "tunnel_down";
  if (err?.name === "AbortError") return "timeout";
  const message = String(err?.cause?.code || err?.code || err?.message || "");
  if (message.includes("AbortError") || message.includes("Timeout")) return "timeout";
  if (message.includes("ECONNREFUSED")) return "refused";
  if (message.includes("ENOTFOUND")) return "dns";
  return "unknown";
}

export function createSelfHostedRelayServer(options = {}) {
  const dbPath = options.dbPath ?? NodePath.resolve(process.cwd(), "data/relay.sqlite");
  const releasesDir = options.releasesDir ? NodePath.resolve(options.releasesDir) : null;
  const releasesRequireAuth =
    options.releasesRequireAuth ?? parseBooleanEnv(process.env.RELEASES_REQUIRE_AUTH, true);
  const publicDir =
    options.publicDir !== undefined
      ? options.publicDir
        ? NodePath.resolve(options.publicDir)
        : null
      : process.env.PUBLIC_DIR
        ? NodePath.resolve(process.env.PUBLIC_DIR)
        : DEFAULT_PUBLIC_DIR;
  const configuredIssuer = options.issuer ? options.issuer.replace(/\/+$/u, "") : null;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const store = new RelayStore(dbPath, { now: options.now });
  const lockoutConfig = resolveAuthLockoutConfig(options);
  const tunnels = new TunnelRegistry();
  const hostMetricsByEnv = new Map();
  const agentActivities = new Map();
  let activityLinkRevision = 0;
  const nowMs = typeof options.now === "function" ? options.now : () => Date.now();
  const mintKeys = store.getOrCreateMintKeyPair();

  function pruneAgentActivities(now = nowMs()) {
    for (const [key, entry] of agentActivities.entries()) {
      if (entry.expiresAtMs <= now) {
        agentActivities.delete(key);
      }
    }
    if (agentActivities.size > AGENT_ACTIVITY_MAX_ENTRIES) {
      const oldest = [...agentActivities.entries()].sort(
        (left, right) => left[1].receivedAtMs - right[1].receivedAtMs,
      );
      for (const [key] of oldest.slice(0, agentActivities.size - AGENT_ACTIVITY_MAX_ENTRIES)) {
        agentActivities.delete(key);
      }
    }
  }

  function invalidateAgentActivities(environmentId, currentPublicKey = null) {
    activityLinkRevision++;
    for (const [key, entry] of agentActivities) {
      if (
        entry.environmentId === environmentId &&
        entry.environmentPublicKey !== currentPublicKey
      ) {
        agentActivities.delete(key);
      }
    }
  }

  function recordAgentActivity({ environmentId, environmentPublicKey }, threadId, state) {
    const key = JSON.stringify([environmentId, threadId]);
    const now = nowMs();
    pruneAgentActivities(now);
    if (!state || typeof state !== "object") {
      agentActivities.delete(key);
      return;
    }
    const phase =
      typeof state.phase === "string" && Object.hasOwn(AGENT_ACTIVITY_PHASE_PRIORITY, state.phase)
        ? state.phase
        : null;
    if (!phase) {
      agentActivities.delete(key);
      return;
    }
    const isTerminal = phase === "completed" || phase === "failed";
    const ttl = isTerminal ? AGENT_ACTIVITY_TERMINAL_TTL_MS : AGENT_ACTIVITY_ACTIVE_TTL_MS;
    const strOr = (val, fallback) => {
      const trimmed = typeof val === "string" ? val.trim() : "";
      return trimmed || fallback;
    };
    agentActivities.set(key, {
      environmentId,
      environmentPublicKey,
      threadId,
      projectTitle: strOr(state.projectTitle, "Project"),
      threadTitle: strOr(state.threadTitle, "Thread"),
      modelTitle: strOr(state.modelTitle, "Agent"),
      phase,
      status: AGENT_ACTIVITY_STATUS_LABEL[phase],
      headline: strOr(state.headline, AGENT_ACTIVITY_STATUS_LABEL[phase]),
      updatedAt: strOr(state.updatedAt, new Date(now).toISOString()),
      deepLink: strOr(
        state.deepLink,
        `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
      ),
      receivedAtMs: now,
      expiresAtMs: now + ttl,
    });
  }

  function buildAgentActivityAggregate() {
    const now = nowMs();
    pruneAgentActivities(now);
    if (agentActivities.size === 0) return null;
    const sorted = [...agentActivities.values()].sort((left, right) => {
      const prio =
        AGENT_ACTIVITY_PHASE_PRIORITY[left.phase] - AGENT_ACTIVITY_PHASE_PRIORITY[right.phase];
      if (prio !== 0) return prio;
      return right.updatedAt.localeCompare(left.updatedAt);
    });
    const activeCount = sorted.filter(
      (entry) => entry.phase !== "completed" && entry.phase !== "failed",
    ).length;
    const attentionCount = sorted.filter(
      (entry) => entry.phase === "waiting_for_approval" || entry.phase === "waiting_for_input",
    ).length;
    const top = sorted[0];
    const subtitle =
      attentionCount > 0
        ? `${attentionCount} awaiting attention`
        : activeCount > 0
          ? `${activeCount} active`
          : top.headline;
    return {
      title: "T3 Code",
      subtitle,
      activeCount,
      attentionCount,
      updatedAt: top.updatedAt,
      activities: sorted.slice(0, 5).map((entry) => ({
        environmentId: entry.environmentId,
        threadId: entry.threadId,
        projectTitle: entry.projectTitle,
        threadTitle: entry.threadTitle,
        modelTitle: entry.modelTitle,
        phase: entry.phase,
        status: entry.status,
        updatedAt: entry.updatedAt,
        deepLink: entry.deepLink,
      })),
    };
  }
  const workspaceId = store.getOrCreateWorkspaceId();
  const configuredRelayToken = options.relayToken ?? options.initPassword ?? undefined;
  const tokenInit = store.ensureRelayToken(configuredRelayToken);
  if (tokenInit.generatedToken) {
    console.log(`[self-hosted-relay] generated initial RELAY_TOKEN: ${tokenInit.generatedToken}`);
  }

  function recordAudit(entry) {
    const saved = store.appendAuditLog(entry);
    const parts = [
      `[${saved.createdAt}]`,
      `[${saved.category}.${saved.event}]`,
      `status=${saved.outcome}`,
      saved.ip ? `ip=${saved.ip}` : null,
      saved.target ? `target=${JSON.stringify(saved.target)}` : null,
      saved.detail ? `detail=${JSON.stringify(saved.detail)}` : null,
    ].filter(Boolean);
    console.log(`[self-hosted-relay] ${parts.join(" ")}`);
    return saved;
  }

  const authLockout = createAuthLockoutGuard({
    store,
    maxFailures: lockoutConfig.maxFailures,
    lockoutSeconds: lockoutConfig.lockoutSeconds,
    recordAudit,
    sendJson,
  });

  function relayUserPayload(origin) {
    let displayName = origin;
    try {
      displayName = new URL(origin).host;
    } catch {
      // keep raw origin
    }
    return {
      id: workspaceId,
      username: "self-hosted",
      displayName,
    };
  }

  function issueAccessToken(issuer) {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + ACCESS_TOKEN_TTL_SECONDS;
    const user = relayUserPayload(issuer);
    const token = signEd25519Jwt({
      privateKeyPem: mintKeys.privateKeyPem,
      typ: USER_ACCESS_TOKEN_TYP,
      kid: mintKeys.kid,
      payload: {
        iss: issuer,
        aud: "t3-code-relay",
        sub: workspaceId,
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

  function verifyBearerToken(token) {
    const { payload } = verifyEd25519Jwt({
      token,
      publicKeyPem: mintKeys.publicKeyPem,
      expectedTyp: USER_ACCESS_TOKEN_TYP,
      expectedAudience: "t3-code-relay",
    });
    if (typeof payload.sub !== "string" || !payload.sub) {
      throw new Error("Missing sub");
    }
    return {
      workspaceId,
      sub: payload.sub,
      token,
      exp: typeof payload.exp === "number" ? payload.exp : null,
    };
  }

  function issueReleaseDownloadToken(issuer, opts = {}) {
    const now = Math.floor(Date.now() / 1000);
    const requestedTtl = Number(opts.ttlSeconds);
    const ttlSeconds = Number.isFinite(requestedTtl)
      ? Math.max(60, Math.min(RELEASE_DOWNLOAD_TOKEN_MAX_TTL_SECONDS, Math.floor(requestedTtl)))
      : RELEASE_DOWNLOAD_TOKEN_DEFAULT_TTL_SECONDS;
    const rawFile = typeof opts.fileName === "string" ? opts.fileName.trim() : "";
    const file = rawFile ? NodePath.basename(rawFile) : "*";
    const exp = now + ttlSeconds;
    const token = signEd25519Jwt({
      privateKeyPem: mintKeys.privateKeyPem,
      typ: RELEASE_DOWNLOAD_TOKEN_TYP,
      kid: mintKeys.kid,
      payload: {
        iss: issuer,
        aud: RELEASE_DOWNLOAD_TOKEN_AUD,
        sub: workspaceId,
        file,
        jti: NodeCrypto.randomUUID(),
        iat: now,
        exp,
      },
    });
    return {
      token,
      file,
      expiresAt: new Date(exp * 1000).toISOString(),
      expiresIn: ttlSeconds,
    };
  }

  function verifyReleaseDownloadToken(token) {
    const { payload } = verifyEd25519Jwt({
      token,
      publicKeyPem: mintKeys.publicKeyPem,
      expectedTyp: RELEASE_DOWNLOAD_TOKEN_TYP,
      expectedAudience: RELEASE_DOWNLOAD_TOKEN_AUD,
    });
    if (typeof payload.sub !== "string" || !payload.sub) {
      throw new Error("Missing sub");
    }
    const file =
      typeof payload.file === "string" && payload.file.trim() ? payload.file.trim() : "*";
    return {
      workspaceId,
      sub: payload.sub,
      file,
    };
  }

  function verifyReleaseCredential(token, allowDownloadToken) {
    if (!token) return null;
    try {
      const user = verifyBearerToken(token);
      return { sub: user.sub, file: "*" };
    } catch {
      // fall through
    }
    if (allowDownloadToken) {
      try {
        const dl = verifyReleaseDownloadToken(token);
        return { sub: dl.sub, file: dl.file };
      } catch {
        // invalid
      }
    }
    return null;
  }

  function authenticateReleaseRequest(req, parsedUrl) {
    const bearer = parseBearer(req);
    if (bearer) {
      const verified = verifyReleaseCredential(bearer, true);
      if (verified) return { method: "bearer", ...verified };
    }
    const cookie = parseCookie(req, AUTH_COOKIE_NAME);
    if (cookie) {
      const verified = verifyReleaseCredential(cookie, false);
      if (verified) return { method: "cookie", ...verified };
    }
    const queryToken = parsedUrl.searchParams.get("token");
    if (queryToken) {
      const verified = verifyReleaseCredential(queryToken.trim(), true);
      if (verified) return { method: "query", ...verified };
    }
    return null;
  }

  function requireBearer(req, res) {
    const token = parseBearer(req);
    if (!token) {
      sendAuthError(res, "missing_bearer");
      return null;
    }
    try {
      return verifyBearerToken(token);
    } catch {
      sendAuthError(res, "invalid_bearer");
      return null;
    }
  }

  function requireAdminApiPrincipal(req, res) {
    const token = parseBearer(req);
    if (!token) {
      sendJson(res, 401, { code: "unauthorized", message: "Authentication required." });
      return null;
    }
    try {
      return verifyBearerToken(token);
    } catch {
      sendJson(res, 401, { code: "unauthorized", message: "Invalid or expired session token." });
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
    if (typeof tokenPayload.sub !== "string" || !tokenPayload.sub) {
      sendAuthError(res, "not_authorized");
      return null;
    }
    return {
      workspaceId,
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

  async function handleTokenChange(req, res, ip, isAdminApi) {
    const principal = isAdminApi ? requireAdminApiPrincipal(req, res) : requireBearer(req, res);
    if (!principal) return;
    if (authLockout.rejectIfLocked(res, { ip })) return;
    const body = await readParsedBody(req);
    const currentToken = String(body.currentToken ?? body.currentPassword ?? "");
    const newToken = String(body.newToken ?? body.newPassword ?? "");
    if (!store.verifyRelayToken(currentToken)) {
      authLockout.handleFailure(res, {
        ip,
        event: "token_change",
        detail: "invalid_current_token",
        message: "Current access token is incorrect.",
      });
      return;
    }
    authLockout.clear(ip);
    try {
      store.updateRelayToken(newToken);
    } catch (err) {
      recordAudit({
        category: "auth",
        event: "token_change",
        outcome: "fail",
        ip,
        detail: err.message,
      });
      sendJson(res, 400, { code: "invalid_token", message: err.message });
      return;
    }
    recordAudit({
      category: "auth",
      event: "token_change",
      outcome: "ok",
      ip,
    });
    sendJson(res, 200, { ok: true });
  }

  async function callLinkedEnvironment(link, apiPath, body, fallbackOrigin) {
    if (link.providerKind === "t3_relay") {
      const hostTunnel = tunnels.getHost(link.environmentId);
      if (!hostTunnel) {
        const err = new Error("Environment tunnel is not connected");
        err.code = "TUNNEL_DOWN";
        throw err;
      }
      const hostOrigin = link.relayIssuer || fallbackOrigin;
      const parsedOrigin = new URL(hostOrigin);
      const prefix = `/v1/t/${encodeURIComponent(link.environmentId)}`;
      return await hostTunnel.callJson({
        path: apiPath,
        body,
        host: parsedOrigin.host,
        proto: parsedOrigin.protocol.replace(/:$/u, ""),
        prefix,
        timeoutMs: ENDPOINT_TIMEOUT_MS,
      });
    }
    const url = `${link.httpBaseUrl.replace(/\/+$/u, "")}${apiPath}`;
    return await callEnvironmentEndpoint(url, body);
  }

  const server = NodeHttp.createServer(async (req, res) => {
    const origin = requestOrigin(req, configuredIssuer);
    const ip = clientIp(req);
    const rawPath = String(req.url || "/").split("?")[0];
    if (
      rawPath.startsWith("/admin/") &&
      !rawPath.startsWith("/admin/api/") &&
      (rawPath.includes("..") || rawPath.toLowerCase().includes("%2e%2e") || rawPath.includes("\\"))
    ) {
      sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
      return;
    }
    const parsedUrl = new URL(req.url || "/", origin);
    const pathname = parsedUrl.pathname;
    const fullUrl = `${origin}${pathname}`;

    // ─── Built-in Reverse Tunnel HTTP Proxy (/v1/t/<envId>/*) ──────────
    const tunnelProxyMatch = /^\/v1\/t\/([^/]+)(\/.*)?$/.exec(pathname);
    if (tunnelProxyMatch) {
      let environmentId;
      try {
        environmentId = decodeURIComponent(tunnelProxyMatch[1]);
      } catch {
        sendJson(res, 400, { code: "bad_request", message: "Invalid environment id." });
        return;
      }
      const hostTunnel = tunnels.getHost(environmentId);
      if (!hostTunnel) {
        if (req.method === "OPTIONS") {
          res.writeHead(204, CORS_HEADERS);
          res.end();
          return;
        }
        sendJson(res, 502, {
          _tag: "RelayEnvironmentEndpointUnavailableError",
          code: "environment_endpoint_unavailable",
          reason: "endpoint_request_failed",
          endpointFailure: "tunnel_down",
          message: "Environment tunnel is offline.",
          traceId: traceId(),
        });
        return;
      }
      const targetPath = `${tunnelProxyMatch[2] || "/"}${parsedUrl.search || ""}`;
      const prefix = `/v1/t/${tunnelProxyMatch[1]}`;
      const proto = parsedUrl.protocol.replace(/:$/u, "");
      hostTunnel.proxyHttp(req, res, {
        targetPath,
        host: parsedUrl.host,
        proto,
        prefix,
        corsHeaders: CORS_HEADERS,
      });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    try {
      // Root status page
      if (req.method === "GET" && pathname === "/") {
        const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>T3 Code Self-Hosted Relay</title></head><body style="font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;line-height:1.6"><h1>T3 Code Self-Hosted Relay</h1><p>Status: <strong>OK</strong></p><p>Issuer: <code>${origin}</code></p><p>Key ID: <code>${mintKeys.kid}</code></p><p>Use this URL and your server access token in T3 Code Mobile, Web/Desktop, and CLI.</p></body></html>`;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "relay" });
        return;
      }

      // ─── Admin Console Static SPA (/admin and /admin/* excluding /admin/api/*) ───
      if ((req.method === "GET" || req.method === "HEAD") && pathname === "/admin") {
        res.writeHead(302, { Location: "/admin/" });
        res.end();
        return;
      }

      if (
        (req.method === "GET" || req.method === "HEAD") &&
        pathname.startsWith("/admin/") &&
        pathname !== "/admin/api" &&
        !pathname.startsWith("/admin/api/")
      ) {
        let relPath;
        try {
          relPath = decodeURIComponent(pathname.slice("/admin/".length));
        } catch {
          sendJson(res, 400, { code: "bad_request", message: "Invalid path encoding." });
          return;
        }
        if (relPath.includes("\0") || relPath.includes("..") || relPath.includes("\\")) {
          sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
          return;
        }
        relPath = relPath.replace(/^\/+/u, "");

        const sendAdminUiMissing = () => {
          const acceptsHtml = String(req.headers.accept || "").includes("text/html");
          if (acceptsHtml) {
            const html = `<!doctype html><html><head><meta charset="utf-8"><title>Admin UI Not Built</title></head><body style="font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 20px"><h1>Admin Console Not Found</h1><p>Static assets were not found in <code>public/admin</code>. Build the admin web bundle to enable <code>/admin/</code>.</p></body></html>`;
            res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
            res.end(req.method === "HEAD" ? undefined : html);
            return;
          }
          sendJson(res, 404, {
            code: "admin_ui_not_found",
            message: "Admin UI bundle not found in public/admin.",
          });
        };

        if (!publicDir || !NodeFS.existsSync(publicDir)) {
          sendAdminUiMissing();
          return;
        }

        let rootReal;
        try {
          rootReal = NodeFS.realpathSync(publicDir);
        } catch {
          sendAdminUiMissing();
          return;
        }

        let targetFile = null;
        let isSpaFallback = false;

        if (!relPath) {
          const indexCandidate = NodePath.join(rootReal, "index.html");
          if (NodeFS.existsSync(indexCandidate)) {
            targetFile = indexCandidate;
            isSpaFallback = true;
          }
        } else {
          const candidate = NodePath.resolve(rootReal, relPath);
          if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${NodePath.sep}`)) {
            sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
            return;
          }
          let stat = null;
          let resolvedCandidate = null;
          try {
            resolvedCandidate = NodeFS.realpathSync(candidate);
            if (
              resolvedCandidate !== rootReal &&
              !resolvedCandidate.startsWith(`${rootReal}${NodePath.sep}`)
            ) {
              sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
              return;
            }
            stat = NodeFS.statSync(resolvedCandidate);
          } catch {
            stat = null;
          }

          if (stat && stat.isFile()) {
            targetFile = resolvedCandidate;
          } else if (!pathname.startsWith("/admin/assets/") && NodePath.extname(relPath) === "") {
            const indexCandidate = NodePath.join(rootReal, "index.html");
            if (NodeFS.existsSync(indexCandidate)) {
              targetFile = indexCandidate;
              isSpaFallback = true;
            }
          } else {
            sendJson(res, 404, { code: "not_found", message: `Not found: ${pathname}` });
            return;
          }
        }

        if (!targetFile) {
          sendAdminUiMissing();
          return;
        }

        const fileReal = NodeFS.realpathSync(targetFile);
        if (fileReal !== rootReal && !fileReal.startsWith(`${rootReal}${NodePath.sep}`)) {
          sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
          return;
        }
        const stat = NodeFS.statSync(fileReal);
        if (!stat.isFile()) {
          sendAdminUiMissing();
          return;
        }
        const cacheControl =
          !isSpaFallback && pathname.startsWith("/admin/assets/")
            ? "public, max-age=31536000, immutable"
            : fileReal.toLowerCase().endsWith(".html")
              ? "no-cache"
              : "public, max-age=300";

        res.writeHead(200, {
          "Content-Type": contentTypeForFile(fileReal),
          "Content-Length": String(stat.size),
          "Cache-Control": cacheControl,
        });
        if (req.method === "HEAD" || stat.size === 0) {
          res.end();
          return;
        }
        await new Promise((resolve, reject) => {
          const stream = NodeFS.createReadStream(fileReal);
          stream.on("error", reject);
          res.on("close", resolve);
          stream.on("end", resolve);
          stream.pipe(res);
        });
        return;
      }

      // ─── Admin Console API (/admin/api/*) ──────────────────────────────
      if (req.method === "GET" && pathname === "/admin/api/overview") {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const stats = store.getOverviewStats();
        const releaseInfo = inspectReleasesDir(releasesDir, store);
        sendJson(res, 200, {
          issuer: origin,
          workspaceId,
          counts: {
            ...stats,
            releasesCount: releaseInfo.releases.length,
          },
        });
        return;
      }

      if (req.method === "POST" && pathname === "/admin/api/token") {
        await handleTokenChange(req, res, ip, true);
        return;
      }

      if (req.method === "GET" && pathname === "/admin/api/environments") {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        sendJson(res, 200, {
          environments: store.listEnvironmentsDetailed().map((env) => {
            const hostTunnel = tunnels.getHost(env.environmentId);
            const metrics = hostTunnel
              ? (hostTunnel.metrics ?? hostMetricsByEnv.get(env.environmentId) ?? null)
              : env.providerKind === "t3_relay"
                ? null
                : (hostMetricsByEnv.get(env.environmentId) ?? null);
            return {
              ...env,
              tunnelConnected: hostTunnel !== null,
              latencyMs: hostTunnel?.latencyMs ?? null,
              lastSeenAt: hostTunnel
                ? (hostTunnel.lastPongAt ?? hostTunnel.connectedAt)
                : env.lastSeenAt,
              onlineSince: hostTunnel ? (env.onlineSince ?? hostTunnel.connectedAt) : null,
              offlineSince: hostTunnel ? null : env.offlineSince,
              metrics,
            };
          }),
        });
        return;
      }

      const adminProbeMatch = /^\/admin\/api\/environments\/([^/]+)\/probe$/.exec(pathname);
      if (req.method === "POST" && adminProbeMatch) {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const environmentId = decodeURIComponent(adminProbeMatch[1]);
        const link = store.getEnvironmentLinkById(environmentId);
        if (!link) {
          sendJson(res, 404, { code: "not_found", message: "Environment not found." });
          return;
        }
        const now = Math.floor(Date.now() / 1000);
        const nonce = randomToken(18);
        const hostIssuer = link.relayIssuer || origin;
        const proofSub = link.userId || workspaceId;
        const healthProof = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: RELAY_HEALTH_REQUEST_TYP,
          kid: mintKeys.kid,
          payload: {
            iss: hostIssuer,
            aud: `t3-env:${environmentId}`,
            sub: proofSub,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 60,
            environmentId,
            nonce,
            scope: ["environment:status"],
            refreshMetrics: true,
          },
        });
        const startedAt = Date.now();
        try {
          const resp = await callLinkedEnvironment(
            link,
            "/api/t3-connect/health",
            { proof: healthProof },
            origin,
          );
          const latencyMs = Date.now() - startedAt;
          if (!resp.ok || !resp.json || typeof resp.json.proof !== "string") {
            const checkedAt = new Date().toISOString();
            hostMetricsByEnv.delete(environmentId);
            store.markEnvironmentOffline(environmentId, checkedAt, { updateLastSeen: false });
            recordAudit({
              category: "connect",
              event: "status",
              outcome: "fail",
              ip,
              target: link.label,
              detail: `origin_unreachable HTTP ${resp.status} (${latencyMs}ms)`,
            });
            sendJson(res, 200, {
              environmentId,
              status: "offline",
              latencyMs,
              checkedAt,
              metrics: null,
              error: `Environment health returned HTTP ${resp.status}`,
              endpointFailure: "origin_unreachable",
            });
            return;
          }
          const verified = verifyEd25519Jwt({
            token: resp.json.proof,
            publicKeyPem: link.environmentPublicKey,
            expectedTyp: RELAY_HEALTH_RESPONSE_TYP,
            expectedIssuer: `t3-env:${environmentId}`,
            expectedAudience: hostIssuer,
            maxTokenAgeSeconds: 300,
          });
          if (
            verified.payload.environmentId !== environmentId ||
            verified.payload.requestNonce !== nonce ||
            verified.payload.status !== "online"
          ) {
            throw new Error("Health proof mismatch");
          }
          const checkedAt = resp.json.checkedAt || new Date().toISOString();
          const hostTunnel =
            link.providerKind === "t3_relay" ? tunnels.getHost(environmentId) : null;
          const probedMetrics = sanitizeHostMetrics(resp.json.metrics);
          if (probedMetrics !== null) {
            hostMetricsByEnv.set(environmentId, probedMetrics);
            if (hostTunnel) hostTunnel.metrics = probedMetrics;
          }
          const metrics =
            probedMetrics ?? hostTunnel?.metrics ?? hostMetricsByEnv.get(environmentId) ?? null;
          store.markEnvironmentOnline(environmentId, checkedAt);
          recordAudit({
            category: "connect",
            event: "status",
            outcome: "ok",
            ip,
            target: link.label,
            detail: `online (${latencyMs}ms, ${link.httpBaseUrl})`,
          });
          sendJson(res, 200, {
            environmentId,
            status: "online",
            latencyMs,
            checkedAt,
            metrics,
            ...(resp.json.descriptor ? { descriptor: resp.json.descriptor } : {}),
          });
        } catch (err) {
          const latencyMs = Date.now() - startedAt;
          const failure = classifyEndpointError(err);
          const checkedAt = new Date().toISOString();
          hostMetricsByEnv.delete(environmentId);
          store.markEnvironmentOffline(environmentId, checkedAt, { updateLastSeen: false });
          recordAudit({
            category: "connect",
            event: "status",
            outcome: "fail",
            ip,
            target: link.label,
            detail: `${failure} (${latencyMs}ms): ${err?.message || "unreachable"}`,
          });
          sendJson(res, 200, {
            environmentId,
            status: "offline",
            latencyMs,
            checkedAt,
            metrics: null,
            error: err?.message || "Could not reach environment",
            endpointFailure: failure,
          });
        }
        return;
      }

      const adminDeleteEnvMatch = /^\/admin\/api\/environments\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && adminDeleteEnvMatch) {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const environmentId = decodeURIComponent(adminDeleteEnvMatch[1]);
        const link = store.getEnvironmentLinkById(environmentId);
        if (!link) {
          sendJson(res, 404, { code: "not_found", message: "Environment not found." });
          return;
        }
        tunnels.disconnectHost(environmentId, "unlinked");
        hostMetricsByEnv.delete(environmentId);
        store.deleteEnvironmentLinkById(environmentId);
        invalidateAgentActivities(environmentId);
        recordAudit({
          category: "env",
          event: "unlink",
          outcome: "ok",
          ip,
          target: link.label,
          detail: environmentId,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/admin/api/devices") {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        sendJson(res, 200, {
          devices: store.listMobileDevicesDetailed(),
        });
        return;
      }

      const adminDeleteDeviceByIdMatch = /^\/admin\/api\/devices\/([^/]+)$/.exec(pathname);
      const adminDeleteDeviceLegacyMatch = /^\/admin\/api\/devices\/([^/]+)\/([^/]+)$/.exec(
        pathname,
      );
      if (req.method === "DELETE" && (adminDeleteDeviceByIdMatch || adminDeleteDeviceLegacyMatch)) {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const deviceId = decodeURIComponent(
          adminDeleteDeviceLegacyMatch
            ? adminDeleteDeviceLegacyMatch[2]
            : adminDeleteDeviceByIdMatch[1],
        );
        const removed = store.deleteMobileDeviceById(deviceId);
        if (!removed) {
          sendJson(res, 404, { code: "not_found", message: "Device not found." });
          return;
        }
        recordAudit({
          category: "device",
          event: "unregister",
          outcome: "ok",
          ip,
          target: deviceId,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/admin/api/sessions") {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        sendJson(res, 200, {
          sessions: store.listActiveSessions(),
        });
        return;
      }

      const adminDeleteSessionMatch = /^\/admin\/api\/sessions\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && adminDeleteSessionMatch) {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const sessionId = decodeURIComponent(adminDeleteSessionMatch[1]);
        const revoked = store.revokeSessionById(sessionId);
        if (!revoked) {
          sendJson(res, 404, { code: "not_found", message: "Session not found." });
          return;
        }
        recordAudit({
          category: "auth",
          event: "session_revoke",
          outcome: "ok",
          ip,
          target: revoked.session.deviceLabel || sessionId,
          detail: `session=${sessionId}`,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/admin/api/logs") {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const category = parsedUrl.searchParams.get("category") || "all";
        const outcome = parsedUrl.searchParams.get("outcome") || "all";
        const q = parsedUrl.searchParams.get("q") || "";
        const limit = Math.max(
          1,
          Math.min(500, Number(parsedUrl.searchParams.get("limit") || "50") || 50),
        );
        const offset = Math.max(0, Number(parsedUrl.searchParams.get("offset") || "0") || 0);
        sendJson(res, 200, store.queryAuditLogs({ category, outcome, q, limit, offset }));
        return;
      }

      if (req.method === "GET" && pathname === "/admin/api/logs/export") {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const format = String(parsedUrl.searchParams.get("format") || "csv").toLowerCase();
        if (format !== "csv" && format !== "json") {
          sendJson(res, 400, {
            code: "invalid_format",
            message: "Format must be 'csv' or 'json'.",
          });
          return;
        }
        const category = parsedUrl.searchParams.get("category") || "all";
        const outcome = parsedUrl.searchParams.get("outcome") || "all";
        const q = parsedUrl.searchParams.get("q") || "";
        const limit = Math.max(
          1,
          Math.min(5000, Number(parsedUrl.searchParams.get("limit") || "5000") || 5000),
        );
        const result = store.queryAuditLogs({ category, outcome, q, limit, offset: 0 });
        if (format === "json") {
          const payload = JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              total: result.total,
              count: result.logs.length,
              logs: result.logs,
            },
            null,
            2,
          );
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": String(Buffer.byteLength(payload)),
            "Content-Disposition": 'attachment; filename="t3-relay-logs.json"',
            "Cache-Control": "no-store",
            ...CORS_HEADERS,
          });
          res.end(payload);
          return;
        }
        const csv = formatAuditLogsCsv(result.logs);
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Length": String(Buffer.byteLength(csv)),
          "Content-Disposition": 'attachment; filename="t3-relay-logs.csv"',
          "Cache-Control": "no-store",
          ...CORS_HEADERS,
        });
        res.end(csv);
        return;
      }

      if (req.method === "GET" && pathname === "/admin/api/releases") {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        const info = inspectReleasesDir(releasesDir, store);
        sendJson(res, 200, {
          enabled: info.enabled,
          canDelete: true,
          requireAuth: releasesRequireAuth,
          totalSizeBytes: info.totalSizeBytes,
          releases: info.releases,
          feeds: info.feeds,
        });
        return;
      }

      if (
        req.method === "POST" &&
        (pathname === "/admin/api/releases/download-token" ||
          pathname === "/v1/releases/download-token")
      ) {
        const principal = pathname.startsWith("/admin/api/")
          ? requireAdminApiPrincipal(req, res)
          : requireBearer(req, res);
        if (!principal) return;
        const body = await readParsedBody(req);
        const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
        const ttlSeconds = body.ttlSeconds !== undefined ? Number(body.ttlSeconds) : undefined;
        const issued = issueReleaseDownloadToken(origin, { fileName, ttlSeconds });
        sendJson(res, 200, issued);
        return;
      }

      const adminDeleteReleaseMatch = /^\/admin\/api\/releases\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && adminDeleteReleaseMatch) {
        const principal = requireAdminApiPrincipal(req, res);
        if (!principal) return;
        if (!releasesDir || !NodeFS.existsSync(releasesDir)) {
          sendJson(res, 404, {
            code: "releases_disabled",
            message: "Releases directory is not configured.",
          });
          return;
        }
        let fileName;
        try {
          fileName = decodeURIComponent(adminDeleteReleaseMatch[1]);
        } catch {
          sendJson(res, 400, { code: "invalid_filename", message: "Invalid filename encoding." });
          return;
        }
        if (
          !fileName ||
          fileName === "." ||
          fileName === ".." ||
          fileName.startsWith(".") ||
          fileName.includes("/") ||
          fileName.includes("\\") ||
          fileName.includes("..") ||
          fileName.includes("\0")
        ) {
          sendJson(res, 400, { code: "invalid_filename", message: "Invalid release filename." });
          return;
        }

        const rootReal = NodeFS.realpathSync(releasesDir);
        const fullPath = NodePath.join(rootReal, fileName);
        let lst;
        try {
          lst = NodeFS.lstatSync(fullPath);
        } catch {
          sendJson(res, 404, { code: "not_found", message: `Release file not found: ${fileName}` });
          return;
        }
        if (lst.isSymbolicLink()) {
          sendJson(res, 403, {
            code: "protected_file",
            message: "Cannot delete symlinked release pointer.",
          });
          return;
        }
        if (!lst.isFile()) {
          sendJson(res, 400, {
            code: "invalid_filename",
            message: "Target is not a regular file.",
          });
          return;
        }
        const targetReal = NodeFS.realpathSync(fullPath);
        if (!targetReal.startsWith(`${rootReal}${NodePath.sep}`)) {
          sendJson(res, 403, { code: "forbidden", message: "Forbidden path." });
          return;
        }
        if (isFeedFileName(fileName)) {
          sendJson(res, 403, {
            code: "protected_file",
            message: "Cannot delete release feed or index file.",
          });
          return;
        }

        const info = inspectReleasesDir(releasesDir, store);
        if (info.protectedMap.has(fileName)) {
          sendJson(res, 403, {
            code: "protected_release",
            message: `Cannot delete active latest release: ${fileName}`,
          });
          return;
        }

        const toDelete = [fileName];
        const blockmapName = `${fileName}.blockmap`;
        if (info.regularFiles.has(blockmapName) && !info.symlinkNames.has(blockmapName)) {
          toDelete.push(blockmapName);
        }
        if (fileName.toLowerCase().endsWith(".dmg")) {
          const zipName = `${fileName.slice(0, -4)}.zip`;
          if (info.regularFiles.has(zipName) && !info.symlinkNames.has(zipName)) {
            toDelete.push(zipName);
            const zipBlockmap = `${zipName}.blockmap`;
            if (info.regularFiles.has(zipBlockmap) && !info.symlinkNames.has(zipBlockmap)) {
              toDelete.push(zipBlockmap);
            }
          }
        }

        for (const candidateName of toDelete) {
          if (info.protectedMap.has(candidateName)) {
            sendJson(res, 403, {
              code: "protected_release",
              message: `Cannot delete active latest companion artifact: ${candidateName}`,
            });
            return;
          }
        }

        const deleted = [];
        for (const candidateName of toDelete) {
          const candidatePath = NodePath.join(rootReal, candidateName);
          try {
            const candidateLstat = NodeFS.lstatSync(candidatePath);
            if (candidateLstat.isFile() && !candidateLstat.isSymbolicLink()) {
              NodeFS.unlinkSync(candidatePath);
              deleted.push(candidateName);
            }
          } catch {
            // Skip if already removed
          }
        }

        recordAudit({
          category: "release",
          event: "delete",
          outcome: "ok",
          ip,
          target: fileName,
          detail: deleted.join(", "),
        });
        sendJson(res, 200, { ok: true, deleted });
        return;
      }

      // ─── Self-hosted Releases & Update Feed (with update/download audit logs) ───
      if (
        releasesDir &&
        (req.method === "GET" || req.method === "HEAD") &&
        (pathname === "/releases" || pathname.startsWith("/releases/"))
      ) {
        let relName = "";
        if (pathname.startsWith("/releases/")) {
          try {
            relName = decodeURIComponent(pathname.slice("/releases/".length));
          } catch {
            sendJson(res, 400, { code: "bad_request", message: "Invalid path encoding." });
            return;
          }
        }
        if (!relName || relName.endsWith("/")) relName = `${relName}index.html`;
        const requestedName = NodePath.basename(relName);
        const { category, event } = classifyReleasePath(requestedName);
        const ua = String(req.headers["user-agent"] || "").slice(0, 120);

        const releaseAuth = releasesRequireAuth
          ? authenticateReleaseRequest(req, parsedUrl)
          : { method: "public", sub: workspaceId, file: "*" };

        if (releasesRequireAuth && !releaseAuth) {
          recordAudit({
            category,
            event,
            outcome: "denied",
            ip,
            target: requestedName,
            detail: ["unauthorized", ua ? `ua=${ua}` : null].filter(Boolean).join(" "),
          });
          const acceptsHtml = String(req.headers.accept || "").includes("text/html");
          if (
            acceptsHtml &&
            (pathname === "/releases" ||
              pathname === "/releases/" ||
              requestedName.toLowerCase() === "index.html")
          ) {
            res.writeHead(302, {
              Location: "/admin/?tab=releases",
              "Cache-Control": "no-store",
            });
            res.end();
            return;
          }
          sendJson(res, 401, {
            code: "unauthorized",
            message: "Authentication required to access releases.",
          });
          return;
        }

        if (pathname === "/releases") {
          res.writeHead(308, { Location: "/releases/" });
          res.end();
          return;
        }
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
        if (
          releasesRequireAuth &&
          releaseAuth &&
          releaseAuth.file !== "*" &&
          releaseAuth.file !== requestedName &&
          releaseAuth.file !== resolvedName
        ) {
          recordAudit({
            category,
            event,
            outcome: "denied",
            ip,
            target: requestedName,
            detail: ["file_mismatch", ua ? `ua=${ua}` : null].filter(Boolean).join(" "),
          });
          sendJson(res, 401, {
            code: "unauthorized",
            message: "Download token is not authorized for this file.",
          });
          return;
        }
        const rangeHeader = String(req.headers.range || "").trim();
        let start = 0;
        let end = totalSize - 1;
        let statusCode = 200;
        if (rangeHeader.startsWith("bytes=") && totalSize > 0) {
          const [rawStart, rawEnd] = rangeHeader
            .slice(6)
            .split("-")
            .map((s) => s.trim());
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
          "Cache-Control": releasesRequireAuth
            ? "private, no-store"
            : category === "update"
              ? "no-cache"
              : "public, max-age=300",
          ...(statusCode === 206 ? { "Content-Range": `bytes ${start}-${end}/${totalSize}` } : {}),
        };
        if (req.method === "GET") {
          const detailParts = [
            resolvedName !== requestedName ? `file=${resolvedName}` : null,
            releasesRequireAuth && releaseAuth ? `auth=${releaseAuth.method}` : null,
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

      // ─── Self-hosted Token Authentication ──────────────────────────────
      if (req.method === "POST" && pathname === "/v1/self-auth/login") {
        if (authLockout.rejectIfLocked(res, { ip })) return;
        const body = await readParsedBody(req);
        const token = String(body.token ?? body.password ?? "");
        const deviceLabel = body.deviceLabel ? String(body.deviceLabel) : null;
        if (!store.verifyRelayToken(token)) {
          authLockout.handleFailure(res, {
            ip,
            event: "login",
            target: deviceLabel,
            detail: "invalid_token",
            message: "Invalid access token.",
          });
          return;
        }
        authLockout.clear(ip);
        const user = relayUserPayload(origin);
        const issued = issueAccessToken(origin);
        const refresh = store.createRefreshToken({
          userId: workspaceId,
          deviceLabel,
          ttlSeconds: REFRESH_TOKEN_TTL_SECONDS,
        });
        recordAudit({
          category: "auth",
          event: "login",
          outcome: "ok",
          ip,
          target: deviceLabel,
        });
        sendJson(
          res,
          200,
          {
            ...issued,
            refreshToken: refresh.rawToken,
            user,
          },
          {
            "Set-Cookie": buildAuthCookieHeader(issued.accessToken, origin, issued.expiresIn),
          },
        );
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
        const user = relayUserPayload(origin);
        const issued = issueAccessToken(origin);
        recordAudit({
          category: "auth",
          event: "refresh",
          outcome: "ok",
          ip,
          target: rotated.deviceLabel || null,
        });
        sendJson(
          res,
          200,
          {
            ...issued,
            refreshToken: rotated.refreshToken,
            user,
          },
          {
            "Set-Cookie": buildAuthCookieHeader(issued.accessToken, origin, issued.expiresIn),
          },
        );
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
        sendJson(
          res,
          200,
          { ok: true },
          {
            "Set-Cookie": clearAuthCookieHeader(origin),
          },
        );
        return;
      }

      if (req.method === "GET" && pathname === "/v1/self-auth/audit-logs") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        const category = parsedUrl.searchParams.get("category") || "all";
        const limit = Number(parsedUrl.searchParams.get("limit") || "50");
        sendJson(res, 200, {
          logs: store.listAuditLogs({ category, limit }),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/self-auth/me") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        const remainingSeconds =
          principal.exp !== null
            ? Math.max(60, principal.exp - Math.floor(Date.now() / 1000))
            : ACCESS_TOKEN_TTL_SECONDS;
        sendJson(
          res,
          200,
          {
            user: relayUserPayload(origin),
          },
          {
            "Set-Cookie": buildAuthCookieHeader(principal.token, origin, remainingSeconds),
          },
        );
        return;
      }

      if (
        req.method === "POST" &&
        (pathname === "/v1/self-auth/token" || pathname === "/v1/self-auth/password")
      ) {
        await handleTokenChange(req, res, ip, false);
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
        try {
          verifyBearerToken(body.subject_token || "");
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
            sub: workspaceId,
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

      // ─── Relay Client Routes (Bearer, Shared Server Pool) ──────────────
      if (req.method === "GET" && pathname === "/v1/environments") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, {
          environments: store.listAllEnvironmentsForRelay().map((env) => {
            if (env.endpoint.providerKind === "t3_relay") {
              const hostTunnel = tunnels.getHost(env.environmentId);
              if (hostTunnel) {
                return {
                  ...env,
                  status: "online",
                  latencyMs: hostTunnel.latencyMs,
                  lastSeenAt: hostTunnel.lastPongAt ?? hostTunnel.connectedAt,
                  onlineSince: env.onlineSince ?? hostTunnel.connectedAt,
                  offlineSince: null,
                  metrics: hostTunnel.metrics ?? hostMetricsByEnv.get(env.environmentId) ?? null,
                };
              }
              return {
                ...env,
                status: "offline",
                latencyMs: null,
                lastSeenAt: env.lastSeenAt,
                onlineSince: null,
                offlineSince: env.offlineSince ?? env.lastSeenAt,
                metrics: null,
              };
            }
            const cachedMetrics = hostMetricsByEnv.get(env.environmentId) ?? null;
            return cachedMetrics !== null ? { ...env, metrics: cachedMetrics } : env;
          }),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/client/devices") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        const devices = store
          .listMobileDevices()
          .filter((d) => d.platform === "ios" && typeof d.iosMajorVersion === "number");
        sendJson(res, 200, { devices });
        return;
      }

      if (req.method === "GET" && pathname === "/v2/client/devices") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, { devices: store.listMobileDevices() });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/client/host-requests") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, { requests: [] });
        return;
      }

      if (req.method === "GET" && pathname === "/v1/client/t3chat-link") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        sendJson(res, 200, { available: false, link: null });
        return;
      }

      if (req.method === "POST" && pathname === "/v1/client/environment-link-challenges") {
        const principal = requireBearer(req, res);
        if (!principal) return;
        const now = Math.floor(Date.now() / 1000);
        const challenge = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: "t3-link-challenge+jwt",
          kid: mintKeys.kid,
          payload: {
            iss: origin,
            sub: workspaceId,
            jti: NodeCrypto.randomUUID(),
            nonce: randomToken(16),
            iat: now,
            exp: now + 300,
          },
        });
        const record = store.createLinkChallenge({
          challenge,
          userId: workspaceId,
          ttlSeconds: 300,
        });
        sendJson(res, 200, record);
        return;
      }

      if (req.method === "POST" && pathname === "/v1/client/environment-links") {
        const principal = requireBearer(req, res);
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

        const useRelayTunnel =
          body.managedTunnelsEnabled === true ||
          p.endpoint?.providerKind === "t3_relay" ||
          p.endpoint?.providerKind === "cloudflare_tunnel";
        const wsOrigin = origin.replace(/^http:/iu, "ws:").replace(/^https:/iu, "wss:");
        const encodedEnvId = encodeURIComponent(environmentId);
        const endpoint = useRelayTunnel
          ? {
              httpBaseUrl: `${origin}/v1/t/${encodedEnvId}`,
              wsBaseUrl: `${wsOrigin}/v1/t/${encodedEnvId}/ws`,
              providerKind: "t3_relay",
            }
          : {
              httpBaseUrl: p.endpoint.httpBaseUrl,
              wsBaseUrl: p.endpoint.wsBaseUrl,
              providerKind: "manual",
            };
        const label = p.descriptor?.label || environmentId;
        const saved = store.upsertEnvironmentLink({
          environmentId,
          userId: workspaceId,
          label,
          httpBaseUrl: endpoint.httpBaseUrl,
          wsBaseUrl: endpoint.wsBaseUrl,
          providerKind: endpoint.providerKind,
          environmentPublicKey: envPublicKey,
          relayIssuer: origin,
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

        invalidateAgentActivities(environmentId, envPublicKey);
        recordAudit({
          category: "env",
          event: "link",
          outcome: "ok",
          ip,
          target: label,
          detail: `${endpoint.httpBaseUrl} (${environmentId}, ${endpoint.providerKind})`,
        });

        sendJson(res, 200, {
          ok: true,
          cloudUserId: workspaceId,
          environmentId,
          endpoint,
          endpointRuntime: useRelayTunnel
            ? {
                providerKind: "t3_relay",
                connectorToken: saved.environmentCredential,
                tunnelId: environmentId,
                tunnelName: label,
              }
            : null,
          relayIssuer: origin,
          environmentCredential: saved.environmentCredential,
          cloudMintPublicKey: mintKeys.publicKeyPem,
        });
        return;
      }

      const unlinkMatch = /^\/v1\/client\/environment-links\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && unlinkMatch) {
        const principal = requireBearer(req, res);
        if (!principal) return;
        const environmentId = decodeURIComponent(unlinkMatch[1]);
        const existingLink = store.getEnvironmentLinkById(environmentId);
        tunnels.disconnectHost(environmentId, "unlinked");
        hostMetricsByEnv.delete(environmentId);
        store.deleteEnvironmentLinkById(environmentId);
        invalidateAgentActivities(environmentId);
        recordAudit({
          category: "env",
          event: "unlink",
          outcome: "ok",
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
        const principal = requireBearer(req, res);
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
        if (!link) {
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
        const hostIssuer = link.relayIssuer || origin;
        const proofSub = link.userId || workspaceId;
        const healthProof = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: RELAY_HEALTH_REQUEST_TYP,
          kid: mintKeys.kid,
          payload: {
            iss: hostIssuer,
            aud: `t3-env:${environmentId}`,
            sub: proofSub,
            jti: NodeCrypto.randomUUID(),
            iat: now,
            exp: now + 60,
            environmentId,
            nonce,
            scope: ["environment:status"],
            ...(parsedUrl.searchParams.get("refreshMetrics") === "1"
              ? { refreshMetrics: true }
              : {}),
          },
        });
        const startedAt = Date.now();
        try {
          const resp = await callLinkedEnvironment(
            link,
            "/api/t3-connect/health",
            { proof: healthProof },
            origin,
          );
          const latencyMs = Math.max(0, Date.now() - startedAt);
          if (!resp.ok || !resp.json || typeof resp.json.proof !== "string") {
            const checkedAt = new Date().toISOString();
            hostMetricsByEnv.delete(environmentId);
            store.markEnvironmentOffline(environmentId, checkedAt, { updateLastSeen: false });
            const latest = store.getEnvironmentLinkById(environmentId);
            sendJson(res, 200, {
              environmentId,
              endpoint,
              status: "offline",
              checkedAt,
              lastSeenAt: latest?.lastSeenAt ?? null,
              onlineSince: null,
              offlineSince: latest?.offlineSince ?? latest?.lastSeenAt ?? checkedAt,
              metrics: null,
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
            expectedAudience: hostIssuer,
            maxTokenAgeSeconds: 300,
          });
          if (
            verified.payload.environmentId !== environmentId ||
            verified.payload.requestNonce !== nonce ||
            verified.payload.status !== "online"
          ) {
            throw new Error("Health proof mismatch");
          }
          const checkedAt = resp.json.checkedAt || new Date().toISOString();
          const hostTunnel =
            link.providerKind === "t3_relay" ? tunnels.getHost(environmentId) : null;
          const probedMetrics = sanitizeHostMetrics(resp.json.metrics);
          if (probedMetrics !== null) {
            hostMetricsByEnv.set(environmentId, probedMetrics);
            if (hostTunnel) hostTunnel.metrics = probedMetrics;
          }
          const metrics =
            probedMetrics ?? hostTunnel?.metrics ?? hostMetricsByEnv.get(environmentId) ?? null;
          store.markEnvironmentOnline(environmentId, checkedAt);
          const latest = store.getEnvironmentLinkById(environmentId);
          const onlineSince = hostTunnel
            ? (latest?.onlineSince ?? hostTunnel.connectedAt)
            : (latest?.onlineSince ?? checkedAt);
          recordAudit({
            category: "connect",
            event: "status",
            outcome: "ok",
            ip,
            target: link.label,
            detail: `online (${latencyMs}ms, ${link.httpBaseUrl})`,
          });
          sendJson(res, 200, {
            environmentId,
            endpoint,
            status: "online",
            checkedAt,
            latencyMs,
            lastSeenAt: checkedAt,
            onlineSince,
            offlineSince: null,
            metrics,
            descriptor: resp.json.descriptor,
          });
        } catch (err) {
          const checkedAt = new Date().toISOString();
          hostMetricsByEnv.delete(environmentId);
          store.markEnvironmentOffline(environmentId, checkedAt, { updateLastSeen: false });
          const latest = store.getEnvironmentLinkById(environmentId);
          recordAudit({
            category: "connect",
            event: "status",
            outcome: "fail",
            ip,
            target: link.label,
            detail: `${classifyEndpointError(err)}: ${err?.message || "unreachable"}`,
          });
          sendJson(res, 200, {
            environmentId,
            endpoint,
            status: "offline",
            checkedAt,
            lastSeenAt: latest?.lastSeenAt ?? null,
            onlineSince: null,
            offlineSince: latest?.offlineSince ?? latest?.lastSeenAt ?? checkedAt,
            metrics: null,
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
        if (!link) {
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
        const hostIssuer = link.relayIssuer || origin;
        const proofSub = link.userId || workspaceId;
        const mintProof = signEd25519Jwt({
          privateKeyPem: mintKeys.privateKeyPem,
          typ: RELAY_MINT_REQUEST_TYP,
          kid: mintKeys.kid,
          payload: {
            iss: hostIssuer,
            aud: `t3-env:${environmentId}`,
            sub: proofSub,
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
        try {
          const resp = await callLinkedEnvironment(
            link,
            "/api/t3-connect/mint-credential",
            { proof: mintProof },
            origin,
          );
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
            expectedAudience: hostIssuer,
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
        store.upsertMobileDevice(body, workspaceId);
        recordAudit({
          category: "device",
          event: "register",
          outcome: "ok",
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
        sendJson(res, 200, { aggregate: buildAgentActivityAggregate() });
        return;
      }

      const unregisterDeviceMatch = /^\/v1\/mobile\/devices\/([^/]+)$/.exec(pathname);
      const removeDeviceMatch = /^\/v2\/client\/devices\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && (unregisterDeviceMatch || removeDeviceMatch)) {
        const principal = removeDeviceMatch
          ? requireBearer(req, res)
          : requireDpopClient(req, res, "mobile:registration", fullUrl);
        if (!principal) return;
        const deviceId = decodeURIComponent((removeDeviceMatch ?? unregisterDeviceMatch)[1]);
        store.deleteMobileDeviceById(deviceId);
        recordAudit({
          category: "device",
          event: "unregister",
          outcome: "ok",
          ip,
          target: deviceId,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      // ─── Relay Environment-Authenticated Server Routes ─────────────────
      const tunnelRecoveryMatch = /^\/v1\/environments\/([^/]+)\/tunnel\/recovery$/.exec(pathname);
      if (req.method === "POST" && tunnelRecoveryMatch) {
        const env = requireEnvironmentBearer(req, res);
        if (!env) return;
        const environmentId = decodeURIComponent(tunnelRecoveryMatch[1]);
        if (env.environmentId !== environmentId) {
          sendAuthError(res, "not_authorized");
          return;
        }
        sendJson(res, 200, { status: "ready" });
        return;
      }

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
        const environmentId = decodeURIComponent(activityMatch[1]);
        const threadId = decodeURIComponent(activityMatch[2]);
        if (env.environmentId !== environmentId) {
          sendAuthError(res, "not_authorized");
          return;
        }
        // A link may be removed or replaced while the request body is arriving.
        const revision = activityLinkRevision;
        const body = await readParsedBody(req);
        if (revision !== activityLinkRevision && !requireEnvironmentBearer(req, res)) return;
        recordAgentActivity(env, threadId, body?.state ?? null);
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

  server.on("upgrade", (req, socket, head) => {
    const origin = requestOrigin(req, configuredIssuer);
    const ip = clientIp(req);
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || "/", origin);
    } catch {
      rejectUpgrade(socket, 400, "Invalid URL");
      return;
    }
    const pathname = parsedUrl.pathname;

    if (pathname === "/v1/tunnel/connect") {
      const token = parseBearer(req);
      if (!token) {
        rejectUpgrade(socket, 401, "Missing bearer token");
        return;
      }
      const env = store.authenticateEnvironment(token);
      if (!env) {
        rejectUpgrade(socket, 401, "Invalid environment credential");
        return;
      }
      const link = store.getEnvironmentLinkById(env.environmentId);
      const targetLabel = link?.label || env.environmentId;
      const hadExistingTunnel = tunnels.hasHost(env.environmentId);
      const attached = tunnels.attachHost(env.environmentId, req, socket, head, {
        onClose: (_closedTunnel, { replaced } = {}) => {
          if (!replaced) {
            hostMetricsByEnv.delete(env.environmentId);
            store.markEnvironmentOffline(env.environmentId, new Date().toISOString(), {
              updateLastSeen: true,
            });
          }
          recordAudit({
            category: "connect",
            event: "tunnel_offline",
            outcome: "ok",
            ip,
            target: targetLabel,
            detail: env.environmentId,
          });
        },
      });
      if (attached) {
        store.markEnvironmentOnline(env.environmentId, attached.connectedAt, {
          resetOnlineSince: !hadExistingTunnel,
        });
        recordAudit({
          category: "connect",
          event: "tunnel_online",
          outcome: "ok",
          ip,
          target: targetLabel,
          detail: env.environmentId,
        });
      }
      return;
    }

    const tunnelProxyMatch = /^\/v1\/t\/([^/]+)(\/.*)?$/.exec(pathname);
    if (tunnelProxyMatch) {
      let environmentId;
      try {
        environmentId = decodeURIComponent(tunnelProxyMatch[1]);
      } catch {
        rejectUpgrade(socket, 400, "Invalid environment id");
        return;
      }
      const hostTunnel = tunnels.getHost(environmentId);
      if (!hostTunnel) {
        rejectUpgrade(socket, 502, "Environment tunnel is offline");
        return;
      }
      const targetPath = `${tunnelProxyMatch[2] || "/"}${parsedUrl.search || ""}`;
      const prefix = `/v1/t/${tunnelProxyMatch[1]}`;
      const proto = parsedUrl.protocol.replace(/:$/u, "");
      hostTunnel.proxyWebSocket(req, socket, head, {
        targetPath,
        host: parsedUrl.host,
        proto,
        prefix,
      });
      return;
    }

    rejectUpgrade(socket, 404, "Not found");
  });

  return {
    server,
    store,
    tunnels,
    mintKeys,
    workspaceId,
    generatedToken: tokenInit.generatedToken,
    close: () =>
      new Promise((resolve) => {
        tunnels.closeAll();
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
  const releasesRequireAuth = parseBooleanEnv(process.env.RELEASES_REQUIRE_AUTH, true);
  const publicDir = process.env.PUBLIC_DIR || undefined;
  const issuer = process.env.RELAY_PUBLIC_URL || process.env.PUBLIC_URL || undefined;
  const relayToken = process.env.RELAY_TOKEN || process.env.INIT_PASSWORD || undefined;
  const authMaxFailures = process.env.AUTH_MAX_FAILURES || undefined;
  const authLockoutSeconds = process.env.AUTH_LOCKOUT_SECONDS || undefined;
  const instance = createSelfHostedRelayServer({
    dbPath,
    releasesDir,
    releasesRequireAuth,
    publicDir,
    issuer,
    relayToken,
    authMaxFailures,
    authLockoutSeconds,
  });
  instance.server.listen(port, host, () => {
    console.log(`[self-hosted-relay] listening on http://${host}:${port}`);
    console.log(`[self-hosted-relay] db: ${dbPath}`);
    if (releasesDir) {
      console.log(
        `[self-hosted-relay] releases: ${releasesDir} (auth=${releasesRequireAuth ? "required" : "public"})`,
      );
    }
    console.log(`[self-hosted-relay] workspace: ${instance.workspaceId}`);
    console.log(`[self-hosted-relay] mint kid: ${instance.mintKeys.kid}`);
    if (issuer) console.log(`[self-hosted-relay] public issuer: ${issuer}`);
  });
}
