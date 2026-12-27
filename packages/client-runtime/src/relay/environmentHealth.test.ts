import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import type { RelayDiscoveredEnvironment } from "./discovery.ts";
import {
  formatRelayEnvironmentHealthLines,
  formatRelayEnvironmentHealthSummary,
  formatRelayEnvironmentMetricsDisplay,
  formatRelayEnvironmentMetricsLines,
  formatRelayLatencyMs,
  formatRelayOfflineDuration,
  formatRelayOnlineDuration,
  formatRelayOnlineSince,
  resolveRelayEnvironmentHealth,
} from "./environmentHealth.ts";

function makeEnvironment(
  overrides: Partial<RelayClientEnvironmentRecord> = {},
): RelayClientEnvironmentRecord {
  return {
    environmentId: EnvironmentId.make("env-1"),
    label: "Mac Mini",
    endpoint: {
      httpBaseUrl: "http://47.100.0.130/v1/t/env-1",
      wsBaseUrl: "ws://47.100.0.130/v1/t/env-1/ws",
      providerKind: "t3_relay",
    },
    linkedAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
  };
}

describe("resolveRelayEnvironmentHealth", () => {
  it("uses relay-reported tunnel status, latency, and onlineSince before discovery finishes", () => {
    const env = makeEnvironment({
      status: "online",
      latencyMs: 23.6,
      lastSeenAt: "2026-12-27T01:00:00.000Z",
      onlineSince: "2026-12-27T00:30:00.000Z",
      offlineSince: null,
    });
    const discovered: RelayDiscoveredEnvironment = {
      environment: env,
      availability: "checking",
      latencyMs: null,
      status: Option.none(),
      error: Option.none(),
    };

    const health = resolveRelayEnvironmentHealth(env, discovered);
    expect(health).toEqual({
      state: "online",
      latencyMs: 24,
      onlineSince: "2026-12-27T00:30:00.000Z",
      offlineSince: null,
      lastSeenAt: "2026-12-27T01:00:00.000Z",
      metrics: null,
    });
    expect(formatRelayLatencyMs(health.latencyMs)).toBe("24 ms");
    const nowMs = Date.parse("2026-12-27T02:30:00.000Z");
    expect(formatRelayOnlineDuration(health.onlineSince, mSource, nowMs)).toBe("Online 2h");
    expect(formatRelayOnlineSince(health.onlineSince, "en-US", mSource)).toContain("Online since ");
    expect(
      formatRelayEnvironmentHealthSummary(health, {
        locale: "en-US",
        nowMs,
        resolve: mSource,
      }),
    ).toContain("Online 2h · 24 ms · ");
    const lines = formatRelayEnvironmentHealthLines(health, {
      locale: "en-US",
      nowMs,
      resolve: mSource,
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Online 2h · 24 ms");
    expect(lines[1]).toContain("Online since ");
  });

  it("omits onlineSince details when relay does not report onlineSince", () => {
    const env = makeEnvironment({
      status: "online",
      latencyMs: 24,
      lastSeenAt: "2026-12-27T01:00:00.000Z",
      offlineSince: null,
    });

    const health = resolveRelayEnvironmentHealth(env, undefined);
    expect(health.onlineSince).toBeNull();
    expect(formatRelayEnvironmentHealthSummary(health, { resolve: mSource })).toBe(
      "Online · 24 ms",
    );
    expect(formatRelayEnvironmentHealthLines(health, { resolve: mSource })).toEqual([
      "Online · 24 ms",
    ]);
  });

  it("prefers live discovery status, latency, and onlineSince over stale relay list metadata", () => {
    const env = makeEnvironment({
      status: "online",
      latencyMs: 80,
      onlineSince: "2026-12-27T00:00:00.000Z",
    });
    const discovered: RelayDiscoveredEnvironment = {
      environment: env,
      availability: "online",
      latencyMs: 42,
      status: Option.some({
        environmentId: env.environmentId,
        endpoint: env.endpoint,
        status: "online",
        checkedAt: "2026-12-27T01:05:00.000Z",
        latencyMs: 19,
        lastSeenAt: "2026-12-27T01:05:00.000Z",
        onlineSince: "2026-12-27T01:00:00.000Z",
        offlineSince: null,
      }),
      error: Option.none(),
    };

    const health = resolveRelayEnvironmentHealth(env, discovered);
    expect(health.state).toBe("online");
    expect(health.latencyMs).toBe(19);
    expect(health.onlineSince).toBe("2026-12-27T01:00:00.000Z");
  });

  it("resolves offline duration and timestamp and clears latency and onlineSince when offline", () => {
    const env = makeEnvironment({
      status: "offline",
      latencyMs: 15,
      lastSeenAt: "2026-12-27T00:00:00.000Z",
      onlineSince: "2026-12-26T23:00:00.000Z",
      offlineSince: "2026-12-27T00:30:00.000Z",
    });

    const health = resolveRelayEnvironmentHealth(env, undefined);
    expect(health).toEqual({
      state: "offline",
      latencyMs: null,
      onlineSince: null,
      offlineSince: "2026-12-27T00:30:00.000Z",
      lastSeenAt: "2026-12-27T00:00:00.000Z",
      metrics: null,
    });
    const nowMs = Date.parse("2026-12-27T02:30:00.000Z");
    expect(formatRelayOfflineDuration(health.offlineSince, mSource, nowMs)).toBe("Offline 2h");
    expect(
      formatRelayEnvironmentHealthSummary(health, {
        locale: "en-US",
        nowMs,
        resolve: mSource,
      }),
    ).toContain("Offline 2h · ");
    const lines = formatRelayEnvironmentHealthLines(health, {
      locale: "en-US",
      nowMs,
      resolve: mSource,
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Offline 2h");
    expect(lines[1]).toContain("Offline since ");
  });

  it("falls back to checking when neither relay nor discovery has a settled status", () => {
    const env = makeEnvironment();
    const discovered: RelayDiscoveredEnvironment = {
      environment: env,
      availability: "checking",
      latencyMs: null,
      status: Option.none(),
      error: Option.none(),
    };

    const health = resolveRelayEnvironmentHealth(env, discovered);
    expect(health).toEqual({
      state: "checking",
      latencyMs: null,
      onlineSince: null,
      offlineSince: null,
      lastSeenAt: null,
      metrics: null,
    });
  });

  it("resolves and formats CPU, temperature, memory, and disk metrics when online and clears them offline", () => {
    const GiB = 1024 ** 3;
    const env = makeEnvironment({
      status: "online",
      latencyMs: 32,
      onlineSince: "2026-12-27T00:30:00.000Z",
      metrics: {
        sampledAt: "2026-12-27T01:00:00.000Z",
        cpuPercent: 18.4,
        cpuTemperatureC: 54.2,
        memoryUsedBytes: Math.round(10.2 * GiB),
        memoryTotalBytes: 16 * GiB,
        diskUsedBytes: 182 * GiB,
        diskTotalBytes: 460 * GiB,
      },
    });
    const health = resolveRelayEnvironmentHealth(env, undefined);
    expect(health.metrics).not.toBeNull();
    expect(
      formatRelayEnvironmentMetricsDisplay(health.metrics, {
        resolve: mSource,
        includePercentages: true,
      }),
    ).toEqual({
      cpu: "CPU 18%",
      temperature: "54°C",
      memory: "RAM 10.2/16 GB (64%)",
      disk: "Disk 182/460 GB (40%)",
    });
    expect(formatRelayEnvironmentMetricsLines(health.metrics, { resolve: mSource })).toEqual([
      "CPU 18% · 54°C",
      "RAM 10.2/16 GB · Disk 182/460 GB",
    ]);

    const offlineHealth = resolveRelayEnvironmentHealth(
      { ...env, status: "offline", offlineSince: "2026-12-27T01:05:00.000Z" },
      undefined,
    );
    expect(offlineHealth.metrics).toBeNull();
  });
});
