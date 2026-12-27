import type { RelayEnvironmentMetrics } from "@t3tools/contracts/relay";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type * as HostResources from "../resourceTelemetry/HostResources.ts";
import { readHostCpuTemperatureCelsius } from "../resourceTelemetry/HostTemperature.ts";

function resolveDiskTotals(
  snapshot: HostResourcesSnapshot,
): { readonly usedBytes: number; readonly totalBytes: number } | null {
  const free = snapshot.diskFreeBytes ?? null;
  const total = snapshot.diskTotalBytes ?? null;
  if (total !== null && free !== null && total > 0) {
    const clampedFree = Math.min(total, Math.max(0, free));
    return {
      usedBytes: Math.max(0, total - clampedFree),
      totalBytes: total,
    };
  }
  const disks = snapshot.disks ?? [];
  if (disks.length === 0) return null;
  const primary = disks.find((disk) => disk.isT3Storage && disk.totalBytes > 0) ?? disks[0];
  if (!primary || primary.totalBytes <= 0) return null;
  const clampedFree = Math.min(primary.totalBytes, Math.max(0, primary.freeBytes));
  return {
    usedBytes: Math.max(0, primary.totalBytes - clampedFree),
    totalBytes: primary.totalBytes,
  };
}

export function buildHostRelayMetrics(
  snapshot: HostResourcesSnapshot,
  cpuTemperatureC: number | null,
): RelayEnvironmentMetrics {
  const cpuPercent =
    snapshot.cpuUtilization === null
      ? null
      : Math.round(Math.min(1, Math.max(0, snapshot.cpuUtilization)) * 1_000) / 10;
  const memoryTotalBytes = snapshot.totalMemoryBytes > 0 ? snapshot.totalMemoryBytes : null;
  const memoryUsedBytes =
    memoryTotalBytes === null
      ? null
      : Math.max(
          0,
          memoryTotalBytes - Math.min(memoryTotalBytes, Math.max(0, snapshot.availableMemoryBytes)),
        );
  const disk = resolveDiskTotals(snapshot);
  return {
    sampledAt: DateTime.formatIso(DateTime.makeUnsafe(snapshot.sampledAt)),
    cpuPercent,
    cpuTemperatureC,
    memoryUsedBytes,
    memoryTotalBytes,
    diskUsedBytes: disk ? disk.usedBytes : null,
    diskTotalBytes: disk ? disk.totalBytes : null,
  };
}

export const readHostRelayMetrics = (
  hostResources: Context.Service.Shape<typeof HostResources.HostResources> | null,
  refresh = false,
): Effect.Effect<RelayEnvironmentMetrics | null> => {
  if (hostResources === null) return Effect.succeed(null);
  return Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const env = yield* HostProcess.Environment;
    const [snapshot, cpuTemperatureC] = yield* Effect.all(
      [
        (refresh ? hostResources.refresh : hostResources.read).pipe(
          Effect.timeoutOption("2 seconds"),
          Effect.map((result) => (result._tag === "Some" ? result.value : null)),
          Effect.catchCause(() => Effect.succeed(null)),
        ),
        Effect.promise(() => readHostCpuTemperatureCelsius({ platform, env, refresh })).pipe(
          Effect.timeoutOption("2 seconds"),
          Effect.map((result) => (result._tag === "Some" ? result.value : null)),
          Effect.catchCause(() => Effect.succeed(null)),
        ),
      ],
      { concurrency: "unbounded" },
    );
    return snapshot === null ? null : buildHostRelayMetrics(snapshot, cpuTemperatureC);
  });
};
