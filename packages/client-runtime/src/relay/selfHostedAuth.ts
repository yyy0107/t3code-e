import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

export interface SelfHostedAuthUser {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
}

export interface SelfHostedAuthSession {
  readonly relayUrl: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
  readonly user: SelfHostedAuthUser;
}

export interface SelfHostedAuthSnapshot {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean;
  readonly relayUrl: string | null;
  readonly session: SelfHostedAuthSession | null;
  readonly user: SelfHostedAuthUser | null;
}

/**
 * Normalizes user-entered self-hosted relay addresses.
 * Accepts full origins (`http://47.100.0.130:8787`, `https://relay.example.com`) as well as
 * bare `ip[:port]` / `localhost[:port]` (defaults to `http://`) and bare domains (defaults to `https://`).
 */
export function normalizeSelfHostedRelayInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u.test(trimmed)) {
    return normalizeSecureRelayUrl(trimmed);
  }
  return (
    normalizeSecureRelayUrl(`http://${trimmed}`) ?? normalizeSecureRelayUrl(`https://${trimmed}`)
  );
}

export function formatSelfHostedRelayHost(relayUrl: string): string {
  try {
    return new URL(relayUrl).host || relayUrl;
  } catch {
    return relayUrl;
  }
}

export interface SelfHostedAuthStorage {
  readonly read: () => Promise<string | null> | string | null;
  readonly write: (value: string) => Promise<void> | void;
  readonly remove: () => Promise<void> | void;
}

interface SelfHostedAuthResponse {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: string;
  readonly user?: Partial<SelfHostedAuthUser> | null;
}

function normalizeResponseUser(
  relayUrl: string,
  user?: Partial<SelfHostedAuthUser> | null,
): SelfHostedAuthUser {
  const host = formatSelfHostedRelayHost(relayUrl);
  return {
    id: typeof user?.id === "string" && user.id.length > 0 ? user.id : "shared",
    username: typeof user?.username === "string" && user.username.length > 0 ? user.username : host,
    displayName:
      typeof user?.displayName === "string" && user.displayName.length > 0
        ? user.displayName
        : host,
  };
}

const REFRESH_EARLY_MS = 5 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseSession(raw: string | null): SelfHostedAuthSession | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.user)) return null;
    const relayUrl =
      typeof parsed.relayUrl === "string" ? normalizeSecureRelayUrl(parsed.relayUrl) : null;
    if (
      !relayUrl ||
      typeof parsed.accessToken !== "string" ||
      typeof parsed.refreshToken !== "string" ||
      typeof parsed.expiresAt !== "string" ||
      typeof parsed.user.id !== "string" ||
      typeof parsed.user.username !== "string" ||
      typeof parsed.user.displayName !== "string"
    ) {
      return null;
    }
    return {
      relayUrl,
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: parsed.expiresAt,
      user: {
        id: parsed.user.id,
        username: parsed.user.username,
        displayName: parsed.user.displayName,
      },
    };
  } catch {
    return null;
  }
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (isRecord(data) && typeof data.message === "string" && data.message.trim().length > 0) {
      return data.message;
    }
  } catch {
    // Ignore non-JSON error payloads.
  }
  return fallback;
}

export async function loginSelfHostedAuth(input: {
  readonly relayUrl: string;
  readonly token: string;
  readonly deviceLabel?: string;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<SelfHostedAuthSession> {
  const relayUrl = normalizeSelfHostedRelayInput(input.relayUrl);
  if (!relayUrl) {
    throw new Error("Invalid relay server URL. Use https://<domain> or http://<ip>:<port>.");
  }
  const fetchImpl = input.fetch ?? globalThis.fetch;
  const response = await fetchImpl(`${relayUrl}/v1/self-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: input.token,
      ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, `Sign in failed (HTTP ${response.status}).`));
  }
  const body = (await response.json()) as SelfHostedAuthResponse;
  return {
    relayUrl,
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    expiresAt: body.expiresAt,
    user: normalizeResponseUser(relayUrl, body.user),
  };
}

export async function refreshSelfHostedAuth(input: {
  readonly relayUrl: string;
  readonly refreshToken: string;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<SelfHostedAuthSession | null> {
  const relayUrl = normalizeSecureRelayUrl(input.relayUrl);
  if (!relayUrl) return null;
  const fetchImpl = input.fetch ?? globalThis.fetch;
  const response = await fetchImpl(`${relayUrl}/v1/self-auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken: input.refreshToken }),
  });
  if (response.status === 401 || response.status === 403) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, `Refresh failed (HTTP ${response.status}).`));
  }
  const body = (await response.json()) as SelfHostedAuthResponse;
  return {
    relayUrl,
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    expiresAt: body.expiresAt,
    user: normalizeResponseUser(relayUrl, body.user),
  };
}

export async function logoutSelfHostedAuth(input: {
  readonly relayUrl: string;
  readonly refreshToken: string;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<void> {
  const relayUrl = normalizeSecureRelayUrl(input.relayUrl);
  if (!relayUrl) return;
  const fetchImpl = input.fetch ?? globalThis.fetch;
  try {
    await fetchImpl(`${relayUrl}/v1/self-auth/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: input.refreshToken }),
    });
  } catch {
    // Best-effort revocation; local session still clears.
  }
}

export async function changeSelfHostedToken(input: {
  readonly relayUrl: string;
  readonly accessToken: string;
  readonly currentToken: string;
  readonly newToken: string;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<void> {
  const relayUrl = normalizeSecureRelayUrl(input.relayUrl);
  if (!relayUrl) {
    throw new Error("Invalid relay server URL.");
  }
  const fetchImpl = input.fetch ?? globalThis.fetch;
  const response = await fetchImpl(`${relayUrl}/v1/self-auth/token`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      currentToken: input.currentToken,
      newToken: input.newToken,
    }),
  });
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, `Failed to update token (HTTP ${response.status}).`),
    );
  }
}

export interface SelfHostedAuthController {
  readonly getSnapshot: () => SelfHostedAuthSnapshot;
  readonly getRelayUrl: () => string | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly hydrate: () => Promise<SelfHostedAuthSnapshot>;
  readonly signIn: (input: {
    readonly relayUrl?: string;
    readonly token: string;
    readonly deviceLabel?: string;
  }) => Promise<SelfHostedAuthSession>;
  readonly signOut: () => Promise<void>;
  readonly changeToken: (input: {
    readonly currentToken: string;
    readonly newToken: string;
  }) => Promise<void>;
  readonly readAccessToken: () => Promise<string | null>;
}

export function createSelfHostedAuthController(options: {
  readonly defaultRelayUrl: string | null;
  readonly initialRelayUrl?: string | null;
  readonly storage: SelfHostedAuthStorage;
  readonly relayUrlStorage?: SelfHostedAuthStorage;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly onSessionChange?: (session: SelfHostedAuthSession | null) => void;
}): SelfHostedAuthController {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  const normalizedDefaultRelayUrl = options.defaultRelayUrl
    ? normalizeSelfHostedRelayInput(options.defaultRelayUrl)
    : null;
  let configuredRelayUrl =
    (options.initialRelayUrl ? normalizeSelfHostedRelayInput(options.initialRelayUrl) : null) ??
    normalizedDefaultRelayUrl;
  let snapshot: SelfHostedAuthSnapshot = {
    isLoaded: false,
    isSignedIn: false,
    relayUrl: configuredRelayUrl,
    session: null,
    user: null,
  };
  let hydratePromise: Promise<SelfHostedAuthSnapshot> | null = null;
  let refreshPromise: Promise<string | null> | null = null;

  const emit = (next: SelfHostedAuthSnapshot) => {
    const prevSession = snapshot.session;
    snapshot = next;
    if (
      prevSession?.user.id !== next.session?.user.id ||
      prevSession?.relayUrl !== next.session?.relayUrl ||
      (prevSession === null) !== (next.session === null)
    ) {
      options.onSessionChange?.(next.session);
    }
    for (const listener of listeners) {
      listener();
    }
  };

  const persist = async (session: SelfHostedAuthSession | null) => {
    if (session === null) {
      await options.storage.remove();
    } else {
      await options.storage.write(JSON.stringify(session));
    }
  };

  const persistRelayUrl = async (relayUrl: string | null) => {
    configuredRelayUrl = relayUrl ?? normalizedDefaultRelayUrl;
    if (!options.relayUrlStorage) return;
    if (relayUrl === null) {
      await options.relayUrlStorage.remove();
    } else {
      await options.relayUrlStorage.write(relayUrl);
    }
  };

  const hydrate = (): Promise<SelfHostedAuthSnapshot> => {
    if (hydratePromise) return hydratePromise;
    hydratePromise = Promise.resolve()
      .then(async () => {
        const [raw, rawRelayUrl] = await Promise.all([
          options.storage.read(),
          options.relayUrlStorage ? options.relayUrlStorage.read() : Promise.resolve(null),
        ]);
        const restored = parseSession(raw);
        const savedRelayUrl = rawRelayUrl ? normalizeSelfHostedRelayInput(rawRelayUrl) : null;
        configuredRelayUrl = restored?.relayUrl ?? savedRelayUrl ?? configuredRelayUrl;
        emit({
          isLoaded: true,
          isSignedIn: restored !== null,
          relayUrl: restored?.relayUrl ?? configuredRelayUrl,
          session: restored,
          user: restored?.user ?? null,
        });
        return snapshot;
      })
      .catch(() => {
        emit({
          isLoaded: true,
          isSignedIn: false,
          relayUrl: configuredRelayUrl,
          session: null,
          user: null,
        });
        return snapshot;
      });
    return hydratePromise;
  };

  const signIn: SelfHostedAuthController["signIn"] = async (input) => {
    const targetUrl = input.relayUrl ?? configuredRelayUrl ?? normalizedDefaultRelayUrl ?? "";
    const session = await loginSelfHostedAuth({
      relayUrl: targetUrl,
      token: input.token,
      ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {}),
      fetch: fetchImpl,
    });
    await Promise.all([persist(session), persistRelayUrl(session.relayUrl)]);
    emit({
      isLoaded: true,
      isSignedIn: true,
      relayUrl: session.relayUrl,
      session,
      user: session.user,
    });
    return session;
  };

  const signOut = async () => {
    const current = snapshot.session;
    await persist(null);
    emit({
      isLoaded: true,
      isSignedIn: false,
      relayUrl: configuredRelayUrl,
      session: null,
      user: null,
    });
    if (current) {
      await logoutSelfHostedAuth({
        relayUrl: current.relayUrl,
        refreshToken: current.refreshToken,
        fetch: fetchImpl,
      });
    }
  };

  const readStoredSession = async (): Promise<SelfHostedAuthSession | null> => {
    try {
      return parseSession(await options.storage.read());
    } catch {
      return null;
    }
  };

  const readAccessToken = async (): Promise<string | null> => {
    if (!snapshot.isLoaded) {
      await hydrate();
    }
    const current = snapshot.session;
    if (!current) return null;
    const expiresAtMs = Date.parse(current.expiresAt);
    if (Number.isFinite(expiresAtMs) && expiresAtMs - now() > REFRESH_EARLY_MS) {
      return current.accessToken;
    }
    if (!refreshPromise) {
      refreshPromise = (async () => {
        const stored = await readStoredSession();
        const sameAccountStored =
          stored !== null &&
          stored.relayUrl === current.relayUrl &&
          stored.user.id === current.user.id
            ? stored
            : null;
        if (sameAccountStored !== null && sameAccountStored.accessToken !== current.accessToken) {
          const storedExpiresAtMs = Date.parse(sameAccountStored.expiresAt);
          if (Number.isFinite(storedExpiresAtMs) && storedExpiresAtMs - now() > REFRESH_EARLY_MS) {
            emit({
              isLoaded: true,
              isSignedIn: true,
              relayUrl: sameAccountStored.relayUrl,
              session: sameAccountStored,
              user: sameAccountStored.user,
            });
            return sameAccountStored.accessToken;
          }
        }
        const source = sameAccountStored ?? current;
        const sourceExpiresAtMs = Date.parse(source.expiresAt);
        try {
          const next = await refreshSelfHostedAuth({
            relayUrl: source.relayUrl,
            refreshToken: source.refreshToken,
            fetch: fetchImpl,
          });
          if (next === null) {
            // Another window may have rotated the refresh token while our request was in flight.
            const latestStored = await readStoredSession();
            if (
              latestStored !== null &&
              latestStored.relayUrl === source.relayUrl &&
              latestStored.user.id === source.user.id &&
              latestStored.refreshToken !== source.refreshToken
            ) {
              emit({
                isLoaded: true,
                isSignedIn: true,
                relayUrl: latestStored.relayUrl,
                session: latestStored,
                user: latestStored.user,
              });
              return latestStored.accessToken;
            }
            await persist(null);
            emit({
              isLoaded: true,
              isSignedIn: false,
              relayUrl: configuredRelayUrl,
              session: null,
              user: null,
            });
            return null;
          }
          await persist(next);
          emit({
            isLoaded: true,
            isSignedIn: true,
            relayUrl: next.relayUrl,
            session: next,
            user: next.user,
          });
          return next.accessToken;
        } catch {
          // Transient network failure: return existing token if not yet expired.
          return Number.isFinite(sourceExpiresAtMs) && sourceExpiresAtMs > now()
            ? source.accessToken
            : null;
        }
      })().finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  };

  const changeToken: SelfHostedAuthController["changeToken"] = async (input) => {
    const accessToken = await readAccessToken();
    const current = snapshot.session;
    if (!accessToken || !current) {
      throw new Error("Not signed in.");
    }
    await changeSelfHostedToken({
      relayUrl: current.relayUrl,
      accessToken,
      currentToken: input.currentToken,
      newToken: input.newToken,
      fetch: fetchImpl,
    });
  };

  return {
    getSnapshot: () => snapshot,
    getRelayUrl: () => snapshot.session?.relayUrl ?? configuredRelayUrl,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrate,
    signIn,
    signOut,
    changeToken,
    readAccessToken,
  };
}
