import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createSelfHostedAuthController,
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
      session: null,
      user: null,
    });

    fetchMock.mockResolvedValueOnce(
      makeResponse({
        accessToken: "jwt-1",
        expiresAt: NEAR_EXPIRY_ISO,
        refreshToken: "rt-1",
        user: { id: "user_1", username: "alice", displayName: "Alice" },
      }),
    );

    const signedIn = await controller.signIn({ username: "alice", password: "secret" });
    expect(signedIn.user.username).toBe("alice");
    expect(controller.getSnapshot().isSignedIn).toBe(true);
    expect(storage.value).toContain("rt-1");
    expect(sessions.at(-1)?.user.id).toBe("user_1");

    // Because jwt-1 is within the early-refresh window, readAccessToken must refresh automatically.
    fetchMock.mockResolvedValueOnce(
      makeResponse({
        accessToken: "jwt-2",
        expiresAt: LATER_EXPIRY_ISO,
        refreshToken: "rt-2",
        user: { id: "user_1", username: "alice", displayName: "Alice" },
      }),
    );

    const refreshedToken = await controller.readAccessToken();
    expect(refreshedToken).toBe("jwt-2");
    expect(storage.value).toContain("rt-2");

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
      user: { id: "user_2", username: "bob", displayName: "Bob" },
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
    expect(controller.getSnapshot().user?.username).toBe("bob");
    expect(await controller.readAccessToken()).toBe("jwt-saved");
  });
});
