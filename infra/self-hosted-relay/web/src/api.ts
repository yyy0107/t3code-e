import type {
  AuthUser,
  DeviceItem,
  EnvironmentItem,
  LogCategory,
  LogOutcome,
  LogsResponse,
  OverviewResponse,
  ProbeResult,
  ReleasesResponse,
  SessionItem,
  StoredSession,
} from "./types";

const SESSION_STORAGE_KEY = "t3-relay-admin-session";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let cachedSession: StoredSession | null = null;
let refreshPromise: Promise<StoredSession | null> | null = null;
const sessionExpiredListeners = new Set<() => void>();

export function onSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function notifySessionExpired() {
  for (const listener of sessionExpiredListeners) {
    listener();
  }
}

export function loadStoredSession(): StoredSession | null {
  if (cachedSession) return cachedSession;
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (
      parsed &&
      typeof parsed.accessToken === "string" &&
      typeof parsed.refreshToken === "string" &&
      parsed.user &&
      typeof parsed.user.id === "string"
    ) {
      cachedSession = parsed as StoredSession;
      return cachedSession;
    }
  } catch {
    // ignore corrupted storage
  }
  return null;
}

export function saveStoredSession(session: StoredSession | null): void {
  cachedSession = session;
  try {
    if (session) {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  let message = `HTTP ${res.status}`;
  let code: string | undefined;
  try {
    const text = await res.text();
    if (text) {
      try {
        const data = JSON.parse(text) as {
          error?: string;
          message?: string;
          code?: string;
        };
        message = data.message || data.error || message;
        code = data.code;
      } catch {
        message = text.slice(0, 200);
      }
    }
  } catch {
    // ignore read error
  }
  return new ApiError(message, res.status, code);
}

async function tryRefreshSession(): Promise<StoredSession | null> {
  const current = loadStoredSession();
  if (!current?.refreshToken) {
    saveStoredSession(null);
    return null;
  }
  if (refreshPromise) {
    return refreshPromise;
  }
  refreshPromise = (async () => {
    try {
      const res = await fetch("/v1/self-auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
      if (!res.ok) {
        saveStoredSession(null);
        return null;
      }
      const data = (await res.json()) as StoredSession;
      if (!data.accessToken || !data.refreshToken || !data.user) {
        saveStoredSession(null);
        return null;
      }
      saveStoredSession(data);
      return data;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function authedFetch(
  path: string,
  init: RequestInit = {},
  retryOn401 = true,
): Promise<Response> {
  const session = loadStoredSession();
  const headers = new Headers(init.headers);
  if (session?.accessToken) {
    headers.set("Authorization", `Bearer ${session.accessToken}`);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, { ...init, headers });

  if (res.status === 401 && retryOn401) {
    const refreshed = await tryRefreshSession();
    if (refreshed?.accessToken) {
      headers.set("Authorization", `Bearer ${refreshed.accessToken}`);
      const retryRes = await fetch(path, { ...init, headers });
      if (retryRes.status === 401) {
        saveStoredSession(null);
        notifySessionExpired();
      }
      return retryRes;
    }
    saveStoredSession(null);
    notifySessionExpired();
  }

  return res;
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await authedFetch(path, init);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as T;
}

export const api = {
  async login(token: string): Promise<StoredSession> {
    const res = await fetch("/v1/self-auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        deviceLabel: "Relay Admin Console",
      }),
    });
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    const data = (await res.json()) as StoredSession;
    saveStoredSession(data);
    return data;
  },

  async logout(): Promise<void> {
    const current = loadStoredSession();
    saveStoredSession(null);
    if (!current?.refreshToken) return;
    try {
      await fetch("/v1/self-auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
    } catch {
      // ignore network error on logout
    }
  },

  async getMe(): Promise<{ user: AuthUser }> {
    const data = await requestJson<{ user: AuthUser }>("/v1/self-auth/me");
    const current = loadStoredSession();
    if (current) {
      saveStoredSession({ ...current, user: data.user });
    }
    return data;
  },

  async changeToken(
    currentToken: string,
    newToken: string,
  ): Promise<{ ok: true }> {
    const res = await requestJson<{ ok: true }>("/admin/api/token", {
      method: "POST",
      body: JSON.stringify({ currentToken, newToken }),
    });
    // Refresh this console's session with the new token since old refresh tokens were revoked
    try {
      await api.login(newToken);
    } catch {
      // ignore; user can re-sign in if needed
    }
    return res;
  },

  getOverview(): Promise<OverviewResponse> {
    return requestJson("/admin/api/overview");
  },

  getEnvironments(): Promise<{ environments: EnvironmentItem[] }> {
    return requestJson("/admin/api/environments");
  },

  probeEnvironment(environmentId: string): Promise<ProbeResult> {
    return requestJson(
      `/admin/api/environments/${encodeURIComponent(environmentId)}/probe`,
      { method: "POST" },
    );
  },

  deleteEnvironment(environmentId: string): Promise<{ ok: true }> {
    return requestJson(
      `/admin/api/environments/${encodeURIComponent(environmentId)}`,
      { method: "DELETE" },
    );
  },

  getDevices(): Promise<{ devices: DeviceItem[] }> {
    return requestJson("/admin/api/devices");
  },

  deleteDevice(deviceId: string): Promise<{ ok: true }> {
    return requestJson(
      `/admin/api/devices/${encodeURIComponent(deviceId)}`,
      { method: "DELETE" },
    );
  },

  getSessions(): Promise<{ sessions: SessionItem[] }> {
    return requestJson("/admin/api/sessions");
  },

  deleteSession(sessionId: string): Promise<{ ok: true }> {
    return requestJson(
      `/admin/api/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    );
  },

  getLogs(params: {
    category?: LogCategory;
    outcome?: LogOutcome;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<LogsResponse> {
    const qs = new URLSearchParams();
    qs.set("category", params.category ?? "all");
    qs.set("outcome", params.outcome ?? "all");
    if (params.q?.trim()) qs.set("q", params.q.trim());
    qs.set("limit", String(params.limit ?? 50));
    qs.set("offset", String(params.offset ?? 0));
    return requestJson(`/admin/api/logs?${qs.toString()}`);
  },

  async exportLogs(params: {
    format: "csv" | "json";
    category?: LogCategory;
    outcome?: LogOutcome;
    q?: string;
    limit?: number;
  }): Promise<void> {
    const qs = new URLSearchParams();
    qs.set("format", params.format);
    qs.set("category", params.category ?? "all");
    qs.set("outcome", params.outcome ?? "all");
    if (params.q?.trim()) qs.set("q", params.q.trim());
    qs.set("limit", String(params.limit ?? 1000));

    const res = await authedFetch(`/admin/api/logs/export?${qs.toString()}`);
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const blob = await res.blob();
    const disposition = res.headers.get("content-disposition");
    const match = disposition?.match(/filename="?([^"]+)"?/i);
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const fallbackName = `relay-audit-logs-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.${params.format}`;
    const filename = match?.[1] || fallbackName;

    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  },

  getReleases(): Promise<ReleasesResponse> {
    return requestJson("/admin/api/releases");
  },

  createReleaseDownloadToken(
    fileName: string,
    ttlSeconds = 3600,
  ): Promise<{ token: string; file: string; expiresAt: string; expiresIn: number }> {
    return requestJson("/admin/api/releases/download-token", {
      method: "POST",
      body: JSON.stringify({ fileName, ttlSeconds }),
    });
  },

  deleteRelease(fileName: string): Promise<{ ok: true; deleted: string[] }> {
    return requestJson(`/admin/api/releases/${encodeURIComponent(fileName)}`, {
      method: "DELETE",
    });
  },
};
