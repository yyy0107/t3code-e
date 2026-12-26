import {
  createSelfHostedAuthController,
  ManagedRelay,
  type SelfHostedAuthSnapshot,
  type SelfHostedAuthStorage,
} from "@t3tools/client-runtime/relay";
import {
  reportAtomCommandResult,
  runAtomCommand,
  settleAsyncResult,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { useSyncExternalStore } from "react";

import { environmentCatalog } from "../connection/catalog";
import { runtime } from "../lib/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  activateManagedRelayAuthentication,
  deactivateManagedRelayAuthentication,
} from "./managedAuth";
import { refreshManagedRelayAccountState } from "./managedRelayState";
import {
  readStoredSelfHostedRelayUrl,
  resolveCloudPublicConfig,
  writeStoredSelfHostedRelayUrl,
} from "./publicConfig";

const STORAGE_KEY = "t3code:self-hosted-auth:v1";

const webStorage: SelfHostedAuthStorage = {
  read: async () => {
    try {
      return typeof window === "undefined" ? null : window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  },
  write: async (value) => {
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(STORAGE_KEY, value);
      }
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  },
  remove: async () => {
    try {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignore storage removal failures.
    }
  },
};

const relayUrlStorage: SelfHostedAuthStorage = {
  read: () => readStoredSelfHostedRelayUrl(),
  write: (value) => {
    writeStoredSelfHostedRelayUrl(value);
  },
  remove: () => {
    writeStoredSelfHostedRelayUrl(null);
  },
};

let activeAccountId: string | null = null;
let activeRelayUrl: string | null = null;
let desktopUpdateAuthRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function clearDesktopUpdateAuthRefreshTimer(): void {
  if (desktopUpdateAuthRefreshTimer !== null) {
    clearTimeout(desktopUpdateAuthRefreshTimer);
    desktopUpdateAuthRefreshTimer = null;
  }
}

function syncDesktopUpdateAuth(
  session: {
    readonly relayUrl: string;
    readonly accessToken: string;
    readonly expiresAt: string;
  } | null,
): void {
  clearDesktopUpdateAuthRefreshTimer();
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (typeof bridge?.setUpdateAuth !== "function") return;
  if (!session) {
    void bridge.setUpdateAuth(null).catch(() => undefined);
    return;
  }
  void bridge
    .setUpdateAuth({
      relayUrl: session.relayUrl,
      accessToken: session.accessToken,
    })
    .catch(() => undefined);
  const expiresAtMs = Date.parse(session.expiresAt);
  const delayMs = Number.isFinite(expiresAtMs)
    ? Math.max(60_000, expiresAtMs - Date.now() - 5 * 60_000)
    : 45 * 60_000;
  desktopUpdateAuthRefreshTimer = setTimeout(() => {
    desktopUpdateAuthRefreshTimer = null;
    void selfHostedAuthController.readAccessToken().catch(() => undefined);
  }, delayMs);
}

async function cleanUpSignedOutEnvironments(): Promise<void> {
  const [removal, tokenReset] = await Promise.all([
    runAtomCommand(appAtomRegistry, environmentCatalog.removeRelayEnvironments, undefined, {
      reportFailure: false,
      reportDefect: false,
    }),
    settleAsyncResult(() =>
      runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      ),
    ),
  ]);
  reportAtomCommandResult(removal, { label: "self-hosted sign-out environment cleanup" });
  reportAtomCommandResult(tokenReset, { label: "self-hosted sign-out token reset" });
}

export const selfHostedAuthController = createSelfHostedAuthController({
  defaultRelayUrl: resolveCloudPublicConfig().relayUrl,
  initialRelayUrl: readStoredSelfHostedRelayUrl(),
  storage: webStorage,
  relayUrlStorage,
  onSessionChange: (session) => {
    const previousAccountId = activeAccountId;
    const previousRelayUrl = activeRelayUrl;
    syncDesktopUpdateAuth(session);
    if (!session) {
      activeAccountId = null;
      activeRelayUrl = null;
      deactivateManagedRelayAuthentication();
      if (previousAccountId !== null) {
        void cleanUpSignedOutEnvironments();
      }
      return;
    }
    writeStoredSelfHostedRelayUrl(session.relayUrl);
    if (
      (previousAccountId !== null && previousAccountId !== session.user.id) ||
      (previousRelayUrl !== null && previousRelayUrl !== session.relayUrl)
    ) {
      deactivateManagedRelayAuthentication();
      void cleanUpSignedOutEnvironments();
    }
    activeAccountId = session.user.id;
    activeRelayUrl = session.relayUrl;
    activateManagedRelayAuthentication(session.user.id, () =>
      selfHostedAuthController.readAccessToken(),
    );
    refreshManagedRelayAccountState(session.user.id);
  },
});

export function useSelfHostedAuthSnapshot(): SelfHostedAuthSnapshot {
  return useSyncExternalStore(
    selfHostedAuthController.subscribe,
    selfHostedAuthController.getSnapshot,
    selfHostedAuthController.getSnapshot,
  );
}

export type SelfHostedAuthDialogMode = "closed" | "sign-in" | "account";

let dialogMode: SelfHostedAuthDialogMode = "closed";
const dialogListeners = new Set<() => void>();

function setDialogMode(next: SelfHostedAuthDialogMode): void {
  if (dialogMode === next) return;
  dialogMode = next;
  for (const listener of dialogListeners) {
    listener();
  }
}

export function openSelfHostedSignIn(): void {
  setDialogMode("sign-in");
}

export function openSelfHostedAccount(): void {
  setDialogMode("account");
}

export function closeSelfHostedAuthDialog(): void {
  setDialogMode("closed");
}

export function useSelfHostedAuthDialogMode(): SelfHostedAuthDialogMode {
  return useSyncExternalStore(
    (listener) => {
      dialogListeners.add(listener);
      return () => {
        dialogListeners.delete(listener);
      };
    },
    () => dialogMode,
    () => "closed",
  );
}
