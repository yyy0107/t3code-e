import { resolveOfficialAcpRegistryIconUrl } from "@t3tools/contracts/acpRegistry";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
} from "./providerInstanceDisplay.ts";
import { acpRegistryAgentIdFor, type ThreadListProvider } from "./threadListEnvironments.ts";

function withInstanceBadges<Provider extends ThreadListProvider>(
  providers: ReadonlyArray<Provider>,
) {
  const entries = providers.map((provider) => ({
    ...provider,
    driverKind: provider.driver,
    displayName: resolveProviderInstanceDisplayName(provider),
    accentColor: normalizeProviderAccentColor(provider.accentColor),
  }));
  return entries.map((entry) => {
    const showBadge = shouldShowInstanceBadge(entry, entries);
    const initials = showBadge ? resolveProviderInstanceInitials(entry, entries) : undefined;
    return { ...entry, initials, showBadge };
  });
}

export type BadgedServerProvider = ReturnType<typeof resolveBadgedServerProviders>[number];

/** A server's providers with the name, accent and badge their account icon shows. */
export function resolveBadgedServerProviders(config: ServerConfig | null | undefined) {
  return withInstanceBadges(
    config?.providers.map((provider) => ({
      ...provider,
      acpRegistryAgentId: acpRegistryAgentIdFor(config, provider),
    })) ?? [],
  );
}

/** The provider instance a thread row shows: its driver, custom name, accent and icon. */
export interface ThreadRowProviderInstance {
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly initials?: string | undefined;
  readonly accentColor?: string | undefined;
  readonly showBadge: boolean;
}

const KNOWN_DRIVER_KINDS: ReadonlyArray<ProviderDriverKind> = Object.keys(
  PROVIDER_DISPLAY_NAMES,
).map((driver) => ProviderDriverKind.make(driver));

/**
 * Recovers a built-in driver kind from default or driver-prefixed instance ids when server
 * configs have not hydrated yet (cold launch / offline host) or an instance was removed.
 */
export function inferDriverKindFromInstanceId(
  instanceId: ProviderInstanceId,
): ProviderDriverKind | null {
  if (Object.hasOwn(PROVIDER_DISPLAY_NAMES, instanceId)) {
    return ProviderDriverKind.make(instanceId);
  }
  for (const driver of KNOWN_DRIVER_KINDS) {
    if (instanceId.startsWith(`${driver}_`) || instanceId.startsWith(`${driver}-`)) {
      return driver;
    }
  }
  return null;
}

export function resolveFallbackThreadListProvider(
  instanceId: ProviderInstanceId,
): ThreadListProvider | null {
  const driver = inferDriverKindFromInstanceId(instanceId);
  if (driver === null) return null;
  return {
    instanceId,
    driver,
    enabled: false,
    displayName: resolveProviderInstanceDisplayName({
      instanceId,
      driver,
      displayName: undefined,
    }),
    accentColor: undefined,
    iconUrl: undefined,
  };
}

/** Scope by environment; default instance ids name different accounts on different servers. */
export function resolveThreadProviderInstance(
  providers: ReadonlyArray<ThreadListProvider> | undefined,
  thread: EnvironmentThreadShell,
): ThreadRowProviderInstance | null {
  const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const entry =
    providers === undefined
      ? undefined
      : withInstanceBadges(providers).find((provider) => provider.instanceId === instanceId);
  if (!entry) {
    const fallbackDriver = inferDriverKindFromInstanceId(instanceId);
    if (fallbackDriver === null) return null;
    return {
      driverKind: fallbackDriver,
      displayName: resolveProviderInstanceDisplayName({
        instanceId,
        driver: fallbackDriver,
        displayName: undefined,
      }),
      initials: undefined,
      accentColor: undefined,
      showBadge: false,
    };
  }
  const { driverKind, displayName, initials, accentColor, showBadge } = entry;
  return { driverKind, displayName, initials, accentColor, showBadge };
}

/** Cache per provider-list generation so fresh resolver objects cannot invalidate every memoized row. */
export function createThreadRowProviderInstanceResolver(
  providersByEnvironmentId: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadListProvider>>,
): (thread: EnvironmentThreadShell) => ThreadRowProviderInstance | null {
  const cache = new Map<string, ThreadRowProviderInstance | null>();
  return (thread) => {
    const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
    const cacheKey = `${thread.environmentId}|${instanceId ?? ""}`;
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return cached;
    const resolved = resolveThreadProviderInstance(
      providersByEnvironmentId.get(thread.environmentId),
      thread,
    );
    cache.set(cacheKey, resolved);
    return resolved;
  };
}

/** Local ACP agents share one fallback glyph, so a badge alone cannot tell instances apart. */
export function providerInstanceNameLabel(props: {
  readonly provider: string | null | undefined;
  readonly iconUrl?: string | null | undefined;
  readonly displayName: string;
  readonly showBadge: boolean;
}): string | null {
  return props.showBadge &&
    props.provider === "acpRegistry" &&
    resolveOfficialAcpRegistryIconUrl(props.iconUrl) === null
    ? props.displayName
    : null;
}
