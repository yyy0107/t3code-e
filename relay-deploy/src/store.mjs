import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  ed25519KeyId,
  generateEd25519KeyPair,
  hashPassword,
  randomToken,
  sha256Hex,
  verifyPassword,
} from "./crypto.mjs";

function escapeLikePattern(value) {
  return String(value).replace(/[\\%_]/gu, "\\$&");
}

// Allow concurrent tabs/windows or retried requests to receive the same rotated token briefly.
const REFRESH_ROTATION_GRACE_MS = 60_000;

export class RelayStore {
  constructor(dbPath, options = {}) {
    if (dbPath !== ":memory:") {
      NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    }
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.recentRefreshRotations = new Map();
    this.db = new NodeSqlite.DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        device_label TEXT,
        expires_at INTEGER NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS link_challenges (
        challenge TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS environment_links (
        environment_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        label TEXT NOT NULL,
        http_base_url TEXT NOT NULL,
        ws_base_url TEXT NOT NULL,
        provider_kind TEXT NOT NULL,
        environment_public_key TEXT NOT NULL,
        environment_credential_hash TEXT NOT NULL,
        relay_issuer TEXT,
        hold_webhooks_while_offline INTEGER NOT NULL DEFAULT 0,
        live_activities_enabled INTEGER NOT NULL DEFAULT 0,
        last_seen_at TEXT,
        online_since TEXT,
        offline_since TEXT,
        linked_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mobile_devices (
        device_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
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

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        category TEXT NOT NULL,
        event TEXT NOT NULL,
        outcome TEXT NOT NULL,
        user_id TEXT,
        username TEXT,
        ip TEXT,
        target TEXT,
        detail TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
        ON audit_logs (id DESC);

      CREATE INDEX IF NOT EXISTS idx_audit_logs_category_id
        ON audit_logs (category, id DESC);

      CREATE TABLE IF NOT EXISTS auth_lockouts (
        ip TEXT PRIMARY KEY,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER,
        updated_at TEXT NOT NULL
      );
    `);

    const envCols = this.db.prepare("PRAGMA table_info(environment_links)").all();
    if (!envCols.some((col) => col.name === "relay_issuer")) {
      this.db.exec("ALTER TABLE environment_links ADD COLUMN relay_issuer TEXT;");
    }
    if (!envCols.some((col) => col.name === "last_seen_at")) {
      this.db.exec("ALTER TABLE environment_links ADD COLUMN last_seen_at TEXT;");
      this.db.exec(`
        UPDATE environment_links
        SET last_seen_at = (
          SELECT created_at
          FROM audit_logs
          WHERE category = 'connect'
            AND event IN ('tunnel_online', 'tunnel_offline')
            AND detail = environment_links.environment_id
          ORDER BY id DESC
          LIMIT 1
        )
        WHERE last_seen_at IS NULL;
      `);
    }
    if (!envCols.some((col) => col.name === "offline_since")) {
      this.db.exec("ALTER TABLE environment_links ADD COLUMN offline_since TEXT;");
      this.db.exec(`
        UPDATE environment_links
        SET offline_since = (
          SELECT created_at
          FROM audit_logs AS offline_log
          WHERE offline_log.category = 'connect'
            AND offline_log.event = 'tunnel_offline'
            AND offline_log.detail = environment_links.environment_id
            AND offline_log.id = (
              SELECT MAX(latest.id)
              FROM audit_logs AS latest
              WHERE latest.category = 'connect'
                AND latest.event IN ('tunnel_online', 'tunnel_offline')
                AND latest.detail = environment_links.environment_id
            )
        )
        WHERE offline_since IS NULL;
      `);
    }
    if (!envCols.some((col) => col.name === "online_since")) {
      this.db.exec("ALTER TABLE environment_links ADD COLUMN online_since TEXT;");
      this.db.exec(`
        UPDATE environment_links
        SET online_since = (
          SELECT created_at
          FROM audit_logs AS online_log
          WHERE online_log.category = 'connect'
            AND online_log.event = 'tunnel_online'
            AND online_log.detail = environment_links.environment_id
            AND online_log.id = (
              SELECT MAX(latest.id)
              FROM audit_logs AS latest
              WHERE latest.category = 'connect'
                AND latest.event IN ('tunnel_online', 'tunnel_offline')
                AND latest.detail = environment_links.environment_id
            )
        )
        WHERE online_since IS NULL AND offline_since IS NULL;
      `);
    }
  }

  close() {
    this.db.close();
  }

  hasLegacyUsersTable() {
    const row = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .get();
    return Boolean(row);
  }

  ensureLegacyWorkspaceUserRow(workspaceId) {
    if (!this.hasLegacyUsersTable()) return;
    const existing = this.db.prepare("SELECT id FROM users WHERE id = ?").get(workspaceId);
    if (existing) return;
    const now = new Date().toISOString();
    const internalUsername = `workspace_${workspaceId.slice(-12)}`;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, disabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        workspaceId,
        internalUsername,
        "Self-Hosted Relay",
        hashPassword(randomToken(24)),
        now,
        now,
      );
  }

  getOrCreateWorkspaceId() {
    const existing = this.db.prepare("SELECT value FROM meta WHERE key = 'workspace_id'").get();
    if (existing && existing.value) {
      this.ensureLegacyWorkspaceUserRow(existing.value);
      return existing.value;
    }

    let workspaceId = null;
    if (this.hasLegacyUsersTable()) {
      const legacyUser = this.db
        .prepare("SELECT id FROM users ORDER BY created_at ASC LIMIT 1")
        .get();
      if (legacyUser && legacyUser.id) {
        workspaceId = String(legacyUser.id);
      }
    }
    if (!workspaceId) {
      workspaceId = `ws_${NodeCrypto.randomUUID().replace(/-/g, "")}`;
    }

    this.ensureLegacyWorkspaceUserRow(workspaceId);
    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('workspace_id', ?)")
      .run(workspaceId);
    return workspaceId;
  }

  ensureRelayToken(configuredToken) {
    const existing = this.db.prepare("SELECT value FROM meta WHERE key = 'relay_token_hash'").get();
    if (existing && existing.value) {
      return { configured: true, generatedToken: null };
    }

    const trimmed =
      configuredToken !== undefined && configuredToken !== null
        ? String(configuredToken).trim()
        : "";
    if (trimmed) {
      if (trimmed.length < 6) {
        throw new Error("Access token must be at least 6 characters");
      }
      this.db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('relay_token_hash', ?)")
        .run(hashPassword(trimmed));
      return { configured: true, generatedToken: null };
    }

    if (this.hasLegacyUsersTable()) {
      const legacyRow = this.db
        .prepare(
          `SELECT password_hash FROM users
           WHERE password_hash IS NOT NULL AND password_hash != ''
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get();
      if (legacyRow && legacyRow.password_hash) {
        this.db
          .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('relay_token_hash', ?)")
          .run(String(legacyRow.password_hash));
        return { configured: true, generatedToken: null };
      }
    }

    const generatedToken = randomToken(18);
    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('relay_token_hash', ?)")
      .run(hashPassword(generatedToken));
    return { configured: true, generatedToken };
  }

  verifyRelayToken(token) {
    if (!token) return false;
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'relay_token_hash'").get();
    if (!row || !row.value) return false;
    return verifyPassword(String(token), row.value);
  }

  updateRelayToken(newToken) {
    const value = String(newToken ?? "").trim();
    if (value.length < 6) {
      throw new Error("Access token must be at least 6 characters");
    }
    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('relay_token_hash', ?)")
      .run(hashPassword(value));
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE revoked_at IS NULL")
      .run(nowIso);
    this.recentRefreshRotations.clear();
    return true;
  }

  getOrCreateMintKeyPair() {
    const pubRow = this.db.prepare("SELECT value FROM meta WHERE key = 'mint_public_key'").get();
    const privRow = this.db.prepare("SELECT value FROM meta WHERE key = 'mint_private_key'").get();
    if (pubRow && privRow) {
      return {
        publicKeyPem: pubRow.value,
        privateKeyPem: privRow.value,
        kid: ed25519KeyId(pubRow.value),
      };
    }
    const pair = generateEd25519KeyPair();
    const insert = this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
    insert.run("mint_public_key", pair.publicKeyPem);
    insert.run("mint_private_key", pair.privateKeyPem);
    return {
      ...pair,
      kid: ed25519KeyId(pair.publicKeyPem),
    };
  }

  createRefreshToken({ userId = null, deviceLabel = null, ttlSeconds = 30 * 24 * 3600 } = {}) {
    const ownerId = userId || this.getOrCreateWorkspaceId();
    const rawToken = `t3rt_${randomToken(36)}`;
    const tokenHash = sha256Hex(rawToken);
    const id = `rt_${NodeCrypto.randomUUID().replace(/-/g, "")}`;
    const nowMs = this.now();
    const now = new Date(nowMs).toISOString();
    const expiresAt = Math.floor(nowMs / 1000) + ttlSeconds;
    this.db
      .prepare(
        `INSERT INTO refresh_tokens (id, user_id, token_hash, device_label, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, ownerId, tokenHash, deviceLabel, expiresAt, now);
    return { id, rawToken, expiresAt };
  }

  pruneRecentRefreshRotations(nowMs = this.now()) {
    for (const [key, entry] of this.recentRefreshRotations.entries()) {
      if (nowMs - entry.rotatedAtMs > REFRESH_ROTATION_GRACE_MS) {
        this.recentRefreshRotations.delete(key);
      }
    }
  }

  consumeAndRotateRefreshToken(rawToken, ttlSeconds = 30 * 24 * 3600) {
    const tokenHash = sha256Hex(String(rawToken));
    const nowMs = this.now();
    const nowSec = Math.floor(nowMs / 1000);
    this.pruneRecentRefreshRotations(nowMs);

    const recent = this.recentRefreshRotations.get(tokenHash);
    if (recent && nowMs - recent.rotatedAtMs <= REFRESH_ROTATION_GRACE_MS) {
      const replacement = this.db
        .prepare(
          `SELECT id, expires_at, revoked_at
           FROM refresh_tokens WHERE id = ?`,
        )
        .get(recent.nextId);
      if (replacement && replacement.revoked_at === null && replacement.expires_at >= nowSec) {
        return {
          deviceLabel: recent.deviceLabel,
          refreshToken: recent.refreshToken,
          refreshExpiresAt: recent.refreshExpiresAt,
        };
      }
      this.recentRefreshRotations.delete(tokenHash);
    }

    const row = this.db
      .prepare(
        `SELECT id, user_id, device_label, expires_at, revoked_at
         FROM refresh_tokens WHERE token_hash = ?`,
      )
      .get(tokenHash);
    if (!row || row.revoked_at !== null || row.expires_at < nowSec) {
      return null;
    }
    const nowIso = new Date(nowMs).toISOString();
    this.db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?").run(nowIso, row.id);
    const next = this.createRefreshToken({
      userId: this.getOrCreateWorkspaceId(),
      deviceLabel: row.device_label,
      ttlSeconds,
    });
    const result = {
      deviceLabel: row.device_label,
      refreshToken: next.rawToken,
      refreshExpiresAt: next.expiresAt,
    };
    this.recentRefreshRotations.set(tokenHash, {
      ...result,
      nextId: next.id,
      nextTokenHash: sha256Hex(next.rawToken),
      rotatedAtMs: nowMs,
    });
    return result;
  }

  revokeRefreshToken(rawToken) {
    const tokenHash = sha256Hex(String(rawToken));
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare(
        "UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
      )
      .run(nowIso, tokenHash);
    this.recentRefreshRotations.delete(tokenHash);
    for (const [key, entry] of this.recentRefreshRotations.entries()) {
      if (entry.nextTokenHash === tokenHash) {
        this.recentRefreshRotations.delete(key);
      }
    }
  }

  listActiveSessions() {
    const nowSec = Math.floor(this.now() / 1000);
    return this.db
      .prepare(
        `SELECT id, device_label, created_at, expires_at
         FROM refresh_tokens
         WHERE revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .all(nowSec)
      .map((row) => ({
        id: row.id,
        deviceLabel: row.device_label,
        createdAt: row.created_at,
        expiresAt: new Date(row.expires_at * 1000).toISOString(),
      }));
  }

  revokeSessionById(sessionId) {
    const row = this.db
      .prepare(
        `SELECT id, device_label, created_at, expires_at, revoked_at
         FROM refresh_tokens
         WHERE id = ?`,
      )
      .get(sessionId);
    if (!row) return null;
    if (row.revoked_at === null) {
      this.db
        .prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?")
        .run(new Date(this.now()).toISOString(), sessionId);
    }
    for (const [key, entry] of this.recentRefreshRotations.entries()) {
      if (entry.nextId === sessionId) {
        this.recentRefreshRotations.delete(key);
      }
    }
    return {
      ok: true,
      session: {
        id: row.id,
        deviceLabel: row.device_label,
        createdAt: row.created_at,
        expiresAt: new Date(row.expires_at * 1000).toISOString(),
      },
    };
  }

  createLinkChallenge({ challenge, userId = null, ttlSeconds = 300 }) {
    const ownerId = userId || this.getOrCreateWorkspaceId();
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
    this.db
      .prepare(`INSERT INTO link_challenges (challenge, user_id, expires_at) VALUES (?, ?, ?)`)
      .run(challenge, ownerId, expiresAt);
    return { challenge, expiresAt: new Date(expiresAt * 1000).toISOString() };
  }

  consumeLinkChallenge({ challenge }) {
    const row = this.db
      .prepare(
        `SELECT challenge, expires_at, consumed_at
         FROM link_challenges WHERE challenge = ?`,
      )
      .get(challenge);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!row || row.consumed_at !== null) {
      return { ok: false, reason: "invalid" };
    }
    if (row.expires_at < nowSec) {
      return { ok: false, reason: "expired" };
    }
    this.db
      .prepare("UPDATE link_challenges SET consumed_at = ? WHERE challenge = ?")
      .run(new Date().toISOString(), challenge);
    return { ok: true };
  }

  upsertEnvironmentLink({
    environmentId,
    userId = null,
    label,
    httpBaseUrl,
    wsBaseUrl,
    providerKind,
    environmentPublicKey,
    relayIssuer = null,
  }) {
    const ownerId = userId || this.getOrCreateWorkspaceId();
    const existing = this.getEnvironmentLinkById(environmentId);
    const environmentCredential = `t3env_${randomToken(32)}`;
    const credentialHash = sha256Hex(environmentCredential);
    const now = new Date().toISOString();
    const normalizedIssuer = relayIssuer ? String(relayIssuer).replace(/\/+$/u, "") : null;
    if (existing) {
      this.db
        .prepare(
          `UPDATE environment_links
           SET user_id = ?, label = ?, http_base_url = ?, ws_base_url = ?, provider_kind = ?,
               environment_public_key = ?, environment_credential_hash = ?,
               relay_issuer = COALESCE(?, relay_issuer), updated_at = ?
           WHERE environment_id = ?`,
        )
        .run(
          ownerId,
          label,
          httpBaseUrl,
          wsBaseUrl,
          providerKind,
          environmentPublicKey,
          credentialHash,
          normalizedIssuer,
          now,
          environmentId,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO environment_links (
             environment_id, user_id, label, http_base_url, ws_base_url, provider_kind,
             environment_public_key, environment_credential_hash, relay_issuer, last_seen_at, linked_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          environmentId,
          ownerId,
          label,
          httpBaseUrl,
          wsBaseUrl,
          providerKind,
          environmentPublicKey,
          credentialHash,
          normalizedIssuer,
          now,
          now,
          now,
        );
    }
    return { ok: true, environmentCredential };
  }

  getEnvironmentLinkById(environmentId) {
    const row = this.db
      .prepare(
        `SELECT environment_id, user_id, label, http_base_url, ws_base_url, provider_kind,
                environment_public_key, environment_credential_hash, relay_issuer,
                hold_webhooks_while_offline, live_activities_enabled,
                last_seen_at, online_since, offline_since, linked_at, updated_at
         FROM environment_links WHERE environment_id = ?`,
      )
      .get(environmentId);
    if (!row) return null;
    return {
      environmentId: row.environment_id,
      userId: row.user_id,
      label: row.label,
      httpBaseUrl: row.http_base_url,
      wsBaseUrl: row.ws_base_url,
      providerKind: row.provider_kind,
      environmentPublicKey: row.environment_public_key,
      environmentCredentialHash: row.environment_credential_hash,
      relayIssuer: row.relay_issuer || null,
      holdWebhooksWhileOffline: row.hold_webhooks_while_offline === 1,
      liveActivitiesEnabled: row.live_activities_enabled === 1,
      lastSeenAt: row.last_seen_at || null,
      onlineSince: row.online_since || null,
      offlineSince: row.offline_since || null,
      linkedAt: row.linked_at,
      updatedAt: row.updated_at,
    };
  }

  markEnvironmentOnline(
    environmentId,
    seenAt = new Date(this.now()).toISOString(),
    { resetOnlineSince = false } = {},
  ) {
    if (resetOnlineSince) {
      this.db
        .prepare(
          `UPDATE environment_links
           SET last_seen_at = ?, online_since = ?, offline_since = NULL
           WHERE environment_id = ?`,
        )
        .run(seenAt, seenAt, environmentId);
      return;
    }
    this.db
      .prepare(
        `UPDATE environment_links
         SET last_seen_at = ?, online_since = COALESCE(online_since, ?), offline_since = NULL
         WHERE environment_id = ?`,
      )
      .run(seenAt, seenAt, environmentId);
  }

  markEnvironmentOffline(
    environmentId,
    at = new Date(this.now()).toISOString(),
    { updateLastSeen = false } = {},
  ) {
    if (updateLastSeen) {
      this.db
        .prepare(
          `UPDATE environment_links
           SET last_seen_at = ?, online_since = NULL, offline_since = COALESCE(offline_since, ?)
           WHERE environment_id = ?`,
        )
        .run(at, at, environmentId);
      return;
    }
    this.db
      .prepare(
        `UPDATE environment_links
         SET online_since = NULL, offline_since = COALESCE(offline_since, ?)
         WHERE environment_id = ?`,
      )
      .run(at, environmentId);
  }

  authenticateEnvironment(bearerToken) {
    const hash = sha256Hex(String(bearerToken));
    const row = this.db
      .prepare(
        `SELECT environment_id, user_id, environment_public_key
         FROM environment_links WHERE environment_credential_hash = ?`,
      )
      .get(hash);
    if (!row) return null;
    return {
      environmentId: row.environment_id,
      userId: row.user_id,
      environmentPublicKey: row.environment_public_key,
    };
  }

  listAllEnvironmentsForRelay() {
    return this.db
      .prepare(
        `SELECT environment_id, label, http_base_url, ws_base_url, provider_kind,
                last_seen_at, online_since, offline_since, linked_at
         FROM environment_links ORDER BY linked_at DESC`,
      )
      .all()
      .map((row) => ({
        environmentId: row.environment_id,
        label: row.label,
        endpoint: {
          httpBaseUrl: row.http_base_url,
          wsBaseUrl: row.ws_base_url,
          providerKind: row.provider_kind,
        },
        linkedAt: row.linked_at,
        lastSeenAt: row.last_seen_at || null,
        onlineSince: row.online_since || null,
        offlineSince: row.offline_since || null,
      }));
  }

  listEnvironmentsForUser() {
    return this.listAllEnvironmentsForRelay();
  }

  listAllEnvironments() {
    return this.db
      .prepare(
        `SELECT environment_id, label, http_base_url, provider_kind, linked_at
         FROM environment_links ORDER BY linked_at DESC`,
      )
      .all();
  }

  listEnvironmentsDetailed() {
    return this.db
      .prepare(
        `SELECT environment_id, label, http_base_url, ws_base_url,
                provider_kind, linked_at, updated_at,
                last_seen_at, online_since, offline_since,
                hold_webhooks_while_offline, live_activities_enabled
         FROM environment_links
         ORDER BY linked_at DESC`,
      )
      .all()
      .map((row) => ({
        environmentId: row.environment_id,
        label: row.label,
        httpBaseUrl: row.http_base_url,
        wsBaseUrl: row.ws_base_url,
        providerKind: row.provider_kind,
        linkedAt: row.linked_at,
        updatedAt: row.updated_at,
        lastSeenAt: row.last_seen_at || null,
        onlineSince: row.online_since || null,
        offlineSince: row.offline_since || null,
        holdWebhooksWhileOffline: row.hold_webhooks_while_offline === 1,
        liveActivitiesEnabled: row.live_activities_enabled === 1,
      }));
  }

  deleteEnvironmentLinkById(environmentId) {
    const result = this.db
      .prepare("DELETE FROM environment_links WHERE environment_id = ?")
      .run(environmentId);
    return result.changes > 0;
  }

  deleteEnvironmentLink({ environmentId }) {
    return this.deleteEnvironmentLinkById(environmentId);
  }

  updateEnvironmentPreferences({ environmentId, holdWebhooksWhileOffline, liveActivitiesEnabled }) {
    if (holdWebhooksWhileOffline !== undefined) {
      this.db
        .prepare(
          "UPDATE environment_links SET hold_webhooks_while_offline = ? WHERE environment_id = ?",
        )
        .run(holdWebhooksWhileOffline ? 1 : 0, environmentId);
    }
    if (liveActivitiesEnabled !== undefined) {
      this.db
        .prepare(
          "UPDATE environment_links SET live_activities_enabled = ? WHERE environment_id = ?",
        )
        .run(liveActivitiesEnabled ? 1 : 0, environmentId);
    }
  }

  upsertMobileDevice(device, userId = null) {
    const ownerId = userId || this.getOrCreateWorkspaceId();
    const now = new Date().toISOString();
    const notifications = {
      enabled: Boolean(device.preferences?.notificationsEnabled),
      notifyOnApproval: Boolean(device.preferences?.notifyOnApproval),
      notifyOnInput: Boolean(device.preferences?.notifyOnInput),
      notifyOnCompletion: Boolean(device.preferences?.notifyOnCompletion),
      notifyOnFailure: Boolean(device.preferences?.notifyOnFailure),
    };
    const liveActivities = {
      enabled: Boolean(device.preferences?.liveActivitiesEnabled),
    };
    // Avoid duplicates when migrating legacy multi-user mobile_devices rows
    this.db
      .prepare("DELETE FROM mobile_devices WHERE device_id = ? AND user_id != ?")
      .run(device.deviceId, ownerId);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO mobile_devices (
           device_id, user_id, label, platform, ios_major_version, android_api_level,
           app_version, notifications_json, live_activities_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        device.deviceId,
        ownerId,
        device.label,
        device.platform,
        device.iosMajorVersion ?? null,
        device.androidApiLevel ?? null,
        device.appVersion ?? null,
        JSON.stringify(notifications),
        JSON.stringify(liveActivities),
        now,
      );
  }

  listMobileDevices() {
    return this.db
      .prepare(
        `SELECT device_id, label, platform, ios_major_version, android_api_level,
                app_version, notifications_json, live_activities_json, updated_at
         FROM mobile_devices ORDER BY updated_at DESC`,
      )
      .all()
      .map((row) => ({
        deviceId: row.device_id,
        label: row.label,
        platform: row.platform,
        iosMajorVersion: row.ios_major_version,
        ...(row.android_api_level === null ? {} : { androidApiLevel: row.android_api_level }),
        appVersion: row.app_version,
        notifications: JSON.parse(row.notifications_json),
        liveActivities: JSON.parse(row.live_activities_json),
        updatedAt: row.updated_at,
      }));
  }

  listMobileDevicesDetailed() {
    return this.db
      .prepare(
        `SELECT device_id, label, platform,
                ios_major_version, android_api_level, app_version, updated_at
         FROM mobile_devices
         ORDER BY updated_at DESC`,
      )
      .all()
      .map((row) => ({
        deviceId: row.device_id,
        label: row.label,
        platform: row.platform,
        iosMajorVersion: row.ios_major_version,
        androidApiLevel: row.android_api_level,
        appVersion: row.app_version,
        updatedAt: row.updated_at,
      }));
  }

  deleteMobileDeviceById(deviceId) {
    const result = this.db.prepare("DELETE FROM mobile_devices WHERE device_id = ?").run(deviceId);
    return result.changes > 0;
  }

  appendAuditLog({ category, event, outcome = "ok", ip = null, target = null, detail = null }) {
    const createdAt = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO audit_logs (created_at, category, event, outcome, user_id, username, ip, target, detail)
         VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
      )
      .run(
        createdAt,
        String(category),
        String(event),
        String(outcome),
        ip ? String(ip) : null,
        target ? String(target) : null,
        detail ? String(detail) : null,
      );
    const insertedId = Number(res.lastInsertRowid || 0);
    if (insertedId > 5000 && insertedId % 100 === 0) {
      this.db.prepare("DELETE FROM audit_logs WHERE id <= ?").run(insertedId - 5000);
    }
    return {
      id: insertedId,
      createdAt,
      category,
      event,
      outcome,
      ip,
      target,
      detail,
    };
  }

  queryAuditLogs({ category = null, outcome = null, q = null, limit = 50, offset = 0 } = {}) {
    const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const conditions = [];
    const params = [];
    if (category && category !== "all") {
      conditions.push("category = ?");
      params.push(String(category));
    }
    if (outcome && outcome !== "all") {
      conditions.push("outcome = ?");
      params.push(String(outcome));
    }
    const trimmedQuery = q ? String(q).trim() : "";
    if (trimmedQuery) {
      const pattern = `%${escapeLikePattern(trimmedQuery.toLowerCase())}%`;
      conditions.push(
        `(LOWER(COALESCE(ip, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(target, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(detail, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(event, '')) LIKE ? ESCAPE '\\')`,
      );
      params.push(pattern, pattern, pattern, pattern);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM audit_logs ${where}`)
      .get(...params);
    const rows = this.db
      .prepare(
        `SELECT id, created_at, category, event, outcome, ip, target, detail
         FROM audit_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, safeLimit, safeOffset)
      .map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        category: row.category,
        event: row.event,
        outcome: row.outcome,
        ip: row.ip,
        target: row.target,
        detail: row.detail,
      }));
    return {
      total: Number(countRow?.total || 0),
      limit: safeLimit,
      offset: safeOffset,
      logs: rows,
    };
  }

  listAuditLogs({ category = null, outcome = null, q = null, limit = 50, offset = 0 } = {}) {
    return this.queryAuditLogs({ category, outcome, q, limit, offset }).logs;
  }

  getOverviewStats() {
    const nowSec = Math.floor(Date.now() / 1000);
    const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const downloadsTotal = Number(
      this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM audit_logs WHERE category = 'download' AND event = 'file' AND outcome = 'ok'",
        )
        .get()?.count || 0,
    );
    const downloads24h = Number(
      this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM audit_logs WHERE category = 'download' AND event = 'file' AND outcome = 'ok' AND created_at >= ?",
        )
        .get(since24h)?.count || 0,
    );

    return {
      environments: Number(
        this.db.prepare("SELECT COUNT(*) AS count FROM environment_links").get()?.count || 0,
      ),
      devices: Number(
        this.db.prepare("SELECT COUNT(*) AS count FROM mobile_devices").get()?.count || 0,
      ),
      activeSessions: Number(
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM refresh_tokens WHERE revoked_at IS NULL AND expires_at > ?",
          )
          .get(nowSec)?.count || 0,
      ),
      authFailures24h: Number(
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM audit_logs WHERE category = 'auth' AND outcome = 'fail' AND created_at >= ?",
          )
          .get(since24h)?.count || 0,
      ),
      connections24h: Number(
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM audit_logs WHERE category = 'connect' AND outcome = 'ok' AND created_at >= ?",
          )
          .get(since24h)?.count || 0,
      ),
      downloadsTotal,
      downloads24h,
    };
  }

  getReleaseDownloadStats() {
    const rows = this.db
      .prepare(
        `SELECT target, detail, created_at
         FROM audit_logs
         WHERE category = 'download' AND event = 'file' AND outcome = 'ok'
         ORDER BY id ASC`,
      )
      .all();
    const stats = Object.create(null);
    for (const row of rows) {
      const detailStr = row.detail ? String(row.detail) : "";
      const fileMatch = /(?:^|\s)file=([^\s]+)/u.exec(detailStr);
      const resolvedName = fileMatch ? fileMatch[1] : null;
      const key = resolvedName || row.target;
      if (!key) continue;
      if (!stats[key]) {
        stats[key] = { downloads: 0, lastDownloadedAt: null };
      }
      stats[key].downloads += 1;
      stats[key].lastDownloadedAt = row.created_at;
    }
    return stats;
  }

  getAuthLockout(ip, { nowMs } = {}) {
    const key = String(ip || "unknown").trim() || "unknown";
    const now = nowMs ?? this.now();
    const row = this.db
      .prepare("SELECT failed_attempts, locked_until FROM auth_lockouts WHERE ip = ?")
      .get(key);
    if (!row) {
      return { locked: false, failedAttempts: 0, lockedUntil: null, retryAfterSeconds: 0 };
    }
    if (row.locked_until !== null) {
      if (row.locked_until > now) {
        return {
          locked: true,
          failedAttempts: Number(row.failed_attempts) || 0,
          lockedUntil: new Date(row.locked_until).toISOString(),
          retryAfterSeconds: Math.max(1, Math.ceil((row.locked_until - now) / 1000)),
        };
      }
      this.db.prepare("DELETE FROM auth_lockouts WHERE ip = ?").run(key);
      return { locked: false, failedAttempts: 0, lockedUntil: null, retryAfterSeconds: 0 };
    }
    return {
      locked: false,
      failedAttempts: Number(row.failed_attempts) || 0,
      lockedUntil: null,
      retryAfterSeconds: 0,
    };
  }

  recordAuthFailure(ip, { maxFailures = 5, lockoutSeconds = 1800, nowMs } = {}) {
    const key = String(ip || "unknown").trim() || "unknown";
    const now = nowMs ?? this.now();
    const row = this.db
      .prepare("SELECT failed_attempts, locked_until FROM auth_lockouts WHERE ip = ?")
      .get(key);
    if (row && row.locked_until !== null && row.locked_until > now) {
      return {
        locked: true,
        failedAttempts: Number(row.failed_attempts) || 0,
        remainingAttempts: 0,
        lockedUntil: new Date(row.locked_until).toISOString(),
        retryAfterSeconds: Math.max(1, Math.ceil((row.locked_until - now) / 1000)),
      };
    }
    const prevFailures = row && row.locked_until === null ? Number(row.failed_attempts) || 0 : 0;
    const nextFailures = prevFailures + 1;
    const updatedAt = new Date(now).toISOString();
    if (nextFailures >= maxFailures) {
      const lockedUntilMs = now + lockoutSeconds * 1000;
      this.db
        .prepare(
          `INSERT OR REPLACE INTO auth_lockouts (ip, failed_attempts, locked_until, updated_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(key, nextFailures, lockedUntilMs, updatedAt);
      return {
        locked: true,
        failedAttempts: nextFailures,
        remainingAttempts: 0,
        lockedUntil: new Date(lockedUntilMs).toISOString(),
        retryAfterSeconds: lockoutSeconds,
      };
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO auth_lockouts (ip, failed_attempts, locked_until, updated_at)
         VALUES (?, ?, NULL, ?)`,
      )
      .run(key, nextFailures, updatedAt);
    return {
      locked: false,
      failedAttempts: nextFailures,
      remainingAttempts: maxFailures - nextFailures,
      lockedUntil: null,
      retryAfterSeconds: 0,
    };
  }

  clearAuthLockout(ip) {
    const key = String(ip || "unknown").trim() || "unknown";
    this.db.prepare("DELETE FROM auth_lockouts WHERE ip = ?").run(key);
  }
}
