import {
  officialAcpRegistryIconUrlForAgentId,
  resolveOfficialAcpRegistryIconUrl,
  AcpRegistryOperationError,
  type AcpLoadConfigurationResult,
  type AcpRegistryProbeModel,
} from "@t3tools/contracts/acpRegistry";
import type { CustomModelSetting } from "@t3tools/contracts/model";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  makeLazyProviderAdapter,
  makeLazyProviderTextGeneration,
} from "@t3tools/provider-core/server/lazyAdapter";
import { acpSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import type { AcpRegistryAdapterDriverEnv } from "./adapter.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import {
  providerModelsFromSettings,
  providerProbeEnvironment,
} from "@t3tools/provider-core/server/snapshotProbe";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import type {
  AcpRegistryAvailableCommands,
  AcpRegistryConfigurationProbeResult,
  AcpRegistryLiveConfiguration,
} from "./probe.ts";
import { makeAcpRegistrySessionPages } from "./sessionPages.ts";
import * as Evidence from "./capabilityEvidence.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "./AcpRegistryRuntimeCoordinator.ts";
import * as AcpRegistryAuthenticationState from "./authenticationState.ts";
import {
  acpRegistryCurrentModelOptions,
  makeAcpRegistryLearnedModelOptionsStore,
  withAcpRegistryLearnedModelOptions,
} from "./learnedModelOptions.ts";

const DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
// Cache only successful authenticated probes so sign-in changes remain visible.
const PROBE_SUCCESS_TTL_MS = 15 * 60 * 1_000;
const PROBE_PROVISIONAL_TTL_MS = 30 * 1_000;
// An agent that always reports one model should stop costing a startup every 30 seconds.
const PROBE_PROVISIONAL_MAX_TTL_MS = 5 * 60 * 1_000;
// A sign-in outside T3 Code sends no event, so a signed-out agent is still started now and then.
const SIGNED_OUT_RECHECK_MS = 5 * 60 * 1_000;
const SIGNED_OUT_RECHECK_MAX_MS = 30 * 60 * 1_000;
const REGISTRY_REFRESH_FAILURE_BACKOFF_MS = 60 * 1_000;

const loadProbe = Effect.fn("AcpRegistryDriver.loadProbe")(function (
  reason: AcpRegistryOperationError["reason"],
) {
  return Effect.tryPromise({
    try: () => import("./probe.ts"),
    catch: (cause) =>
      new AcpRegistryOperationError({
        reason,
        message: "Could not load the ACP Registry module.",
        cause,
      }),
  });
});

function hasProvisionalCatalog(provider: ServerProvider): boolean {
  return provider.models.filter((model) => !model.isCustom).length <= 1;
}

export function acpRegistryProbeTtlMs(provider: ServerProvider, provisionalProbes = 0): number {
  if (!hasProvisionalCatalog(provider)) return PROBE_SUCCESS_TTL_MS;
  const streak = Math.max(1, provisionalProbes);
  return Math.min(
    PROBE_PROVISIONAL_TTL_MS * 2 ** Math.min(streak - 1, 10),
    PROBE_PROVISIONAL_MAX_TTL_MS,
  );
}

interface AcpRegistryEnrichmentCache {
  readonly generation: number;
  readonly entry: {
    readonly provider: ServerProvider;
    readonly probeStartLiveRevision?: number;
    readonly launchIdentity?: string;
    readonly expiresAt: number;
    /** Consecutive probes that found at most one model; drives the backoff. */
    readonly provisionalProbes?: number;
  } | null;
  /** Backs off interval checks. Invalidating the cache, as every sign-in change does, resets it. */
  readonly signedOut?: { readonly probes: number; readonly recheckAt: number } | undefined;
}

export function isAcpRegistryCacheValid(
  entry: NonNullable<AcpRegistryEnrichmentCache["entry"]>,
  inspectedVersion: string | null,
  local: boolean,
  now: number,
  inspectedLaunchIdentity?: string,
): boolean {
  return (
    entry.expiresAt > now &&
    ((local && inspectedVersion === null) || entry.provider.version === inspectedVersion) &&
    (inspectedLaunchIdentity === undefined || entry.launchIdentity === inspectedLaunchIdentity)
  );
}

export function updateAcpRegistryEnrichmentCache(input: {
  readonly cache: AcpRegistryEnrichmentCache;
  readonly configuration: AcpRegistryLiveConfiguration;
  readonly customModels: ReadonlyArray<CustomModelSetting>;
  readonly now: number;
}): AcpRegistryEnrichmentCache {
  const { cache, configuration, customModels, now } = input;
  if (cache.entry === null) {
    // Only a live catalog update advances the epoch; options-only updates must not discard an in-flight probe.
    return configuration.models.length > 0 ? { ...cache, generation: cache.generation + 1 } : cache;
  }
  const provider = applyAcpRegistryLiveConfiguration(
    cache.entry.provider,
    configuration,
    customModels,
  );
  if (Equal.equals(provider, cache.entry.provider)) return cache;
  const catalogChanged = !Equal.equals(
    cache.entry.provider.models.filter((model) => !model.isCustom).map((model) => model.slug),
    provider.models.filter((model) => !model.isCustom).map((model) => model.slug),
  );
  const provisionalProbes = hasProvisionalCatalog(provider)
    ? (cache.entry.provisionalProbes ?? 0)
    : 0;
  return {
    ...cache,
    // Advance the epoch and renew TTL only when the live session actually changed the model catalog.
    generation: catalogChanged ? cache.generation + 1 : cache.generation,
    entry: {
      ...cache.entry,
      provider,
      provisionalProbes,
      expiresAt: catalogChanged
        ? now + acpRegistryProbeTtlMs(provider, provisionalProbes)
        : cache.entry.expiresAt,
    },
  };
}
const EMPTY_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});

function modelsFromDiscovery(
  discovery:
    | Pick<
        AcpRegistryLiveConfiguration,
        "models" | "currentModelId" | "configOptions" | "modelOptionIds"
      >
    | undefined,
  customModels: ReadonlyArray<CustomModelSetting>,
  previousModels: ReadonlyArray<ServerProviderModel> = [],
): ReadonlyArray<ServerProviderModel> {
  const discovered = discovery?.models ?? [];
  const capabilities =
    discovery === undefined || discovery.configOptions.length === 0
      ? EMPTY_CAPABILITIES
      : createModelCapabilities({ optionDescriptors: discovery.configOptions });
  // Model-specific options describe only the session's current model; other
  // models keep the shared ones plus what an earlier session reported for them.
  const modelOptionIds = new Set(discovery?.modelOptionIds ?? []);
  const shared = (discovery?.configOptions ?? []).filter(
    (descriptor) => !modelOptionIds.has(descriptor.id),
  );
  const sharedIds = new Set(shared.map((descriptor) => descriptor.id));
  const capabilitiesFor = ({ id: slug, reasoningEffort }: AcpRegistryProbeModel) => {
    if (slug === discovery?.currentModelId) return capabilities;
    // The levels a model advertises replace the ones an earlier session reported.
    const own = (
      previousModels.find((model) => model.slug === slug)?.capabilities?.optionDescriptors ?? []
    ).filter(
      (descriptor) =>
        !sharedIds.has(descriptor.id) &&
        (reasoningEffort === undefined ||
          descriptor.type !== "select" ||
          descriptor.role !== "reasoning"),
    );
    const optionDescriptors = [...shared, ...own, ...(reasoningEffort ? [reasoningEffort] : [])];
    return optionDescriptors.length === 0
      ? EMPTY_CAPABILITIES
      : createModelCapabilities({ optionDescriptors });
  };
  const builtInModels: ReadonlyArray<ServerProviderModel> =
    discovered.length === 0
      ? [
          {
            slug: "default",
            name: "Default",
            isCustom: false,
            isDefault: true,
            capabilities,
          },
        ]
      : discovered.map((model) => ({
          slug: model.id,
          name: model.name,
          isCustom: false,
          ...(model.id === discovery?.currentModelId ? { isDefault: true } : {}),
          capabilities: capabilitiesFor(model),
        }));
  return providerModelsFromSettings(builtInModels, customModels, capabilities);
}

function withAudioInput(
  models: ReadonlyArray<ServerProviderModel>,
  supported: boolean,
): ReadonlyArray<ServerProviderModel> {
  if (models.every((model) => (model.supportsAudioInput === true) === supported)) return models;
  return models.map(({ supportsAudioInput: _previous, ...model }) =>
    supported ? { ...model, supportsAudioInput: true } : model,
  );
}

function acpRegistrySnapshotReadiness(
  inspection:
    | AcpRegistrySupport.AcpRegistryInspection
    | { readonly status: "failed"; readonly message: string },
): Pick<ServerProvider, "installed" | "version" | "status" | "message"> {
  switch (inspection.status) {
    case "ready":
      return { installed: true, version: inspection.version, status: "ready" };
    case "unconfigured":
      return {
        installed: false,
        version: null,
        status: "warning",
        message:
          "Select an ACP Registry agent or configure a local ACP executable before starting a thread.",
      };
    case "not_found":
      return {
        installed: false,
        version: null,
        status: "error",
        message: `ACP Registry does not contain agent '${inspection.agentId}'.`,
      };
    case "unsupported":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message: `ACP Registry agent '${inspection.agentId}' has no compatible distribution for this environment.`,
      };
    case "missing_runner":
      return {
        installed: false,
        version: inspection.version,
        status: "error",
        message:
          inspection.distribution === "local"
            ? "Local ACP executable is not available on this environment's PATH."
            : `ACP executable '${inspection.runner}' is not available on this environment's PATH.`,
      };
    case "unprepared":
      return {
        installed: false,
        version: inspection.version,
        status: "warning",
        message: `ACP Registry agent '${inspection.agentId}' has not been prepared on this environment.`,
      };
    case "failed":
      return {
        installed: false,
        version: null,
        status: "error",
        message: inspection.message,
      };
  }
}

interface SnapshotIdentity {
  readonly instanceId: ProviderInstance["instanceId"];
  readonly displayName: string | undefined;
  readonly accentColor: string | undefined;
  readonly continuationKey: string;
}

function baseSnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly installed: boolean;
    readonly version: string | null;
    readonly status: ServerProvider["status"];
    readonly auth: ServerProvider["auth"];
    readonly documentationUrl?: string;
    readonly message?: string;
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const iconUrl =
    input.settings.source === "local"
      ? null
      : (resolveOfficialAcpRegistryIconUrl(input.probe?.probe.icon) ??
        officialAcpRegistryIconUrlForAgentId(input.settings.agentId));
  return {
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    continuation: { groupKey: input.continuationKey },
    enabled: input.settings.enabled,
    installed: input.installed,
    version: input.version,
    status: input.settings.enabled ? input.status : "disabled",
    auth: { ...input.auth, canLogout: input.auth.canLogout ?? false },
    checkedAt: input.checkedAt,
    setup: {
      canInstall: false,
      ...(input.documentationUrl ? { documentationUrl: input.documentationUrl } : {}),
      canAuthenticate:
        input.installed &&
        (input.probe
          ? input.probe.probe.authMethods.length > 0
          : input.settings.source === "local"
            ? (input.probeError?.authMethods?.length ?? 0) > 0
            : input.settings.agentId.length > 0),
    },
    ...(input.message ? { message: input.message } : {}),
    models: withAudioInput(
      modelsFromDiscovery(input.probe?.probe, input.settings.customModels),
      input.probe?.supportsAudioInput === true,
    ),
    ...(input.probe === undefined
      ? {}
      : {
          nativeSessions: {
            canList: input.probe.probe.sessionManagement.canList,
            canLoad: input.probe.probe.sessionManagement.canLoad,
            canResume: input.probe.probe.sessionManagement.canResume,
            canDelete: input.probe.probe.sessionManagement.canDelete,
          },
          configurableProviders: input.probe.probe.sessionManagement.canConfigureProviders,
        }),
    slashCommands: input.probe?.slashCommands ?? [],
    skills: input.probe?.skills ?? [],
  };
}

function applyAcpRegistryAvailableCommands(
  provider: ServerProvider,
  commands: Option.Option<AcpRegistryAvailableCommands>,
): ServerProvider {
  return Option.match(commands, {
    onNone: () => provider,
    onSome: ({ slashCommands, skills }) => ({ ...provider, slashCommands, skills }),
  });
}

export function applyAcpRegistryLiveConfiguration(
  provider: ServerProvider,
  configuration: AcpRegistryLiveConfiguration,
  customModels: ReadonlyArray<CustomModelSetting>,
  previousModels: ReadonlyArray<ServerProviderModel> = provider.models,
): ServerProvider {
  const { message: _staleProbeMessage, ...snapshot } = provider;
  // session/load may omit models (Kimi returns `{}`); keep the probed list
  // and apply any live option descriptors to it.
  const probedModels = provider.models.filter((model) => !model.isCustom);
  // A cold-start session can report one placeholder model before its catalog
  // settles, while the probe may already have observed the full catalog. A
  // single model enumerated by an explicit select is not that fallback but
  // the agent's deliberate statement, so it wins over the probe catalog.
  const liveCatalogIsProvisional =
    configuration.models.length === 1 &&
    !configuration.modelsFromModelSelect &&
    probedModels.length > 1;
  const useLiveCatalog =
    configuration.models.length > 1 ||
    (configuration.models.length === 1 && !liveCatalogIsProvisional);
  const selectedProbedModelId =
    configuration.currentModelId !== null &&
    probedModels.some((model) => model.slug === configuration.currentModelId)
      ? configuration.currentModelId
      : (probedModels.find((model) => model.isDefault)?.slug ?? null);
  const discovery = useLiveCatalog
    ? configuration
    : {
        ...configuration,
        models: probedModels.map((model) => ({
          id: model.slug,
          name: model.name,
          description: null,
        })),
        currentModelId: selectedProbedModelId,
      };
  return {
    ...snapshot,
    status: provider.enabled ? "ready" : provider.status,
    models: withAudioInput(
      !useLiveCatalog && configuration.configOptions.length === 0
        ? withAcpRegistryDefaultModel(provider.models, selectedProbedModelId)
        : modelsFromDiscovery(
            discovery,
            customModels,
            previousModels.filter((model) => !model.isCustom),
          ),
      configuration.supportsAudioInput === true,
    ),
  };
}

function withAcpRegistryDefaultModel(
  models: ReadonlyArray<ServerProviderModel>,
  currentModelId: string | null,
): ReadonlyArray<ServerProviderModel> {
  if (currentModelId === null) return models;
  let changed = false;
  const next = models.map((model) => {
    if (model.isCustom) return model;
    const isDefault = model.slug === currentModelId;
    if ((model.isDefault ?? false) === isDefault) return model;
    changed = true;
    const { isDefault: _previous, ...rest } = model;
    return isDefault ? { ...rest, isDefault: true } : rest;
  });
  return changed ? next : models;
}

function applyAcpRegistryUrlAuthAction(
  provider: ServerProvider,
  action: Option.Option<NonNullable<ServerProvider["auth"]["action"]>>,
): ServerProvider {
  const { action: _previousAction, ...auth } = provider.auth;
  return {
    ...provider,
    auth: Option.match(action, {
      onNone: () => auth,
      onSome: (nextAction) => ({ ...auth, action: nextAction }),
    }),
  };
}

const buildInitialAcpRegistrySnapshot = Effect.fn("AcpRegistryDriver.buildInitialSnapshot")(
  function* (input: SnapshotIdentity & { readonly settings: AcpRegistrySettings }) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    return baseSnapshot({
      ...input,
      checkedAt,
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: input.settings.enabled
        ? "Checking ACP Registry agent readiness..."
        : "ACP Registry is disabled in T3 Code settings.",
    });
  },
);

export function buildCheckedAcpRegistrySnapshot(
  input: SnapshotIdentity & {
    readonly settings: AcpRegistrySettings;
    readonly checkedAt: string;
    readonly inspection:
      | AcpRegistrySupport.AcpRegistryInspection
      | { readonly status: "failed"; readonly message: string };
    readonly probe?: AcpRegistryConfigurationProbeResult;
    readonly probeError?: AcpRegistryOperationError;
  },
): ServerProvider {
  const readiness = acpRegistrySnapshotReadiness(input.inspection);
  const probeFailed = input.probeError !== undefined;
  const advertisedAuthMethod =
    input.probeError?.reason === "authentication_failed"
      ? (input.probeError.authMethods?.find(
          (method) => method.id === input.settings.authMethodId,
        ) ?? input.probeError.authMethods?.[0])
      : undefined;
  const authenticationMessage = advertisedAuthMethod
    ? advertisedAuthMethod.type === "terminal" && advertisedAuthMethod.command
      ? `Sign in in provider settings using "${advertisedAuthMethod.name}". The login terminal runs on this environment.`
      : advertisedAuthMethod.type === "env_var" &&
          (advertisedAuthMethod.envVarNames?.length ?? 0) > 0
        ? `Set ${advertisedAuthMethod.envVarNames!.join(", ")} under this instance's environment variables in provider settings. T3 Code will detect it on the next provider refresh.`
        : `Sign in in provider settings using "${advertisedAuthMethod.name}".`
    : undefined;
  return baseSnapshot({
    ...input,
    ...(input.inspection.status === "ready" && input.inspection.documentationUrl
      ? { documentationUrl: input.inspection.documentationUrl }
      : {}),
    installed: readiness.installed,
    version:
      input.settings.source === "local"
        ? (input.probe?.probe.agentVersion ?? readiness.version)
        : readiness.version,
    // Failed discovery is a warning: an installed agent may still run real turns.
    status: probeFailed ? "warning" : readiness.status,
    auth: input.probe
      ? {
          // Discovery sessions and an empty auth-method list do not prove sign-in.
          status: "unknown",
          canLogout: input.probe.probe.sessionManagement.canLogout,
        }
      : input.probeError?.reason === "authentication_failed"
        ? {
            status: "unauthenticated",
            ...(advertisedAuthMethod
              ? { type: advertisedAuthMethod.type, label: advertisedAuthMethod.name }
              : {}),
            ...(input.probeError.authAction === undefined
              ? {}
              : { action: input.probeError.authAction }),
          }
        : { status: "unknown" },
    ...(input.probeError
      ? { message: authenticationMessage ?? input.probeError.message }
      : readiness.message
        ? { message: readiness.message }
        : {}),
  });
}

export type AcpRegistryDriverEnv =
  | AcpRegistryAdapterDriverEnv
  | Digest.Digest
  | ProviderHost.ProviderHost;

export const AcpRegistryDriver: ProviderDriver<AcpRegistrySettings, AcpRegistryDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "ACP Registry",
    snapshotOmitsDisplayName: true,
    supportsMultipleInstances: true,
    hasDefaultInstance: false,
  },
  configSchema: AcpRegistrySettings,
  defaultConfig: () => decodeSettings({}),
  create: Effect.fn("AcpRegistryDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const runtimeCoordinator = yield* Effect.serviceOption(
      AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
    );
    if (Option.isSome(runtimeCoordinator)) {
      yield* runtimeCoordinator.value.clearAvailableCommands(instanceId);
      yield* runtimeCoordinator.value.clearLiveConfiguration(instanceId);
      yield* Effect.addFinalizer(() =>
        runtimeCoordinator.value
          .clearAvailableCommands(instanceId)
          .pipe(Effect.andThen(runtimeCoordinator.value.clearLiveConfiguration(instanceId))),
      );
    }
    const random = yield* SecureRandom.SecureRandom;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hostEnvironment = yield* HostProcess.Environment;
    const host = yield* ProviderHost.ProviderHost;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const identity = {
      instanceId,
      displayName,
      accentColor,
      continuationKey: continuationIdentity.continuationKey,
    };
    const effectiveConfig = { ...config, enabled } satisfies AcpRegistrySettings;
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      environment,
      hostEnvironment,
    );
    const closed = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined));
    const evidence = yield* Evidence.make(
      effectiveConfig.source,
      !!effectiveConfig.commandPath,
      (methods): Effect.Effect<void> => Effect.suspend(() => controller.setMethods(methods)),
    );
    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: DRIVER_KIND,
      planSelectionTransition: (transition) => Effect.succeed(acpSelectionTransition(transition)),
      loadModule: () => import("./adapter.ts"),
      create: ({ AcpRegistryAdapterDriver }) =>
        AcpRegistryAdapterDriver.create({
          instanceId,
          displayName,
          accentColor,
          environment,
          enabled,
          config,
        }).pipe(Effect.provideService(Evidence.Observer, evidence.observer)),
    });
    const readinessInput = {
      ...identity,
      settings: effectiveConfig,
      environment: processEnvironment,
    };
    const confirmedAuthentication =
      yield* AcpRegistryAuthenticationState.makeAcpRegistryAuthenticationState({
        cacheDir: host.paths.providerStatusCacheDir,
        instanceId,
        settings: effectiveConfig,
        environment,
        processEnvironment,
      });
    // Refreshes rebuild the snapshot from the probe, so per-model options
    // reported by sessions and probe discovery are kept here and on disk.
    const learnedModelOptions = yield* makeAcpRegistryLearnedModelOptionsStore({
      cacheDir: host.paths.providerStatusCacheDir,
      instanceId,
      settings: effectiveConfig,
    });
    const applyLiveConfiguration = Effect.fn("AcpRegistryDriver.applyLiveConfiguration")(function* (
      provider: ServerProvider,
      configuration: AcpRegistryLiveConfiguration,
    ) {
      const reported = acpRegistryCurrentModelOptions(configuration);
      if (reported !== undefined) {
        yield* learnedModelOptions.learn(reported.modelId, reported.options, "live");
      }
      return withAcpRegistryLearnedModelOptions(
        applyAcpRegistryLiveConfiguration(provider, configuration, effectiveConfig.customModels),
        yield* learnedModelOptions.get,
      );
    });
    // Tracks the latest live revision already applied so restarting enrichSnapshot skips replaying it.
    const lastObservedLiveRevision = yield* Ref.make(0);
    // Retains the last settled catalog so readiness stays populated after a probe clears live state.
    const lastAcceptedCatalog = yield* Ref.make<ReadonlyArray<ServerProviderModel> | null>(null);
    // The model a live session reported as current, kept after a fresh probe clears that session's
    // configuration: the probe runs in the server's directory, which may not choose the same model.
    const lastLiveModelId = yield* Ref.make<string | null>(null);
    const forgetAcceptedCatalog = Ref.set(lastAcceptedCatalog, null).pipe(
      Effect.andThen(Ref.set(lastLiveModelId, null)),
    );
    const enrichmentCache = yield* Ref.make<AcpRegistryEnrichmentCache>({
      generation: 0,
      entry: null,
    });
    const observeLiveRevision = (revision: number) =>
      Ref.update(lastObservedLiveRevision, (current) => Math.max(current, revision));
    const isSyntheticDefaultOnly = (models: ReadonlyArray<ServerProviderModel>) => {
      const builtIn = models.filter((model) => !model.isCustom);
      return builtIn.length === 0 || (builtIn.length === 1 && builtIn[0]?.slug === "default");
    };
    const clearLearnedModels = learnedModelOptions.clear;
    const withLiveRuntimeState = Effect.fn("AcpRegistryDriver.withLiveRuntimeState")(function* (
      input: ServerProvider,
    ) {
      if (input.auth.status === "unauthenticated") {
        yield* confirmedAuthentication.set(false);
        yield* forgetAcceptedCatalog;
      }
      if (input.installed) yield* learnedModelOptions.setVersion(input.version);
      const cached = (yield* Ref.get(enrichmentCache)).entry;
      const provider =
        input.enabled &&
        input.installed &&
        input.auth.status === "unknown" &&
        (yield* confirmedAuthentication.get)
          ? { ...input, auth: { ...input.auth, status: "authenticated" as const } }
          : input;
      const withAcceptedFallback = Effect.fnUntraced(function* (candidate: ServerProvider) {
        const learned = yield* learnedModelOptions.get;
        const accepted = yield* Ref.get(lastAcceptedCatalog);
        if (
          accepted !== null &&
          candidate.enabled &&
          candidate.installed &&
          candidate.auth.status !== "unauthenticated" &&
          isSyntheticDefaultOnly(candidate.models)
        ) {
          const custom = candidate.models.filter((model) => model.isCustom);
          const models = withAudioInput(
            [...accepted, ...custom],
            (cached?.provider.models ?? accepted)[0]?.supportsAudioInput === true,
          );
          return withAcpRegistryLearnedModelOptions({ ...candidate, models }, learned);
        }
        return withAcpRegistryLearnedModelOptions(candidate, learned);
      });
      if (Option.isNone(runtimeCoordinator)) {
        return yield* withAcceptedFallback(provider);
      }
      const coordinator = runtimeCoordinator.value;
      const withCommands = applyAcpRegistryAvailableCommands(
        provider,
        yield* coordinator.getAvailableCommands(instanceId),
      );
      const liveSnapshot = yield* coordinator.getLiveConfigurationWithRevision(instanceId);
      yield* observeLiveRevision(liveSnapshot.revision);
      const base = yield* withAcceptedFallback(withCommands);
      let withConfiguration = yield* Ref.get(lastLiveModelId).pipe(
        Effect.map((modelId) =>
          modelId !== null && base.models.some((model) => !model.isCustom && model.slug === modelId)
            ? { ...base, models: withAcpRegistryDefaultModel(base.models, modelId) }
            : base,
        ),
      );
      if (Option.isSome(liveSnapshot.configuration)) {
        const configuration = liveSnapshot.configuration.value;
        // A provisional probe can keep an older live catalog, but its handshake is newer.
        withConfiguration = yield* applyLiveConfiguration(
          base,
          cached?.probeStartLiveRevision === liveSnapshot.revision
            ? {
                ...configuration,
                supportsAudioInput: cached.provider.models[0]?.supportsAudioInput === true,
              }
            : configuration,
        );
      }
      return applyAcpRegistryUrlAuthAction(
        withConfiguration,
        yield* coordinator.getUrlAuthAction(instanceId),
      );
    });
    const hasRegistryAgent =
      effectiveConfig.enabled &&
      effectiveConfig.source !== "local" &&
      effectiveConfig.agentId.trim().length > 0;
    const clearLiveState = (
      Option.isSome(runtimeCoordinator)
        ? runtimeCoordinator.value
            .clearLiveConfiguration(instanceId)
            .pipe(Effect.andThen(runtimeCoordinator.value.clearAvailableCommands(instanceId)))
        : Effect.void
    ).pipe(Effect.andThen(clearLearnedModels), Effect.andThen(forgetAcceptedCatalog));
    const liveSnapshotSemaphore = yield* Semaphore.make(1);
    const invalidateEnrichmentCache = Ref.update(enrichmentCache, (current) => ({
      generation: current.generation + 1,
      entry: null,
    }));
    const inspectionRef = yield* Ref.make<
      Extract<AcpRegistrySupport.AcpRegistryInspection, { status: "ready" }> | undefined
    >(undefined);
    const reset = (authenticated?: boolean) =>
      evidence
        .reset(authenticated)
        .pipe(Effect.andThen(clearLiveState), Effect.andThen(invalidateEnrichmentCache));
    const checkProvider = Effect.gen(function* () {
      if (!enabled) return yield* buildInitialAcpRegistrySnapshot(readinessInput);
      const result = yield* Effect.result(catalog.inspect(effectiveConfig, processEnvironment));
      const inspection = Result.isSuccess(result)
        ? result.success
        : { status: "failed" as const, message: "Could not inspect the ACP agent." };
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* liveSnapshotSemaphore.withPermit(
        Effect.gen(function* () {
          const ready = inspection.status === "ready" ? inspection : undefined;
          const previous = yield* Ref.getAndSet(inspectionRef, ready);
          if (
            previous &&
            (!ready ||
              previous.version !== ready.version ||
              previous.launchIdentity !== ready.launchIdentity)
          ) {
            yield* reset();
          }
          yield* evidence.observeReadiness(inspection, checkedAt);
          const cached = (yield* Ref.get(enrichmentCache)).entry;
          const provider =
            ready && cached
              ? { ...cached.provider, checkedAt }
              : buildCheckedAcpRegistrySnapshot({ ...readinessInput, inspection, checkedAt });
          return yield* withLiveRuntimeState(provider).pipe(
            Effect.flatMap(evidence.withCapabilities),
          );
        }),
      );
    });
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const clock = yield* Clock.Clock;
    const snapshot = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<AcpRegistrySettings>
    >({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      // Inspection may fetch the registry when its disk cache is missing; creation must not wait on that.
      initialSnapshot: () => buildInitialAcpRegistrySnapshot(readinessInput),
      checkProvider,
      refreshOnInterval: (provider) =>
        provider.auth.status !== "unauthenticated" ||
        clock.currentTimeMillisUnsafe() >=
          (Ref.getUnsafe(enrichmentCache).signedOut?.recheckAt ?? 0),
      enrichSnapshot: Effect.fn("enrichSnapshot")(function* ({ getSnapshot, publishSnapshot }) {
        const refreshIndex = hasRegistryAgent
          ? catalog
              .refreshIndex({
                maxAgeMs: PROBE_SUCCESS_TTL_MS,
                failureBackoffMs: REGISTRY_REFRESH_FAILURE_BACKOFF_MS,
              })
              .pipe(
                Effect.orElseSucceed(() => false),
                Effect.flatMap((refreshed) =>
                  refreshed ? checkProvider.pipe(Effect.flatMap(publishSnapshot)) : Effect.void,
                ),
              )
          : Effect.void;
        if (Option.isNone(runtimeCoordinator)) return yield* refreshIndex;

        const publishLiveCommands = runtimeCoordinator.value.watchAvailableCommands(
          instanceId,
          () =>
            liveSnapshotSemaphore.withPermit(
              Effect.gen(function* () {
                // A runtime change can clear the advertised commands while this update waits.
                const commands = yield* runtimeCoordinator.value.getAvailableCommands(instanceId);
                if (Option.isNone(commands)) return;
                const current = yield* getSnapshot;
                yield* publishSnapshot(applyAcpRegistryAvailableCommands(current, commands));
              }),
            ),
        );
        const publishLiveConfiguration = Ref.get(lastObservedLiveRevision).pipe(
          Effect.flatMap((afterRevision) =>
            runtimeCoordinator.value.watchLiveConfiguration(
              instanceId,
              (configuration, revision) =>
                liveSnapshotSemaphore.withPermit(
                  Effect.gen(function* () {
                    const live =
                      yield* runtimeCoordinator.value.getLiveConfigurationWithRevision(instanceId);
                    // A fresh probe cleared this revision; replaying it would restore a stale catalog.
                    if (live.revision !== revision && Option.isNone(live.configuration)) return;
                    yield* observeLiveRevision(revision);
                    const current = yield* getSnapshot;
                    const updated = yield* applyLiveConfiguration(current, configuration).pipe(
                      Effect.flatMap(evidence.withCapabilities),
                    );
                    if (configuration.models.length > 0) {
                      const builtIn = updated.models.filter((model) => !model.isCustom);
                      if (
                        builtIn.length > 1 ||
                        (builtIn.length === 1 && configuration.modelsFromModelSelect === true)
                      ) {
                        yield* Ref.set(lastAcceptedCatalog, builtIn);
                      }
                      yield* evidence.catalog(
                        yield* evidence.observer.revision,
                        "session",
                        configuration.models.length,
                        configuration.modelsFromModelSelect === true,
                      );
                    }
                    const now = yield* Clock.currentTimeMillis;
                    yield* Ref.update(enrichmentCache, (cache) => {
                      const next = updateAcpRegistryEnrichmentCache({
                        cache,
                        configuration,
                        customModels: effectiveConfig.customModels,
                        now,
                      });
                      // Session activity hints at a sign-in outside T3 Code but does not prove one,
                      // so the next interval checks and the auth status stays until then.
                      return next.signedOut === undefined
                        ? next
                        : { ...next, signedOut: { ...next.signedOut, recheckAt: now } };
                    });
                    yield* publishSnapshot(updated);
                  }),
                ),
              { afterRevision },
            ),
          ),
        );
        const publishUrlAuthAction = runtimeCoordinator.value.watchUrlAuthAction(
          instanceId,
          (action) =>
            liveSnapshotSemaphore.withPermit(
              getSnapshot.pipe(
                Effect.flatMap((current) =>
                  publishSnapshot(
                    applyAcpRegistryUrlAuthAction(current, Option.fromNullishOr(action)),
                  ),
                ),
              ),
            ),
        );
        yield* Effect.all(
          [refreshIndex, publishLiveCommands, publishLiveConfiguration, publishUrlAuthAction],
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build the ACP Registry provider snapshot.",
            cause,
          }),
      ),
    );

    const sessionPages = yield* makeAcpRegistrySessionPages.pipe(
      Effect.provideService(SecureRandom.SecureRandom, random),
    );
    const provideAcpManagementServices = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        AcpRegistrySupport.AcpRegistryCatalog | ChildProcessSpawner.ChildProcessSpawner
      >,
    ): Effect.Effect<A, E> => {
      const provided = effect.pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      return Option.isSome(runtimeCoordinator)
        ? provided.pipe(
            Effect.provideService(
              AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
              runtimeCoordinator.value,
            ),
          )
        : provided;
    };

    const { makeAcpRegistryAuth } = yield* Effect.tryPromise({
      try: () => import("./auth.ts"),
      catch: (cause) =>
        new ProviderDriverError({
          driver: DRIVER_KIND,
          instanceId,
          detail: "Could not load ACP Registry authentication.",
          cause,
        }),
    });
    const controller = yield* makeAcpRegistryAuth({
      instanceId,
      settings: effectiveConfig,
      cwd: host.paths.cwd,
      environment: processEnvironment,
      onChanged: (authenticated) =>
        confirmedAuthentication
          .set(authenticated)
          .pipe(
            Effect.andThen(liveSnapshotSemaphore.withPermit(reset(authenticated))),
            Effect.andThen(snapshot.refresh),
            Effect.asVoid,
          ),
    }).pipe(
      Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(SecureRandom.SecureRandom, random),
    );
    const auth = {
      ...controller,
      invalidate: (controller.invalidate ?? Effect.void).pipe(
        Effect.andThen(confirmedAuthentication.set(false)),
        Effect.andThen(liveSnapshotSemaphore.withPermit(reset())),
        Effect.andThen(snapshot.refresh),
        Effect.asVoid,
      ),
    };

    const setupPermit = yield* Semaphore.make(1);
    const loadConfiguration = Effect.fn("AcpRegistryDriver.loadConfiguration")(function* (
      expected: string,
    ): Effect.fn.Return<AcpLoadConfigurationResult> {
      const cleanup = yield* Ref.make<AcpLoadConfigurationResult["cleanup"]>("unneeded");
      const work = Effect.gen(function* (): Effect.fn.Return<
        AcpLoadConfigurationResult["outcome"],
        never,
        import("effect/Scope").Scope
      > {
        if (!enabled || (yield* evidence.observer.revision) !== expected) return "changed";
        const inspection = yield* Ref.get(inspectionRef);
        if (!inspection?.launchIdentity || !catalog.resolvePrepared) return "unprepared";
        const environment = providerProbeEnvironment(processEnvironment);
        const resolved = yield* Effect.result(
          catalog.resolvePrepared(
            effectiveConfig,
            host.paths.cwd,
            environment,
            inspection.launchIdentity,
          ),
        );
        if (Result.isFailure(resolved)) return "unprepared";
        if (!resolved.success || (yield* evidence.observer.revision) !== expected) return "changed";
        const start = Option.isSome(runtimeCoordinator)
          ? (yield* runtimeCoordinator.value.getLiveConfigurationWithRevision(instanceId)).revision
          : 0;
        const generation = (yield* Ref.get(enrichmentCache)).generation;
        const prepared = resolved.success;
        let initialized = false;
        const discovery = yield* loadProbe("probe_failed").pipe(
          Effect.flatMap(({ probeAcpRegistryConfiguration }) =>
            probeAcpRegistryConfiguration({
              instanceId,
              settings: effectiveConfig,
              cwd: host.paths.cwd,
              environment,
              setup: {
                prepared,
                cleanup,
                initialized: (result, methods) => {
                  initialized = true;
                  return evidence.observer.initialized(expected, "setup", result, methods);
                },
              },
            }),
          ),
          Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.result,
        );
        return yield* liveSnapshotSemaphore.withPermit(
          Effect.gen(function* (): Effect.fn.Return<AcpLoadConfigurationResult["outcome"]> {
            const cache = yield* Ref.get(enrichmentCache);
            if ((yield* evidence.observer.revision) !== expected || cache.generation !== generation)
              return "changed";
            const checkedAt = DateTime.formatIso(yield* DateTime.now);
            if (Result.isFailure(discovery)) {
              const requiresAuth = discovery.failure.reason === "authentication_failed";
              yield* evidence.observer.failed(
                expected,
                requiresAuth ? "auth" : initialized ? "session" : "initialize",
                requiresAuth ? "auth_required" : "unavailable",
              );
              if (!requiresAuth) return "failed";
              yield* confirmedAuthentication.set(false);
              yield* clearLiveState;
            }
            const provider = buildCheckedAcpRegistrySnapshot({
              ...readinessInput,
              checkedAt,
              inspection,
              ...(Result.isSuccess(discovery)
                ? { probe: discovery.success }
                : { probeError: discovery.failure }),
            });
            if (Result.isSuccess(discovery)) {
              const count = discovery.success.probe.models.length;
              const explicit = discovery.success.modelsFromModelSelect === true;
              if (count > 1 || (count === 1 && explicit)) {
                if (Option.isSome(runtimeCoordinator)) {
                  const live =
                    yield* runtimeCoordinator.value.getLiveConfigurationWithRevision(instanceId);
                  if (live.revision !== start) return "changed";
                  if (Option.isSome(live.configuration))
                    yield* Ref.set(lastLiveModelId, live.configuration.value.currentModelId);
                  yield* runtimeCoordinator.value.clearLiveConfigurationIfRevision(
                    instanceId,
                    start,
                  );
                }
                yield* Ref.set(
                  lastAcceptedCatalog,
                  provider.models.filter((model) => !model.isCustom),
                );
              }
              yield* evidence.catalog(expected, "setup", count, explicit);
            }
            const completedAt = yield* Clock.currentTimeMillis;
            const signedOut =
              provider.auth.status === "unauthenticated"
                ? cache.signedOut && completedAt < cache.signedOut.recheckAt
                  ? cache.signedOut
                  : (() => {
                      const probes = (cache.signedOut?.probes ?? 0) + 1;
                      const delay = Math.min(
                        SIGNED_OUT_RECHECK_MS * (2 ** Math.min(probes - 1, 10) - 1),
                        SIGNED_OUT_RECHECK_MAX_MS,
                      );
                      return { probes, recheckAt: completedAt + delay };
                    })()
                : provider.status === "ready"
                  ? undefined
                  : cache.signedOut;
            const provisionalProbes = hasProvisionalCatalog(provider)
              ? (cache.entry?.provisionalProbes ?? 0) + 1
              : 0;
            yield* Ref.set(enrichmentCache, {
              generation,
              signedOut,
              entry: {
                provider,
                probeStartLiveRevision: start,
                provisionalProbes,
                expiresAt: completedAt + acpRegistryProbeTtlMs(provider, provisionalProbes),
              },
            });
            return Result.isFailure(discovery) ? "auth_required" : "loaded";
          }),
        );
      }).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: "25 seconds",
          orElse: () => Effect.succeed("timeout" as const),
        }),
      );
      const guarded = Option.isSome(runtimeCoordinator)
        ? runtimeCoordinator.value.runBackgroundProbe(
            effectiveConfig.source === "local" ? `local:${instanceId}` : effectiveConfig.agentId,
            work,
          )
        : work.pipe(Effect.asSome);
      const outcome = yield* guarded.pipe(
        Effect.map((result) => Option.getOrElse(result, () => "busy" as const)),
        Effect.tap((value) =>
          value === "loaded" || value === "auth_required" ? snapshot.refresh : Effect.void,
        ),
        Effect.raceFirst(Deferred.await(closed).pipe(Effect.as("changed" as const))),
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () => Effect.succeed("timeout" as const),
        }),
        setupPermit.withPermitsIfAvailable(1),
        Effect.map((result) => Option.getOrElse(result, () => "busy" as const)),
      );
      if (outcome === "timeout") yield* evidence.observer.failed(expected, "session", "timeout");
      return { outcome, cleanup: yield* Ref.get(cleanup) };
    });
    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      auth,
      snapshot: {
        ...snapshot,
        refresh: snapshot.refresh.pipe(Effect.tap(() => controller.refreshMethods ?? Effect.void)),
      },
      invalidateCaches: hasRegistryAgent ? catalog.invalidateIndex() : Effect.void,
      orchestrationAdapter,
      textGeneration: yield* makeLazyProviderTextGeneration({
        driver: DRIVER_KIND,
        load: Effect.promise(() => import("./textGeneration.ts")).pipe(
          Effect.flatMap(({ makeAcpRegistryTextGeneration }) =>
            makeAcpRegistryTextGeneration({
              instanceId,
              settings: effectiveConfig,
              environment: processEnvironment,
            }),
          ),
        ),
      }),
      acpSessionManagement: {
        readEvidence: evidence.read.pipe(
          Effect.zipWith(snapshot.getSnapshot, (sample, provider) => ({
            ...sample,
            auth:
              sample.auth === "unknown" && provider.auth.status === "authenticated"
                ? ("authenticated" as const)
                : sample.auth,
          })),
        ),
        loadConfiguration,
        listSessions: (input) =>
          provideAcpManagementServices(
            sessionPages.list(input, (cursor) =>
              loadProbe("probe_failed").pipe(
                Effect.flatMap(({ listAcpRegistrySessions }) =>
                  listAcpRegistrySessions({
                    instanceId,
                    settings: effectiveConfig,
                    cwd: input.cwd,
                    environment: processEnvironment,
                    ...(cursor === undefined ? {} : { cursor }),
                  }),
                ),
              ),
            ),
          ),
        deleteSession: ({ cwd, sessionId }) =>
          provideAcpManagementServices(
            loadProbe("session_delete_failed").pipe(
              Effect.flatMap(({ deleteAcpRegistrySession }) =>
                deleteAcpRegistrySession({
                  instanceId,
                  settings: effectiveConfig,
                  cwd,
                  environment: processEnvironment,
                  sessionId,
                }),
              ),
            ),
          ).pipe(Effect.tap(() => sessionPages.forgetSession(sessionId))),
        listProviders: (cwd) =>
          provideAcpManagementServices(
            loadProbe("providers_list_failed").pipe(
              Effect.flatMap(({ listAcpRegistryProviders }) =>
                listAcpRegistryProviders({
                  instanceId,
                  settings: effectiveConfig,
                  cwd,
                  environment: processEnvironment,
                }),
              ),
            ),
          ),
        setProvider: ({ cwd, providerId, apiType, baseUrl, headers }) =>
          provideAcpManagementServices(
            loadProbe("provider_configuration_failed").pipe(
              Effect.flatMap(({ setAcpRegistryProvider }) =>
                setAcpRegistryProvider({
                  instanceId,
                  settings: effectiveConfig,
                  cwd,
                  environment: processEnvironment,
                  providerId,
                  apiType,
                  baseUrl,
                  ...(headers === undefined ? {} : { headers }),
                }),
              ),
            ),
          ).pipe(
            Effect.tap(() =>
              liveSnapshotSemaphore.withPermit(
                (Option.isSome(runtimeCoordinator)
                  ? runtimeCoordinator.value.clearLiveConfiguration(instanceId)
                  : Effect.void
                ).pipe(
                  Effect.andThen(forgetAcceptedCatalog),
                  Effect.andThen(invalidateEnrichmentCache),
                  Effect.andThen(evidence.reset()),
                ),
              ),
            ),
          ),
        disableProvider: ({ cwd, providerId }) =>
          provideAcpManagementServices(
            loadProbe("provider_configuration_failed").pipe(
              Effect.flatMap(({ disableAcpRegistryProvider }) =>
                disableAcpRegistryProvider({
                  instanceId,
                  settings: effectiveConfig,
                  cwd,
                  environment: processEnvironment,
                  providerId,
                }),
              ),
            ),
          ).pipe(
            Effect.tap(() =>
              liveSnapshotSemaphore.withPermit(
                (Option.isSome(runtimeCoordinator)
                  ? runtimeCoordinator.value.clearLiveConfiguration(instanceId)
                  : Effect.void
                ).pipe(
                  Effect.andThen(forgetAcceptedCatalog),
                  Effect.andThen(invalidateEnrichmentCache),
                  Effect.andThen(evidence.reset()),
                ),
              ),
            ),
          ),
        logout: (cwd) => {
          const logout = loadProbe("logout_failed").pipe(
            Effect.flatMap(({ logoutAcpRegistry }) =>
              logoutAcpRegistry({
                instanceId,
                settings: effectiveConfig,
                cwd,
                environment: processEnvironment,
              }),
            ),
            Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.tap(() => confirmedAuthentication.set(false)),
            Effect.tap(() =>
              liveSnapshotSemaphore.withPermit(
                invalidateEnrichmentCache.pipe(
                  Effect.andThen(evidence.reset()),
                  Effect.andThen(forgetAcceptedCatalog),
                  Effect.andThen(clearLearnedModels),
                  Effect.andThen(
                    Option.isSome(runtimeCoordinator)
                      ? Effect.all(
                          [
                            runtimeCoordinator.value.clearAvailableCommands(instanceId),
                            runtimeCoordinator.value.clearLiveConfiguration(instanceId),
                          ],
                          { concurrency: "unbounded", discard: true },
                        )
                      : Effect.void,
                  ),
                ),
              ),
            ),
          );
          return Option.isSome(runtimeCoordinator)
            ? logout.pipe(
                Effect.provideService(
                  AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
                  runtimeCoordinator.value,
                ),
              )
            : logout;
        },
      },
    } satisfies ProviderInstance;
  }),
};
