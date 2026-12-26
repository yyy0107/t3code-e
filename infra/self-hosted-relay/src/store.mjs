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

export class RelayStore {
  constructor(dbPath) {
    if (dbPath !== ":memory:") {
      NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    }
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

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        device_label TEXT,
        expires_at INTEGER NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS link_challenges (
        challenge TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        consumed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS environment_links (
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

      CREATE TABLE IF NOT EXISTS mobile_devices (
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
    `);
  }

  close() {
    this.db.close();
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

  createUser({ username, password, displayName }) {
    const normalized = String(username).trim();
    if (!normalized) throw new Error("Username is required");
    if (!password || String(password).length < 6) {
      throw new Error("Password must be at least 6 characters");
    }
    const now = new Date().toISOString();
    const id = `usr_${NodeCrypto.randomUUID().replace(/-/g, "")}`;
    const label = (displayName && String(displayName).trim()) || normalized;
    const passwordHash = hashPassword(String(password));
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, normalized, label, passwordHash, now, now);
    return { id, username: normalized, displayName: label, createdAt: now };
  }

  ensureUser({ username, password, displayName }) {
    const existing = this.getUserByUsername(username);
    if (existing) return existing;
    return this.createUser({ username, password, displayName });
  }

  getUserByUsername(username) {
    const row = this.db
      .prepare(
        `SELECT id, username, display_name, password_hash, disabled, created_at, updated_at
         FROM users WHERE username = ?`,
      )
      .get(String(username).trim());
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      disabled: row.disabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getUserById(userId) {
    const row = this.db
      .prepare(
        `SELECT id, username, display_name, disabled, created_at, updated_at
         FROM users WHERE id = ?`,
      )
      .get(userId);
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      disabled: row.disabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listUsers() {
    return this.db
      .prepare(
        `SELECT id, username, display_name, disabled, created_at, updated_at
         FROM users ORDER BY created_at ASC`,
      )
      .all()
      .map((row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        disabled: row.disabled === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
  }

  authenticateUser(username, password) {
    const user = this.getUserByUsername(username);
    if (!user || user.disabled) return null;
    if (!verifyPassword(String(password), user.passwordHash)) return null;
    return { id: user.id, username: user.username, displayName: user.displayName };
  }

  updatePassword(username, newPassword) {
    if (!newPassword || String(newPassword).length < 6) {
      throw new Error("Password must be at least 6 characters");
    }
    const user = this.getUserByUsername(username);
    if (!user) throw new Error(`User not found: ${username}`);
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
      .run(hashPassword(String(newPassword)), now, user.id);
    this.revokeAllRefreshTokensForUser(user.id);
    return true;
  }

  deleteUser(username) {
    const result = this.db
      .prepare("DELETE FROM users WHERE username = ?")
      .run(String(username).trim());
    return result.changes > 0;
  }

  createRefreshToken({ userId, deviceLabel = null, ttlSeconds = 30 * 24 * 3600 }) {
    const rawToken = `t3rt_${randomToken(36)}`;
    const tokenHash = sha256Hex(rawToken);
    const id = `rt_${NodeCrypto.randomUUID().replace(/-/g, "")}`;
    const now = new Date().toISOString();
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
    this.db
      .prepare(
        `INSERT INTO refresh_tokens (id, user_id, token_hash, device_label, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, userId, tokenHash, deviceLabel, expiresAt, now);
    return { rawToken, expiresAt };
  }

  consumeAndRotateRefreshToken(rawToken, ttlSeconds = 30 * 24 * 3600) {
    const tokenHash = sha256Hex(String(rawToken));
    const row = this.db
      .prepare(
        `SELECT id, user_id, device_label, expires_at, revoked_at
         FROM refresh_tokens WHERE token_hash = ?`,
      )
      .get(tokenHash);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!row || row.revoked_at !== null || row.expires_at < nowSec) {
      return null;
    }
    const user = this.getUserById(row.user_id);
    if (!user || user.disabled) return null;
    const nowIso = new Date().toISOString();
    this.db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?").run(nowIso, row.id);
    const next = this.createRefreshToken({
      userId: user.id,
      deviceLabel: row.device_label,
      ttlSeconds,
    });
    return {
      user: { id: user.id, username: user.username, displayName: user.displayName },
      refreshToken: next.rawToken,
      refreshExpiresAt: next.expiresAt,
    };
  }

  revokeRefreshToken(rawToken) {
    const tokenHash = sha256Hex(String(rawToken));
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
      )
      .run(nowIso, tokenHash);
  }

  revokeAllRefreshTokensForUser(userId) {
    const nowIso = new Date().toISOString();
    this.db
      .prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
      .run(nowIso, userId);
  }

  createLinkChallenge({ challenge, userId, ttlSeconds = 300 }) {
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
    this.db
      .prepare(`INSERT INTO link_challenges (challenge, user_id, expires_at) VALUES (?, ?, ?)`)
      .run(challenge, userId, expiresAt);
    return { challenge, expiresAt: new Date(expiresAt * 1000).toISOString() };
  }

  consumeLinkChallenge({ challenge, userId }) {
    const row = this.db
      .prepare(
        `SELECT challenge, user_id, expires_at, consumed_at
         FROM link_challenges WHERE challenge = ?`,
      )
      .get(challenge);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!row || row.user_id !== userId || row.consumed_at !== null) {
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
    userId,
    label,
    httpBaseUrl,
    wsBaseUrl,
    providerKind,
    environmentPublicKey,
  }) {
    const existing = this.getEnvironmentLinkById(environmentId);
    if (existing && existing.userId !== userId) {
      return { ok: false, reason: "environment_key_mismatch" };
    }
    const environmentCredential = `t3env_${randomToken(32)}`;
    const credentialHash = sha256Hex(environmentCredential);
    const now = new Date().toISOString();
    if (existing) {
      this.db
        .prepare(
          `UPDATE environment_links
           SET label = ?, http_base_url = ?, ws_base_url = ?, provider_kind = ?,
               environment_public_key = ?, environment_credential_hash = ?, updated_at = ?
           WHERE environment_id = ?`,
        )
        .run(
          label,
          httpBaseUrl,
          wsBaseUrl,
          providerKind,
          environmentPublicKey,
          credentialHash,
          now,
          environmentId,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO environment_links (
             environment_id, user_id, label, http_base_url, ws_base_url, provider_kind,
             environment_public_key, environment_credential_hash, linked_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          environmentId,
          userId,
          label,
          httpBaseUrl,
          wsBaseUrl,
          providerKind,
          environmentPublicKey,
          credentialHash,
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
                environment_public_key, environment_credential_hash,
                hold_webhooks_while_offline, live_activities_enabled, linked_at, updated_at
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
      holdWebhooksWhileOffline: row.hold_webhooks_while_offline === 1,
      liveActivitiesEnabled: row.live_activities_enabled === 1,
      linkedAt: row.linked_at,
      updatedAt: row.updated_at,
    };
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

  listEnvironmentsForUser(userId) {
    return this.db
      .prepare(
        `SELECT environment_id, label, http_base_url, ws_base_url, provider_kind, linked_at
         FROM environment_links WHERE user_id = ? ORDER BY linked_at DESC`,
      )
      .all(userId)
      .map((row) => ({
        environmentId: row.environment_id,
        label: row.label,
        endpoint: {
          httpBaseUrl: row.http_base_url,
          wsBaseUrl: row.ws_base_url,
          providerKind: row.provider_kind,
        },
        linkedAt: row.linked_at,
      }));
  }

  listAllEnvironments() {
    return this.db
      .prepare(
        `SELECT e.environment_id, e.label, e.http_base_url, e.provider_kind, e.linked_at, u.username
         FROM environment_links e JOIN users u ON u.id = e.user_id ORDER BY e.linked_at DESC`,
      )
      .all();
  }

  deleteEnvironmentLink({ environmentId, userId }) {
    const result = this.db
      .prepare("DELETE FROM environment_links WHERE environment_id = ? AND user_id = ?")
      .run(environmentId, userId);
    return result.changes > 0;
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

  upsertMobileDevice(userId, device) {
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
    this.db
      .prepare(
        `INSERT OR REPLACE INTO mobile_devices (
           device_id, user_id, label, platform, ios_major_version, android_api_level,
           app_version, notifications_json, live_activities_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        device.deviceId,
        userId,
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

  listMobileDevices(userId) {
    return this.db
      .prepare(
        `SELECT device_id, label, platform, ios_major_version, android_api_level,
                app_version, notifications_json, live_activities_json, updated_at
         FROM mobile_devices WHERE user_id = ? ORDER BY updated_at DESC`,
      )
      .all(userId)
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

  deleteMobileDevice(userId, deviceId) {
    this.db
      .prepare("DELETE FROM mobile_devices WHERE user_id = ? AND device_id = ?")
      .run(userId, deviceId);
  }

  appendAuditLog({
    category,
    event,
    outcome = "ok",
    userId = null,
    username = null,
    ip = null,
    target = null,
    detail = null,
  }) {
    const createdAt = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO audit_logs (created_at, category, event, outcome, user_id, username, ip, target, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        createdAt,
        String(category),
        String(event),
        String(outcome),
        userId ? String(userId) : null,
        username ? String(username) : null,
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
      userId,
      username,
      ip,
      target,
      detail,
    };
  }

  listAuditLogs({ category = null, userId = null, limit = 50 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 50));
    const conditions = [];
    const params = [];
    if (category && category !== "all") {
      conditions.push("category = ?");
      params.push(String(category));
    }
    if (userId) {
      conditions.push("user_id = ?");
      params.push(String(userId));
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    params.push(safeLimit);
    return this.db
      .prepare(
        `SELECT id, created_at, category, event, outcome, user_id, username, ip, target, detail
         FROM audit_logs ${where} ORDER BY id DESC LIMIT ?`,
      )
      .all(...params)
      .map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        category: row.category,
        event: row.event,
        outcome: row.outcome,
        userId: row.user_id,
        username: row.username,
        ip: row.ip,
        target: row.target,
        detail: row.detail,
      }));
  }
}
