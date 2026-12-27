import type { AcpRegistryProbeAuthMethod } from "@t3tools/contracts/acpRegistry";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { AcpCapabilityEvidence } from "@t3tools/provider-core/server/driver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { InitializeResponse } from "effect-acp/compat";
import type { AcpRegistryInspection } from "./AcpRegistrySupport.ts";

type Evidence = AcpCapabilityEvidence;
type Origin = NonNullable<Evidence["handshake"]>["origin"];
type Failure = NonNullable<Evidence["lastFailure"]>;
type Inspection = AcpRegistryInspection | { readonly status: "failed" };
const empty = (revision: string, source: Evidence["source"]): Evidence => ({
  revision,
  source,
  executable: null,
  handshake: null,
  catalog: null,
  auth: "unknown",
  authCheckedAt: null,
  mcpConfigSentAt: null,
  t3ToolObservedAt: null,
  lastFailure: null,
});

export class Observer extends Context.Service<
  Observer,
  {
    readonly revision: Effect.Effect<string>;
    readonly initialized: (
      revision: string,
      origin: Origin,
      result: InitializeResponse,
      methods: ReadonlyArray<AcpRegistryProbeAuthMethod>,
    ) => Effect.Effect<void>;
    readonly failed: (
      revision: string,
      stage: Failure["stage"],
      reason: Failure["reason"],
    ) => Effect.Effect<void>;
    readonly newSession: (revision: string) => Effect.Effect<{
      readonly sent: Effect.Effect<void>;
      readonly called: Effect.Effect<void>;
    }>;
  }
>()("@t3tools/provider-acp-registry/server/capabilityEvidence/Observer") {}

export const make = Effect.fn("AcpCapabilityEvidence.make")(function* (
  source: Evidence["source"],
  override: boolean,
  setMethods: (
    methods: ReadonlyArray<AcpRegistryProbeAuthMethod> | undefined,
  ) => Effect.Effect<void>,
) {
  const random = yield* SecureRandom.SecureRandom;
  const next = random.uuidV4().pipe(Effect.orDie);
  const ref = yield* Ref.make(empty(yield* next, source));
  const read = Ref.get(ref);
  const revision = read.pipe(Effect.map((value) => value.revision));
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  let latestSession = 0;
  let management:
    | { canLogout: boolean; configurableProviders: boolean; canAuthenticate: boolean }
    | undefined;
  const reset = Effect.fn("AcpCapabilityEvidence.reset")(function* (authenticated?: boolean) {
    const replacement = empty(yield* next, source);
    const at = yield* now;
    management = undefined;
    yield* Ref.update(ref, (prior): Evidence => ({
      ...replacement,
      executable: prior.executable,
      ...(authenticated === undefined
        ? {}
        : {
            auth: authenticated ? ("authenticated" as const) : ("unknown" as const),
            authCheckedAt: authenticated ? at : null,
          }),
    }));
    yield* setMethods(undefined);
  });
  const observeReadiness = (inspection: Inspection, at: string) =>
    Ref.update(ref, (prior): Evidence => {
      const state =
        inspection.status === "ready"
          ? !override && (inspection.distribution === "npx" || inspection.distribution === "uvx")
            ? "runner_only"
            : "found"
          : inspection.status === "missing_runner"
            ? "missing"
            : inspection.status === "failed"
              ? "unknown"
              : inspection.status;
      return {
        ...prior,
        executable: { at, state },
        lastFailure:
          state === "found" || state === "runner_only"
            ? prior.lastFailure?.stage === "executable"
              ? null
              : prior.lastFailure
            : { at, stage: "executable", reason: state === "missing" ? "missing" : "unavailable" },
      };
    });
  const failed = Effect.fn("AcpCapabilityEvidence.failed")(function* (
    expected: string,
    stage: Failure["stage"],
    reason: Failure["reason"],
  ) {
    const at = yield* now;
    yield* Ref.update(ref, (prior): Evidence =>
      prior.revision !== expected
        ? prior
        : {
            ...prior,
            lastFailure: { at, stage, reason },
            ...(reason === "auth_required"
              ? { auth: "unauthenticated" as const, authCheckedAt: at }
              : {}),
          },
    );
  });
  const observer = Observer.of({
    revision,
    failed,
    initialized: Effect.fn("AcpCapabilityEvidence.initialized")(
      function* (expected, origin, result, methods) {
        const at = yield* now;
        if ((yield* revision) !== expected) return;
        const caps = result.agentCapabilities;
        const sessions = caps?.sessionCapabilities;
        const protocol =
          result.protocolVersion === 1 ? "v1" : result.protocolVersion === 2 ? "v2" : "other";
        const flag = (value: boolean | undefined): NonNullable<Evidence["handshake"]>["image"] =>
          protocol === "other" ? "unknown" : value ? "advertised" : "not_advertised";
        management = {
          canLogout: caps?.auth?.logout != null,
          configurableProviders: caps?.providers != null,
          canAuthenticate: methods.length > 0,
        };
        yield* Ref.update(ref, (prior): Evidence => ({
          ...prior,
          handshake: {
            at,
            origin,
            protocol,
            list: flag(sessions?.list != null),
            load: flag(caps?.loadSession),
            resume: flag(sessions?.resume != null),
            delete: flag(sessions?.delete != null),
            image: flag(caps?.promptCapabilities?.image),
            audio: flag(caps?.promptCapabilities?.audio),
            httpMcp: flag(caps?.mcpCapabilities?.http),
            acpMcp: flag(caps?.mcpCapabilities?.acp),
          },
          lastFailure: prior.lastFailure?.stage === "initialize" ? null : prior.lastFailure,
        }));
        yield* setMethods(methods);
      },
    ),
    newSession: Effect.fn("AcpCapabilityEvidence.newSession")(function* (expected) {
      if ((yield* revision) !== expected) return { sent: Effect.void, called: Effect.void };
      const index = ++latestSession;
      yield* Ref.update(ref, (value) => ({
        ...value,
        mcpConfigSentAt: null,
        t3ToolObservedAt: null,
      }));
      const mark = (key: "mcpConfigSentAt" | "t3ToolObservedAt") =>
        now.pipe(
          Effect.flatMap((at) =>
            Ref.update(ref, (value) =>
              value.revision === expected && latestSession === index && value[key] === null
                ? { ...value, [key]: at }
                : value,
            ),
          ),
        );
      return { sent: mark("mcpConfigSentAt"), called: mark("t3ToolObservedAt") };
    }),
  });
  const catalog = Effect.fn("AcpCapabilityEvidence.catalog")(function* (
    expected: string,
    origin: Origin,
    count: number,
    explicit: boolean,
  ) {
    if (!count) return;
    const at = yield* now;
    const state = count === 1 && !explicit ? "provisional" : "reported";
    yield* Ref.update(ref, (prior): Evidence =>
      prior.revision !== expected ||
      (prior.catalog?.state === "reported" && state === "provisional")
        ? prior
        : {
            ...prior,
            catalog: { at, origin, count: Math.min(count, 65535), state },
            lastFailure: prior.lastFailure?.stage === "catalog" ? null : prior.lastFailure,
          },
    );
  });
  const withCapabilities = (provider: ServerProvider): Effect.Effect<ServerProvider> =>
    read.pipe(
      Effect.map(({ handshake }) => {
        if (!handshake || !management || !provider.installed) return provider;
        return {
          ...provider,
          auth: { ...provider.auth, canLogout: management.canLogout },
          configurableProviders: management.configurableProviders,
          setup: {
            canInstall: false,
            ...provider.setup,
            canAuthenticate: management.canAuthenticate,
          },
          nativeSessions: {
            canList: handshake.list === "advertised",
            canLoad: handshake.load === "advertised",
            canResume: handshake.resume === "advertised",
            canDelete: handshake.delete === "advertised",
          },
        };
      }),
    );
  return { read, reset, observer, observeReadiness, catalog, withCapabilities };
});
