import {
  hasRelayRoute,
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  createManagedRelayQueryManager,
  createSelfHostedAuthController,
  deregisterManagedRelayEnvironment,
  formatSelfHostedRelayHost,
  ManagedRelay,
  managedRelaySessionAtom,
  readManagedRelaySnapshotState,
  setManagedRelaySession,
  type SelfHostedAuthController,
  type SelfHostedAuthUser,
} from "@t3tools/client-runtime/relay";
import { createRelayEnvironmentDiscoveryAtoms } from "@t3tools/client-runtime/state/relay";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayHostRequest } from "@t3tools/contracts/relay";
import { useAtomValue } from "@effect/atom-react";
import { T3Clerk } from "app-t3clerk";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ViewController } from "nitro-ui-renderer";

import {
  setPushRegistrationSession,
  unregisterPushDevice,
} from "../features/notifications/pushRegistration.ts";
import {
  CLERK_PUBLISHABLE_KEY,
  CLERK_RELAY_JWT_TEMPLATE,
  getActiveRelayUrl,
  IS_SELF_HOSTED_AUTH,
  RELAY_URL,
  setActiveRelayUrl,
} from "../cloud/config.ts";
import { nitroClientMetadata } from "../connection/clientMetadata.ts";
import { connectionAtomRuntime, relayAtomRuntime } from "../connection/runtime.ts";
import { onAppStateChange } from "../platform/deviceSignals.ts";
import { t3Platform } from "../platform/native.ts";
import { markStartupPhase } from "../platform/startupTrace.ts";
import { environmentCatalog } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { forgetRelayAccount, rememberRelayAccount } from "./relaySessionRestore.ts";

export interface CloudAccount {
  readonly userId: string;
  readonly email: string | null;
  readonly username?: string | null;
  readonly displayName?: string | null;
}

/** The signed-in T3 Connect account, or `null`. Read with `useAtomValue`. */
export const cloudAccountAtom = Atom.make<CloudAccount | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account"),
);

export const relayEnvironmentDiscovery =
  createRelayEnvironmentDiscoveryAtoms(connectionAtomRuntime);

/** Environments on the account that this device has not added yet. */
export const availableRelayEnvironmentsAtom = Atom.make((get) => {
  const discovery = get(relayEnvironmentDiscovery.stateValueAtom);
  const catalog = get(environmentCatalog.catalogValueAtom);
  const registered = new Set<string>();
  for (const [environmentId, entry] of catalog.entries) {
    if (hasRelayRoute(entry)) registered.add(environmentId);
  }
  return [...discovery.environments.values()].filter(
    (entry) => !registered.has(entry.environment.environmentId),
  );
}).pipe(Atom.withLabel("nitro:available-relay-environments"));

/** False until Clerk has loaded the stored client, like Clerk's `isLoaded`. */
export const cloudAccountLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account-loaded"),
);

/** The account's registered servers, for the T3 Connect profile page. */
export const managedRelayQueries = createManagedRelayQueryManager(relayAtomRuntime, {
  onHostLinked: (registry) =>
    void runAtomCommand(registry, relayEnvironmentDiscovery.refreshAfterMutation, undefined),
});

export const deregisterRelayEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:deregister-environment",
  concurrency: {
    mode: "serial",
    key: (input: { readonly accountId: string; readonly environmentId: EnvironmentId }) =>
      input.accountId,
  },
  execute: (input, registry) => deregisterManagedRelayEnvironment(registry, input),
});

export const decideManagedRelayHostRequestCommand = createRuntimeCommand(relayAtomRuntime, {
  label: "nitro:managed-relay:decide-host-request",
  concurrency: { mode: "serial", key: (input: { readonly accountId: string }) => input.accountId },
  execute: (input: Parameters<typeof managedRelayQueries.decideHostRequest>[1], registry) =>
    managedRelayQueries.decideHostRequest(registry, input),
});

const EMPTY_HOST_REQUESTS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayHostRequest>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:managed-relay:host-requests:none"));

/** Pending and approved machine requests. Polls while a component reads it. */
export function useManagedRelayHostRequests() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const result = useAtomValue(
    accountId === null ? EMPTY_HOST_REQUESTS_ATOM : managedRelayQueries.hostRequestsAtom(accountId),
  );
  return {
    ...readManagedRelaySnapshotState(result),
    accountId,
    refresh: () => {
      if (accountId !== null) managedRelayQueries.refreshHostRequests(appAtomRegistry, accountId);
    },
  };
}

let clerk: T3Clerk | undefined;
const nativeClerk = () => (clerk ??= new T3Clerk());

const SELF_HOSTED_SESSION_KEY = "t3code.self-hosted-auth.session.v1";
const SELF_HOSTED_RELAY_URL_KEY = "t3code.self-hosted-auth.relay-url.v1";

export const selfHostedRelayUrlAtom = Atom.make<string>(RELAY_URL).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:self-hosted-relay-url"),
);

function syncActiveSelfHostedRelayUrl(relayUrl: string | null): void {
  setActiveRelayUrl(relayUrl);
  appAtomRegistry.set(selfHostedRelayUrlAtom, getActiveRelayUrl());
}

let selfHostedAuth: SelfHostedAuthController | undefined;
function getSelfHostedAuth(): SelfHostedAuthController {
  selfHostedAuth ??= createSelfHostedAuthController({
    defaultRelayUrl: RELAY_URL,
    initialRelayUrl: t3Platform().getSecureItem(SELF_HOSTED_RELAY_URL_KEY) ?? null,
    storage: {
      read: () => t3Platform().getSecureItem(SELF_HOSTED_SESSION_KEY) ?? null,
      write: (value) => {
        t3Platform().setSecureItem(SELF_HOSTED_SESSION_KEY, value);
      },
      remove: () => {
        t3Platform().removeSecureItem(SELF_HOSTED_SESSION_KEY);
      },
    },
    relayUrlStorage: {
      read: () => t3Platform().getSecureItem(SELF_HOSTED_RELAY_URL_KEY) ?? null,
      write: (value) => {
        t3Platform().setSecureItem(SELF_HOSTED_RELAY_URL_KEY, value);
      },
      remove: () => {
        t3Platform().removeSecureItem(SELF_HOSTED_RELAY_URL_KEY);
      },
    },
    onSessionChange: (session) => {
      if (!appAtomRegistry.get(cloudAccountLoadedAtom)) return;
      if (session === null) {
        if (appAtomRegistry.get(cloudAccountAtom) !== null) {
          deactivate();
        }
        return;
      }
      syncActiveSelfHostedRelayUrl(session.relayUrl);
      activateSelfHostedUser(session.user);
    },
  });
  return selfHostedAuth;
}

let started: Promise<void> | undefined;
let retryOnActiveInstalled = false;

function ensureRetryOnActive(): void {
  if (retryOnActiveInstalled) return;
  retryOnActiveInstalled = true;
  onAppStateChange((state) => {
    if (state === "active" && !appAtomRegistry.get(cloudAccountLoadedAtom)) {
      void startCloudAccount().catch(() => undefined);
    }
  });
}

const readRelayClerkToken = async () => {
  if (IS_SELF_HOSTED_AUTH) {
    return getSelfHostedAuth().readAccessToken();
  }
  markStartupPhase("Clerk relay token started");
  try {
    return (await nativeClerk().getToken(CLERK_RELAY_JWT_TEMPLATE)) ?? null;
  } finally {
    markStartupPhase("Clerk relay token finished");
  }
};

function activateSelfHostedUser(user: SelfHostedAuthUser | null): void {
  if (user === null) {
    deactivate();
    return;
  }
  setManagedRelaySession(appAtomRegistry, {
    accountId: user.id,
    readClerkToken: readRelayClerkToken,
  });
  rememberRelayAccount(user.id, readRelayClerkToken);
  const managedSession = appAtomRegistry.get(managedRelaySessionAtom);
  setPushRegistrationSession(
    managedSession && {
      accountId: managedSession.accountId,
      readClerkToken: () => Effect.runPromise(managedSession.readClerkToken()),
    },
  );
  const activeRelayUrl = getActiveRelayUrl();
  const hostLabel = activeRelayUrl ? formatSelfHostedRelayHost(activeRelayUrl) : null;
  appAtomRegistry.set(cloudAccountAtom, {
    userId: user.id,
    email: hostLabel,
    displayName: hostLabel,
  });
}

function activate(): void {
  if (IS_SELF_HOSTED_AUTH) {
    activateSelfHostedUser(getSelfHostedAuth().getSnapshot().user);
    return;
  }
  const user = nativeClerk().getUser();
  if (user === undefined) {
    deactivate();
    return;
  }
  // The same account keeps the session restored at launch, so its connects stay authorized.
  setManagedRelaySession(appAtomRegistry, {
    accountId: user.id,
    readClerkToken: readRelayClerkToken,
  });
  rememberRelayAccount(user.id, readRelayClerkToken);
  const managedSession = appAtomRegistry.get(managedRelaySessionAtom);
  setPushRegistrationSession(
    managedSession && {
      accountId: managedSession.accountId,
      readClerkToken: () => Effect.runPromise(managedSession.readClerkToken()),
    },
  );
  appAtomRegistry.set(cloudAccountAtom, { userId: user.id, email: user.primaryEmail ?? null });
}

function deactivate(): void {
  forgetRelayAccount();
  setPushRegistrationSession(null);
  setManagedRelaySession(appAtomRegistry, null);
  appAtomRegistry.set(cloudAccountAtom, null);
}

function restoreClerkSession(): Promise<void> {
  if (IS_SELF_HOSTED_AUTH) {
    return getSelfHostedAuth()
      .hydrate()
      .then((snapshot) => {
        syncActiveSelfHostedRelayUrl(snapshot.relayUrl);
      });
  }
  markStartupPhase("Clerk restore started");
  return nativeClerk()
    .configure(CLERK_PUBLISHABLE_KEY)
    .finally(() => markStartupPhase("Clerk restore finished"));
}

/** Configures Clerk or self-hosted auth and restores a stored session. Call once at app start. */
export function startCloudAccount(): Promise<void> {
  ensureRetryOnActive();
  started ??= restoreClerkSession()
    .then(() => {
      activate();
      appAtomRegistry.set(cloudAccountLoadedAtom, true);
    })
    .catch((error: unknown) => {
      started = undefined;
      throw error;
    });
  return started;
}

export async function readSelfHostedAccessToken(): Promise<string | null> {
  if (!IS_SELF_HOSTED_AUTH) return null;
  await getSelfHostedAuth().hydrate();
  return getSelfHostedAuth().readAccessToken();
}

export async function signInSelfHostedAccount(input: {
  readonly relayUrl?: string;
  readonly token: string;
}): Promise<SelfHostedAuthUser> {
  const previousRelayUrl = getActiveRelayUrl();
  const session = await getSelfHostedAuth().signIn({
    ...input,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- device identifier sent to self-hosted relay
    deviceLabel: nitroClientMetadata().label ?? "T3 Code Nitro",
  });
  syncActiveSelfHostedRelayUrl(session.relayUrl);
  if (previousRelayUrl !== session.relayUrl) {
    for (const command of [environmentCatalog.removeRelayEnvironments, resetRelayTokenCache]) {
      await runAtomCommand(appAtomRegistry, command, undefined);
    }
  }
  activateSelfHostedUser(session.user);
  appAtomRegistry.set(cloudAccountLoadedAtom, true);
  return session.user;
}

export async function changeSelfHostedAccountToken(input: {
  readonly currentToken: string;
  readonly newToken: string;
}): Promise<void> {
  await getSelfHostedAuth().changeToken(input);
}

/**
 * Presents the T3 Account sheet (Clerk's sign-in, then its profile with `connectPage` as the
 * "T3 Connect" page). Signing out from the profile drops this device's relay state too.
 * `onAccountSignedIn` runs once the sheet closes on an account that signed in while it was open.
 */
export async function presentCloudAccount(
  connectPage: ViewController,
  onAccountSignedIn?: (accountId: string) => void,
  onDismiss?: () => void,
): Promise<void> {
  await startCloudAccount();
  const before = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
  nativeClerk().presentAccount(
    connectPage,
    activate,
    () => void signOutOfConnect().catch(() => undefined),
    () => {
      onDismiss?.();
      const after = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
      if (after !== null && after !== before) onAccountSignedIn?.(after);
    },
  );
}

const resetRelayTokenCache = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:reset-relay-token-cache",
  execute: (_input: void) =>
    ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
});

/** Drops relay environments and relay tokens locally, then ends the cloud session. */
export async function signOutOfConnect(): Promise<void> {
  // Before the session ends, so the relay stops pushing to this device.
  await unregisterPushDevice(readRelayClerkToken).catch(() => undefined);
  deactivate();
  for (const command of [environmentCatalog.removeRelayEnvironments, resetRelayTokenCache]) {
    const result = await runAtomCommand(appAtomRegistry, command, undefined);
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
  }
  if (IS_SELF_HOSTED_AUTH) {
    await getSelfHostedAuth().signOut();
  } else {
    await nativeClerk().signOut();
  }
}

/** Adds a discovered relay environment to this device's catalog. */
export async function connectRelayEnvironment(
  environmentId: EnvironmentId,
  label: string,
): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new RelayConnectionRegistration({
      target: new RelayConnectionTarget({ environmentId, label }),
    }),
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
}
