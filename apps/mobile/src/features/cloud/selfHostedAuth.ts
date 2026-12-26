import {
  createSelfHostedAuthController,
  ManagedRelay,
  type SelfHostedAuthSession,
  type SelfHostedAuthSnapshot,
} from "@t3tools/client-runtime/relay";
import { runAtomCommand, settleAsyncResult } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { useSyncExternalStore } from "react";

import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { removeCloudEnvironments } from "./cloud-drafts";
import { activateCloudRelayAccount, deactivateCloudRelayAccount } from "./cloudAccountService";
import { clearConnectOnboardingRequest, requestConnectOnboarding } from "./connectOnboarding";
import { resolveCloudPublicConfig } from "./publicConfig";

const SELF_HOSTED_AUTH_STORAGE_KEY = "t3code.self-hosted-auth.session.v1";

let lastActiveUserId: string | null = null;

function syncRelayForSelfHostedSession(session: SelfHostedAuthSession | null): void {
  const prevUserId = lastActiveUserId;
  const nextUserId = session?.user.id ?? null;
  lastActiveUserId = nextUserId;

  if (session === null) {
    deactivateCloudRelayAccount();
    clearConnectOnboardingRequest();
    if (prevUserId !== null) {
      void runAtomCommand(appAtomRegistry, removeCloudEnvironments, prevUserId, {
        reportFailure: false,
        reportDefect: false,
      });
      void settleAsyncResult(() =>
        runtime.runPromiseExit(
          ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
        ),
      );
    }
    return;
  }

  activateCloudRelayAccount(session.user.id, () => selfHostedAuthController.readAccessToken());
  if (prevUserId !== null && prevUserId !== session.user.id) {
    requestConnectOnboarding(session.user.id);
  }
}

export const selfHostedAuthController = createSelfHostedAuthController({
  defaultRelayUrl: resolveCloudPublicConfig().relay.url,
  storage: {
    read: async () =>
      (await import("expo-secure-store")).getItemAsync(SELF_HOSTED_AUTH_STORAGE_KEY),
    write: async (value) =>
      (await import("expo-secure-store")).setItemAsync(SELF_HOSTED_AUTH_STORAGE_KEY, value),
    remove: async () =>
      (await import("expo-secure-store")).deleteItemAsync(SELF_HOSTED_AUTH_STORAGE_KEY),
  },
  onSessionChange: syncRelayForSelfHostedSession,
});

export function useSelfHostedAuthSnapshot(): SelfHostedAuthSnapshot {
  return useSyncExternalStore(
    selfHostedAuthController.subscribe,
    selfHostedAuthController.getSnapshot,
  );
}
