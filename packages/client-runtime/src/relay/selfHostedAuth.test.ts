import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createSelfHostedAuthController,
  normalizeSelfHostedRelayInput,
  type SelfHostedAuthSession,
  type SelfHostedAuthStorage,
} from "./selfHostedAuth.ts";

const FIXED_NOW = Date.parse("2026-01-15T12:00:00.000Z");
const NEAR_EXPIRY_ISO = "2026-01-15T12:00:10.000Z";
const LATER_EXPIRY_ISO = "2026-01-15T13:00:00.000Z";

function memoryStorage(initial: string | null = null): SelfHostedAuthStorage & {
  value: string | null;
} {
  return {
    value: initial,
    async read() {
      return this.value;
    },
    async write(next: string) {
      this.value = next;
    },
    async remove() {
      this.value = null;
    },
  };
}

function makeResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createSelfHostedAuthController", () => {
  it("signs in, persists session, refreshes expiring access tokens, and signs out", async () => {
    const storage = memoryStorage();
    const sessions: Array<SelfHostedAuthSession | null> = [];
    const fetchMock = vi.fn<typeof fetch>();

    const controller = createSelfHostedAuthController({
      defaultRelayUrl: "http://10.144.0.1:8787",
      storage,
      fetch: fetchMock,
      now: () => FIXED_NOW,
      onSessionChange: (session: SelfHostedAuthSession | null) => {
        sessions.push(session);
      },
    });

    await controller.hydrate();
    expect(controller.getSnapshot()).toEqual({
      isLoaded: true,
      isSignedIn: false,
      relayUrl: "http://10.144.0.1:8787",
      session: null,
      user: null,
    });

    fetchMock.mockResolvedValueOnce(
      makeResponse({
        accessToken: "jwt-1",
        expiresAt: NEAR_EXPIRY_ISO,
        refreshToken: "rt-1",
        user: { id: "shared", username: "shared", displayName: "T3 Connect" },
      }),
    );

    const signedIn = await controller.signIn({ token: "secret-token" });
    expect(signedIn.user.id).toBe("shared");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://10.144.0.1:8787/v1/self-auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ token: "secret-token" }),
      }),
    );
    expect(controller.getSnapshot().isSignedIn).toBe(true);
    expect(storage.value).toContain("rt-1");
    expect(sessions.at(-1)?.user.id).toBe("shared");

    // Because jwt-1 is within the early-refresh window, readAccessToken must refresh automatically.
    fetchMock.mockResolvedValueOnce(
      makeResponse({
        accessToken: "jwt-2",
        expiresAt: LATER_EXPIRY_ISO,
        refreshToken: "rt-2",
        user: { id: "shared", username: "shared", displayName: "T3 Connect" },
      }),
    );

    const refreshedToken = await controller.readAccessToken();
    expect(refreshedToken).toBe("jwt-2");
    expect(storage.value).toContain("rt-2");

    // Change token sends currentToken and newToken with bearer authorization.
    fetchMock.mockResolvedValueOnce(makeResponse({ ok: true }));
    await controller.changeToken({ currentToken: "secret-token", newToken: "next-secret-token" });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "http://10.144.0.1:8787/v1/self-auth/token",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer jwt-2",
        }),
        body: JSON.stringify({
          currentToken: "secret-token",
          newToken: "next-secret-token",
        }),
      }),
    );

    // Sign out revokes on the server and clears storage.
    fetchMock.mockResolvedValueOnce(makeResponse({ ok: true }));
    await controller.signOut();
    expect(controller.getSnapshot().isSignedIn).toBe(false);
    expect(storage.value).toBeNull();
    expect(sessions.at(-1)).toBeNull();
  });

  it("restores a saved session during hydrate", async () => {
    const saved: SelfHostedAuthSession = {
      relayUrl: "http://10.144.0.1:8787",
      accessToken: "jwt-saved",
      expiresAt: LATER_EXPIRY_ISO,
      refreshToken: "rt-saved",
      user: { id: "shared", username: "shared", displayName: "T3 Connect" },
    };
    const storage = memoryStorage(JSON.stringify(saved));
    const controller = createSelfHostedAuthController({
      defaultRelayUrl: "http://10.144.0.1:8787",
      storage,
      fetch: vi.fn<typeof fetch>(),
      now: () => FIXED_NOW,
    });

    await controller.hydrate();
    expect(controller.getSnapshot().isSignedIn).toBe(true);
    expect(controller.getSnapshot().relayUrl).toBe("http://10.144.0.1:8787");
    expect(controller.getSnapshot().user?.id).toBe("shared");
    expect(await controller.readAccessToken()).toBe("jwt-saved");
  });

  it("normalizes user-entered IP:port and domain relay addresses", () => {
    expect(normalizeSelfHostedRelayInput("47.100.0.130:8787")).toBe("http://47.100.0.130:8787");
    expect(normalizeSelfHostedRelayInput("47.100.0.130")).toBe("http://47.100.0.130");
    expect(normalizeSelfHostedRelayInput(" 192.168.1.20:9000/ ")).toBe("http://192.168.1.20:9000");
    expect(normalizeSelfHostedRelayInput("localhost:8787")).toBe("http://localhost:8787");
    expect(normalizeSelfHostedRelayInput("relay.example.com")).toBe("https://relay.example.com");
    expect(normalizeSelfHostedRelayInput("https://relay.example.com:8443/")).toBe(
      "https://relay.example.com:8443",
    );
    expect(normalizeSelfHostedRelayInput("http://relay.example.com")).toBeNull();
    expect(normalizeSelfHostedRelayInput("")).toBeNull();
  });

  it("remembers a custom configured relay IP:port across sign-out and hydrate", async () => {
    const storage = memoryStorage();
    const relayUrlStorage = memoryStorage();
    const fetchMock = vi.fn<typeof fetch>();

    const controller = createSelfHostedAuthController({
      defaultRelayUrl: "http://47.100.0.130",
      storage,
      relayUrlStorage,
      fetch: fetchMock,
      now: () => FIXED_NOW,
    });

    fetchMock.mockResolvedValueOnce(
      makeResponse({
        accessToken: "jwt-custom",
        expiresAt: LATER_EXPIRY_ISO,
        refreshToken: "rt-custom",
        user: { id: "shared", username: "shared", displayName: "T3 Connect" },
      }),
    );

    const session = await controller.signIn({
      relayUrl: "192.168.1.88:8787",
      token: "custom-token",
    });
    expect(session.relayUrl).toBe("http://192.168.1.88:8787");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://192.168.1.88:8787/v1/self-auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ token: "custom-token" }),
      }),
    );
    expect(relayUrlStorage.value).toBe("http://192.168.1.88:8787");
    expect(controller.getRelayUrl()).toBe("http://192.168.1.88:8787");

    fetchMock.mockResolvedValueOnce(makeResponse({ ok: true }));
    await controller.signOut();
    expect(controller.getSnapshot().isSignedIn).toBe(false);
    expect(controller.getSnapshot().relayUrl).toBe("http://192.168.1.88:8787");

    const restoredController = createSelfHostedAuthController({
      defaultRelayUrl: "http://47.100.0.130",
      storage,
      relayUrlStorage,
      fetch: fetchMock,
      now: () => FIXED_NOW,
    });
    await restoredController.hydrate();
    expect(restoredController.getSnapshot().relayUrl).toBe("http://192.168.1.88:8787");
    expect(restoredController.getRelayUrl()).toBe("http://192.168.1.88:8787");
  });

  it("adopts a peer window's rotated session from shared storage instead of signing out", async () => {
    const initial: SelfHostedAuthSession = {
      relayUrl: "http://10.144.0.1:8787",
      accessToken: "jwt-old",
      expiresAt: NEAR_EXPIRY_ISO,
      refreshToken: "rt-old",
      user: { id: "shared", username: "shared", displayName: "T3 Connect" },
    };
    const storage = memoryStorage(JSON.stringify(initial));
    const fetchMock = vi.fn<typeof fetch>();

    const controllerA = createSelfHostedAuthController({
      defaultRelayUrl: "http://10.144.0.1:8787",
      storage,
      fetch: fetchMock,
      now: () => FIXED_NOW,
    });
    const controllerB = createSelfHostedAuthController({
      defaultRelayUrl: "http://10.144.0.1:8787",
      storage,
      fetch: fetchMock,
      now: () => FIXED_NOW,
    });

    await Promise.all([controllerA.hydrate(), controllerB.hydrate()]);

    fetchMock.mockResolvedValueOnce(
      makeResponse({
        accessToken: "jwt-rotated",
        expiresAt: LATER_EXPIRY_ISO,
        refreshToken: "rt-rotated",
        user: { id: "shared", username: "shared", displayName: "T3 Connect" },
      }),
    );

    expect(await controllerA.readAccessToken()).toBe("jwt-rotated");
    // Controller B re-reads shared storage and adopts jwt-rotated without issuing another refresh.
    expect(await controllerB.readAccessToken()).toBe("jwt-rotated");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(controllerB.getSnapshot().isSignedIn).toBe(true);
  });
});
