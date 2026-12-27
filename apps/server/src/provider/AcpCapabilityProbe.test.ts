import { it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AcpCapabilityEvidence, ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import * as AcpCapabilityProbe from "./AcpCapabilityProbe.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

const INSTANCE_ID = ProviderInstanceId.make("acpRegistry_hermes");
const CODEX_ID = ProviderInstanceId.make("codex");
const REV_1 = "11111111-1111-4111-8111-111111111111";
const REV_2 = "22222222-2222-4222-8222-222222222222";

function makeEvidence(overrides?: Partial<AcpCapabilityEvidence>): AcpCapabilityEvidence {
  return {
    revision: REV_1,
    source: "local",
    executable: { at: "1970-01-01T00:00:00.000Z", state: "found" },
    handshake: {
      at: "1970-01-01T00:00:00.000Z",
      origin: "session",
      protocol: "v2",
      list: "advertised",
      load: "advertised",
      resume: "not_advertised",
      delete: "advertised",
      image: "advertised",
      audio: "not_advertised",
      httpMcp: "advertised",
      acpMcp: "not_advertised",
    },
    auth: "authenticated",
    authCheckedAt: "1970-01-01T00:00:00.000Z",
    catalog: {
      at: "1970-01-01T00:00:00.000Z",
      origin: "session",
      state: "reported",
      count: 70_000,
    },
    mcpConfigSentAt: "1970-01-01T00:00:00.000Z",
    t3ToolObservedAt: "1970-01-01T00:00:00.000Z",
    lastFailure: null,
    ...overrides,
  };
}

function makeInstance(options: {
  readonly instanceId?: ProviderInstanceId;
  readonly driverKind?: ProviderDriverKind;
  readonly enabled?: boolean;
  readonly readEvidence?: Effect.Effect<AcpCapabilityEvidence>;
}): ProviderInstance {
  return {
    instanceId: options.instanceId ?? INSTANCE_ID,
    driverKind: options.driverKind ?? ProviderDriverKind.make("acpRegistry"),
    enabled: options.enabled ?? true,
    ...(options.readEvidence === undefined
      ? {}
      : {
          acpSessionManagement: {
            readEvidence: options.readEvidence,
            listSessions: () => Effect.die("unused"),
            deleteSession: () => Effect.die("unused"),
            listProviders: () => Effect.die("unused"),
            setProvider: () => Effect.die("unused"),
            disableProvider: () => Effect.die("unused"),
            logout: () => Effect.die("unused"),
          },
        }),
  } as unknown as ProviderInstance;
}

function probeLayer(
  getInstance: (instanceId: ProviderInstanceId) => Effect.Effect<ProviderInstance | undefined>,
) {
  return AcpCapabilityProbe.layer.pipe(
    Layer.provide(
      Layer.succeed(
        ProviderInstanceRegistry.ProviderInstanceRegistry,
        ProviderInstanceRegistry.ProviderInstanceRegistry.of({
          getInstance,
        } as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]),
      ),
    ),
  );
}

describe("AcpCapabilityProbe", () => {
  it.effect(
    "projects read-only evidence without external dependencies, caps counts, and computes staleness",
    () => {
      const instance = makeInstance({ readEvidence: Effect.succeed(makeEvidence()) });
      return Effect.gen(function* () {
        const probe = yield* AcpCapabilityProbe.AcpCapabilityProbe;
        const fresh = yield* probe.read({ instanceId: INSTANCE_ID });
        expect(fresh.enabled).toBe(true);
        expect(fresh.source).toBe("local");
        expect(fresh.revision).toBe(REV_1);
        expect(fresh.executable).toEqual({
          at: "1970-01-01T00:00:00.000Z",
          stale: false,
          state: "found",
        });
        expect(fresh.catalog).toEqual({
          at: "1970-01-01T00:00:00.000Z",
          stale: false,
          origin: "session",
          state: "reported",
          count: 65535,
        });
        expect(Buffer.byteLength(JSON.stringify(fresh), "utf8")).toBeLessThanOrEqual(2048);

        yield* TestClock.adjust("15 minutes");
        const stale = yield* probe.read({ instanceId: INSTANCE_ID });
        expect(stale.executable?.stale).toBe(true);
        expect(stale.handshake?.stale).toBe(true);
        expect(stale.catalog?.stale).toBe(true);
      }).pipe(
        Effect.provide(
          probeLayer((id) => Effect.succeed(id === INSTANCE_ID ? instance : undefined)),
        ),
      );
    },
  );

  it.effect("fails with timeout at 500ms without leaking work", () => {
    const instance = makeInstance({ readEvidence: Effect.never });
    return Effect.gen(function* () {
      const probe = yield* AcpCapabilityProbe.AcpCapabilityProbe;
      const fiber = yield* Effect.forkChild(Effect.result(probe.read({ instanceId: INSTANCE_ID })));
      yield* TestClock.adjust("499 millis");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 millis");
      const outcome = yield* Fiber.join(fiber);
      expect(Result.isFailure(outcome)).toBe(true);
      if (Result.isFailure(outcome)) {
        expect(outcome.failure.reason).toBe("timeout");
      }
    }).pipe(Effect.provide(probeLayer(() => Effect.succeed(instance))));
  });

  it.effect(
    "fails with unavailable for missing or non-ACP instances and returns empty evidence when disabled",
    () => {
      const disabledInstance = makeInstance({
        enabled: false,
        readEvidence: Effect.succeed(makeEvidence()),
      });
      const codexInstance = makeInstance({
        instanceId: CODEX_ID,
        driverKind: ProviderDriverKind.make("codex"),
      });
      return Effect.gen(function* () {
        const probe = yield* AcpCapabilityProbe.AcpCapabilityProbe;
        const missing = yield* Effect.result(
          probe.read({ instanceId: ProviderInstanceId.make("acpRegistry_missing") }),
        );
        expect(Result.isFailure(missing) && missing.failure.reason).toBe("unavailable");

        const nonAcp = yield* Effect.result(probe.read({ instanceId: CODEX_ID }));
        expect(Result.isFailure(nonAcp) && nonAcp.failure.reason).toBe("unavailable");

        const disabled = yield* probe.read({ instanceId: INSTANCE_ID });
        expect(disabled.enabled).toBe(false);
        expect(disabled.executable).toBeNull();
        expect(disabled.handshake).toBeNull();
        expect(disabled.catalog).toBeNull();
        expect(disabled.auth).toBe("unknown");
        expect(disabled.mcpConfigSentAt).toBeNull();
        expect(disabled.t3ToolObservedAt).toBeNull();
      }).pipe(
        Effect.provide(
          probeLayer((id) =>
            Effect.succeed(
              id === INSTANCE_ID ? disabledInstance : id === CODEX_ID ? codexInstance : undefined,
            ),
          ),
        ),
      );
    },
  );

  it.effect("fails with changed when evidence revision changes between reads", () =>
    Effect.gen(function* () {
      const revisionRef = yield* Ref.make(REV_1);
      const firstReadDone = yield* Deferred.make<void>();
      const allowSecondRead = yield* Deferred.make<void>();
      let reads = 0;
      const readEvidence = Effect.gen(function* () {
        const call = ++reads;
        if (call === 1) {
          const rev = yield* Ref.get(revisionRef);
          yield* Deferred.succeed(firstReadDone, undefined);
          return makeEvidence({ revision: rev });
        }
        yield* Deferred.await(allowSecondRead);
        return makeEvidence({ revision: yield* Ref.get(revisionRef) });
      });
      const instance = makeInstance({ readEvidence });
      const layer = probeLayer(() => Effect.succeed(instance));
      const outcome = yield* Effect.gen(function* () {
        const probe = yield* AcpCapabilityProbe.AcpCapabilityProbe;
        const fiber = yield* Effect.forkChild(
          Effect.result(probe.read({ instanceId: INSTANCE_ID })),
        );
        yield* Deferred.await(firstReadDone);
        yield* Ref.set(revisionRef, REV_2);
        yield* Deferred.succeed(allowSecondRead, undefined);
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(layer));
      expect(Result.isFailure(outcome) && outcome.failure.reason).toBe("changed");
    }),
  );
});
