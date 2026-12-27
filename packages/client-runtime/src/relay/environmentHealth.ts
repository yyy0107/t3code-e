import type {
  RelayClientEnvironmentRecord,
  RelayEnvironmentMetrics,
} from "@t3tools/contracts/relay";
import * as Option from "effect/Option";
import { msg, part, select, type M, type Msg } from "gt-i18n";

import { formatRelativeTimeSentence, type ElapsedUnit } from "../relativeTime.ts";
import type { RelayDiscoveredEnvironment } from "./discovery.ts";

export type RelayEnvironmentHealthState = "online" | "offline" | "checking" | "unknown";

export interface RelayEnvironmentHealthInfo {
  readonly state: RelayEnvironmentHealthState;
  readonly latencyMs: number | null;
  readonly onlineSince: string | null;
  readonly offlineSince: string | null;
  readonly lastSeenAt: string | null;
  readonly metrics: RelayEnvironmentMetrics | null;
}

export interface RelayEnvironmentMetricDisplay {
  readonly cpu: string | null;
  readonly temperature: string | null;
  readonly memory: string | null;
  readonly disk: string | null;
}

function normalizeLatencyMs(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function normalizeFiniteRange(
  value: number | null | undefined,
  min: number,
  max: number,
  decimals = 1,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    return null;
  }
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeNonNegativeInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function normalizeRelayEnvironmentMetrics(
  raw: RelayEnvironmentMetrics | null | undefined,
): RelayEnvironmentMetrics | null {
  if (!raw) return null;
  const cpuPercent = normalizeFiniteRange(raw.cpuPercent, 0, 100, 1);
  const cpuTemperatureC = normalizeFiniteRange(raw.cpuTemperatureC, 0, 150, 1);
  const memoryTotalBytes = normalizeNonNegativeInt(raw.memoryTotalBytes);
  const rawMemoryUsed = normalizeNonNegativeInt(raw.memoryUsedBytes);
  const memoryUsedBytes =
    memoryTotalBytes !== null && memoryTotalBytes > 0 && rawMemoryUsed !== null
      ? Math.min(memoryTotalBytes, rawMemoryUsed)
      : null;
  const diskTotalBytes = normalizeNonNegativeInt(raw.diskTotalBytes);
  const rawDiskUsed = normalizeNonNegativeInt(raw.diskUsedBytes);
  const diskUsedBytes =
    diskTotalBytes !== null && diskTotalBytes > 0 && rawDiskUsed !== null
      ? Math.min(diskTotalBytes, rawDiskUsed)
      : null;
  const hasAny =
    cpuPercent !== null ||
    cpuTemperatureC !== null ||
    (memoryUsedBytes !== null && memoryTotalBytes !== null) ||
    (diskUsedBytes !== null && diskTotalBytes !== null);
  if (!hasAny) return null;
  return {
    sampledAt: raw.sampledAt,
    cpuPercent,
    cpuTemperatureC,
    memoryUsedBytes,
    memoryTotalBytes: memoryUsedBytes !== null ? memoryTotalBytes : null,
    diskUsedBytes,
    diskTotalBytes: diskUsedBytes !== null ? diskTotalBytes : null,
  };
}

function pickFresherMetrics(
  preferred: RelayEnvironmentMetrics | null,
  fallback: RelayEnvironmentMetrics | null,
): RelayEnvironmentMetrics | null {
  if (preferred === null) return fallback;
  if (fallback === null) return preferred;
  const preferredTs = Date.parse(preferred.sampledAt);
  const fallbackTs = Date.parse(fallback.sampledAt);
  if (!Number.isNaN(preferredTs) && !Number.isNaN(fallbackTs) && fallbackTs > preferredTs) {
    return fallback;
  }
  return preferred;
}

/** Combines relay-list metadata with live discovery status into one client-facing health summary. */
export function resolveRelayEnvironmentHealth(
  environment: RelayClientEnvironmentRecord,
  discovered: RelayDiscoveredEnvironment | undefined,
): RelayEnvironmentHealthInfo {
  const statusResponse = discovered ? Option.getOrNull(discovered.status) : null;
  const state: RelayEnvironmentHealthState =
    discovered?.availability === "online" || discovered?.availability === "offline"
      ? discovered.availability
      : environment.status !== undefined
        ? environment.status
        : discovered?.availability === "checking"
          ? "checking"
          : "unknown";

  const latencyMs =
    state === "online"
      ? normalizeLatencyMs(
          statusResponse?.latencyMs ?? discovered?.latencyMs ?? environment.latencyMs,
        )
      : null;

  const lastSeenAt = statusResponse?.lastSeenAt ?? environment.lastSeenAt ?? null;
  const onlineSince =
    state === "online" ? (statusResponse?.onlineSince ?? environment.onlineSince ?? null) : null;
  const offlineSince =
    state === "offline"
      ? (statusResponse?.offlineSince ?? environment.offlineSince ?? lastSeenAt)
      : null;
  const metrics =
    state === "online"
      ? pickFresherMetrics(
          normalizeRelayEnvironmentMetrics(statusResponse?.metrics),
          normalizeRelayEnvironmentMetrics(environment.metrics),
        )
      : null;

  return {
    state,
    latencyMs,
    onlineSince,
    offlineSince,
    lastSeenAt,
    metrics,
  };
}

export function relayEnvironmentStatusLabel(
  state: RelayEnvironmentHealthState,
  resolve: M,
): string {
  switch (state) {
    case "online":
      return resolve(msg("Online"));
    case "offline":
      return resolve(msg("Offline"));
    case "checking":
      return resolve(msg("Checking…"));
    case "unknown":
      return resolve(msg("Status unavailable"));
  }
}

export function formatRelayLatencyMs(latencyMs: number | null): string | null {
  const normalized = normalizeLatencyMs(latencyMs);
  return normalized === null ? null : `${normalized} ms`;
}

export const onlineForDuration = ({ unit, count }: ElapsedUnit): string | Msg =>
  msg`Online ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }}m`,
      hours: part`${{ count }}h`,
      other: part`${{ count }}d`,
    },
  )}`;

export function formatRelayOnlineDuration(
  onlineSince: string | null,
  resolve: M,
  nowMs?: number,
): string | null {
  if (!onlineSince) return null;
  const formatted = formatRelativeTimeSentence(onlineSince, onlineForDuration, resolve, nowMs);
  return formatted.length > 0 ? formatted : null;
}

export const offlineForDuration = ({ unit, count }: ElapsedUnit): string | Msg =>
  msg`Offline ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }}m`,
      hours: part`${{ count }}h`,
      other: part`${{ count }}d`,
    },
  )}`;

export function formatRelayOfflineDuration(
  offlineSince: string | null,
  resolve: M,
  nowMs?: number,
): string | null {
  if (!offlineSince) return null;
  const formatted = formatRelativeTimeSentence(offlineSince, offlineForDuration, resolve, nowMs);
  return formatted.length > 0 ? formatted : null;
}

function formatRelayStatusTimestamp(
  isoTimestamp: string | null,
  locale: string | undefined,
): string | null {
  if (!isoTimestamp) return null;
  const timestamp = Date.parse(isoTimestamp);
  if (Number.isNaN(timestamp)) return null;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
}

export function formatRelayOnlineTimestamp(
  onlineSince: string | null,
  locale: string | undefined,
): string | null {
  return formatRelayStatusTimestamp(onlineSince, locale);
}

export function formatRelayOnlineSince(
  onlineSince: string | null,
  locale: string | undefined,
  resolve: M,
): string | null {
  const formatted = formatRelayOnlineTimestamp(onlineSince, locale);
  return formatted === null ? null : resolve(msg`Online since ${{ time: formatted }}`);
}

export function formatRelayOfflineTimestamp(
  offlineSince: string | null,
  locale: string | undefined,
): string | null {
  return formatRelayStatusTimestamp(offlineSince, locale);
}

export function formatRelayOfflineSince(
  offlineSince: string | null,
  locale: string | undefined,
  resolve: M,
): string | null {
  const formatted = formatRelayOfflineTimestamp(offlineSince, locale);
  return formatted === null ? null : resolve(msg`Offline since ${{ time: formatted }}`);
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

function scaleBytes(bytes: number): { readonly scaled: number; readonly unitIndex: number } {
  let value = Math.max(0, bytes);
  let unitIndex = 0;
  while (value >= 1_024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1_024;
    unitIndex += 1;
  }
  return { scaled: value, unitIndex };
}

function formatCompactNumber(value: number): string {
  if (value >= 100) return String(Math.round(value));
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatRelayMetricsBytePair(
  usedBytes: number,
  totalBytes: number,
): { readonly usage: string; readonly percent: number } {
  const safeTotal = Math.max(1, totalBytes);
  const safeUsed = Math.min(safeTotal, Math.max(0, usedBytes));
  const percent = Math.round((safeUsed / safeTotal) * 100);
  const used = scaleBytes(safeUsed);
  const total = scaleBytes(safeTotal);
  const usage =
    used.unitIndex === total.unitIndex
      ? `${formatCompactNumber(used.scaled)}/${formatCompactNumber(total.scaled)} ${BYTE_UNITS[total.unitIndex]}`
      : `${formatCompactNumber(used.scaled)} ${BYTE_UNITS[used.unitIndex]}/${formatCompactNumber(total.scaled)} ${BYTE_UNITS[total.unitIndex]}`;
  return { usage, percent };
}

export function formatRelayEnvironmentMetricsDisplay(
  metrics: RelayEnvironmentMetrics | null,
  options: {
    readonly resolve: M;
    readonly includePercentages?: boolean;
  },
): RelayEnvironmentMetricDisplay | null {
  if (metrics === null) return null;
  const { resolve, includePercentages = false } = options;
  const cpu = metrics.cpuPercent === null ? null : `CPU ${Math.round(metrics.cpuPercent)}%`;
  const temperature =
    metrics.cpuTemperatureC !== undefined && metrics.cpuTemperatureC !== null
      ? `${Math.round(metrics.cpuTemperatureC)}°C`
      : null;
  let memory: string | null = null;
  if (
    metrics.memoryUsedBytes !== null &&
    metrics.memoryTotalBytes !== null &&
    metrics.memoryTotalBytes > 0
  ) {
    const pair = formatRelayMetricsBytePair(metrics.memoryUsedBytes, metrics.memoryTotalBytes);
    memory = includePercentages
      ? resolve(msg`RAM ${{ usage: pair.usage }} (${{ percent: pair.percent }}%)`)
      : resolve(msg`RAM ${{ usage: pair.usage }}`);
  }
  let disk: string | null = null;
  if (
    metrics.diskUsedBytes !== undefined &&
    metrics.diskUsedBytes !== null &&
    metrics.diskTotalBytes !== undefined &&
    metrics.diskTotalBytes !== null &&
    metrics.diskTotalBytes > 0
  ) {
    const pair = formatRelayMetricsBytePair(metrics.diskUsedBytes, metrics.diskTotalBytes);
    disk = includePercentages
      ? resolve(msg`Disk ${{ usage: pair.usage }} (${{ percent: pair.percent }}%)`)
      : resolve(msg`Disk ${{ usage: pair.usage }}`);
  }
  if (cpu === null && temperature === null && memory === null && disk === null) {
    return null;
  }
  return { cpu, temperature, memory, disk };
}

export function formatRelayEnvironmentMetricsLines(
  metrics: RelayEnvironmentMetrics | null,
  options: {
    readonly resolve: M;
    readonly includePercentages?: boolean;
  },
): ReadonlyArray<string> {
  const display = formatRelayEnvironmentMetricsDisplay(metrics, options);
  if (display === null) return [];
  const lines: Array<string> = [];
  const computeLine = [display.cpu, display.temperature].filter(Boolean).join(" · ");
  if (computeLine.length > 0) lines.push(computeLine);
  const storageLine = [display.memory, display.disk].filter(Boolean).join(" · ");
  if (storageLine.length > 0) lines.push(storageLine);
  return lines;
}

export function formatRelayEnvironmentHealthLines(
  health: RelayEnvironmentHealthInfo,
  options: {
    readonly locale?: string;
    readonly nowMs?: number;
    readonly resolve: M;
  },
): ReadonlyArray<string> {
  const { locale, nowMs, resolve } = options;
  if (health.state === "online") {
    const duration = formatRelayOnlineDuration(health.onlineSince, resolve, nowMs);
    const latency = formatRelayLatencyMs(health.latencyMs);
    const status = duration ?? relayEnvironmentStatusLabel("online", resolve);
    const statusLine = latency ? `${status} · ${latency}` : status;
    const sinceLine = formatRelayOnlineSince(health.onlineSince, locale, resolve);
    const metricsLines = formatRelayEnvironmentMetricsLines(health.metrics, { resolve });
    return [statusLine, ...(sinceLine ? [sinceLine] : []), ...metricsLines];
  }
  if (health.state === "offline") {
    const duration = formatRelayOfflineDuration(health.offlineSince, resolve, nowMs);
    const statusLine = duration ?? relayEnvironmentStatusLabel("offline", resolve);
    const sinceLine = formatRelayOfflineSince(health.offlineSince, locale, resolve);
    return sinceLine ? [statusLine, sinceLine] : [statusLine];
  }
  return [relayEnvironmentStatusLabel(health.state, resolve)];
}

export function formatRelayEnvironmentHealthSummary(
  health: RelayEnvironmentHealthInfo,
  options: {
    readonly locale?: string;
    readonly nowMs?: number;
    readonly resolve: M;
  },
): string {
  const { locale, nowMs, resolve } = options;
  if (health.state === "online") {
    const latency = formatRelayLatencyMs(health.latencyMs);
    const duration = formatRelayOnlineDuration(health.onlineSince, resolve, nowMs);
    const timestamp = formatRelayOnlineTimestamp(health.onlineSince, locale);
    const status = duration ?? relayEnvironmentStatusLabel("online", resolve);
    const parts = [status];
    if (latency) parts.push(latency);
    if (timestamp) {
      parts.push(duration ? timestamp : resolve(msg`Online since ${{ time: timestamp }}`));
    }
    return parts.join(" · ");
  }
  if (health.state === "offline") {
    const duration = formatRelayOfflineDuration(health.offlineSince, resolve, nowMs);
    const timestamp = formatRelayOfflineTimestamp(health.offlineSince, locale);
    if (duration && timestamp) return `${duration} · ${timestamp}`;
    if (duration) return duration;
    if (timestamp) return resolve(msg`Offline since ${{ time: timestamp }}`);
    return relayEnvironmentStatusLabel("offline", resolve);
  }
  return relayEnvironmentStatusLabel(health.state, resolve);
}
