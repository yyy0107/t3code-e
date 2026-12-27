import {
  AcpCapabilityProbeError,
  type AcpCapabilityProbeInput,
  type AcpCapabilityReport,
} from "@t3tools/contracts/acpRegistry";
import type { AcpCapabilityEvidence } from "@t3tools/provider-core/server/driver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

export class AcpCapabilityProbe extends Context.Service<
  AcpCapabilityProbe,
  {
    readonly read: (
      input: AcpCapabilityProbeInput,
    ) => Effect.Effect<AcpCapabilityReport, AcpCapabilityProbeError>;
  }
>()("t3/provider/AcpCapabilityProbe") {}

function report(
  { instanceId }: AcpCapabilityProbeInput,
  enabled: boolean,
  sample: AcpCapabilityEvidence,
  now: DateTime.Utc,
): AcpCapabilityReport {
  const checkedAt = DateTime.formatIso(now);
  const stamp = (at: string, ttl = 900_000) => {
    const age = DateTime.toEpochMillis(now) - Date.parse(at);
    return { at, stale: !(age >= 0 && age < ttl) };
  };
  const { executable, handshake, catalog, lastFailure } = sample;
  return {
    instanceId,
    checkedAt,
    enabled,
    source: sample.source,
    revision: sample.revision,
    executable: enabled && executable ? { ...stamp(executable.at), state: executable.state } : null,
    handshake:
      enabled && handshake
        ? {
            ...stamp(handshake.at),
            origin: handshake.origin,
            protocol: handshake.protocol,
            list: handshake.list,
            load: handshake.load,
            resume: handshake.resume,
            delete: handshake.delete,
            image: handshake.image,
            audio: handshake.audio,
            httpMcp: handshake.httpMcp,
            acpMcp: handshake.acpMcp,
          }
        : null,
    auth: enabled ? sample.auth : "unknown",
    authCheckedAt: enabled ? sample.authCheckedAt : null,
    catalog:
      enabled && catalog
        ? {
            ...stamp(catalog.at, catalog.state === "provisional" ? 30_000 : undefined),
            origin: catalog.origin,
            state: catalog.state,
            count: Math.min(65535, catalog.count),
          }
        : null,
    mcpConfigSentAt: enabled ? sample.mcpConfigSentAt : null,
    t3ToolObservedAt: enabled ? sample.t3ToolObservedAt : null,
    lastFailure:
      enabled && lastFailure
        ? { ...stamp(lastFailure.at), stage: lastFailure.stage, reason: lastFailure.reason }
        : null,
  };
}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const read = Effect.fn("AcpCapabilityProbe.read")(
    function* (input: AcpCapabilityProbeInput) {
      const instance = yield* registry.getInstance(input.instanceId);
      const evidence = instance?.acpSessionManagement?.readEvidence;
      if (instance?.driverKind !== "acpRegistry" || !evidence)
        return yield* new AcpCapabilityProbeError({ reason: "unavailable" });
      const sample = yield* evidence;
      if (
        (yield* evidence).revision !== sample.revision ||
        (yield* registry.getInstance(input.instanceId)) !== instance
      )
        return yield* new AcpCapabilityProbeError({ reason: "changed" });
      return report(input, instance.enabled, sample, yield* DateTime.now);
    },
    Effect.timeoutOrElse({
      duration: "500 millis",
      orElse: () => Effect.fail(new AcpCapabilityProbeError({ reason: "timeout" })),
    }),
  );
  return AcpCapabilityProbe.of({ read });
});
export const layer = Layer.effect(AcpCapabilityProbe, make);
