import {
  Check,
  Copy,
  Cpu,
  HardDrive,
  KeyRound,
  Laptop,
  MemoryStick,
  Radio,
  RefreshCw,
  Smartphone,
  Thermometer,
  Trash2,
  Unlink,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../api";
import {
  Badge,
  Button,
  ConfirmDialog,
  copyToClipboard,
  EmptyState,
  useToast,
} from "../components/ui";
import { useI18n } from "../i18n";
import type {
  DeviceItem,
  EnvironmentItem,
  HostMetrics,
  ProbeResult,
  SessionItem,
} from "../types";

const METRIC_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

function scaleMetricBytes(bytes: number): { scaled: number; unitIndex: number } {
  let value = Math.max(0, bytes);
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < METRIC_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return { scaled: value, unitIndex };
}

function formatCompactValue(value: number): string {
  if (value >= 100) return String(Math.round(value));
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatMetricBytePair(usedBytes: number, totalBytes: number): { usage: string; percent: number } {
  const safeTotal = Math.max(1, totalBytes);
  const safeUsed = Math.min(safeTotal, Math.max(0, usedBytes));
  const percent = Math.round((safeUsed / safeTotal) * 100);
  const used = scaleMetricBytes(safeUsed);
  const total = scaleMetricBytes(safeTotal);
  const usage =
    used.unitIndex === total.unitIndex
      ? `${formatCompactValue(used.scaled)}/${formatCompactValue(total.scaled)} ${METRIC_UNITS[total.unitIndex]}`
      : `${formatCompactValue(used.scaled)} ${METRIC_UNITS[used.unitIndex]}/${formatCompactValue(total.scaled)} ${METRIC_UNITS[total.unitIndex]}`;
  return { usage, percent };
}

function resolveHostMetrics(env: EnvironmentItem, probe?: ProbeResult): HostMetrics | null {
  if (probe) {
    return probe.status === "online" ? (probe.metrics ?? env.metrics ?? null) : null;
  }
  if (env.providerKind === "t3_relay" && env.tunnelConnected === false) {
    return null;
  }
  return env.metrics ?? null;
}

type SubTab = "hosts" | "mobile" | "sessions";

type ConfirmTarget =
  | { kind: "host"; item: EnvironmentItem }
  | { kind: "device"; item: DeviceItem }
  | { kind: "session"; item: SessionItem }
  | null;

export function DevicesSessionsView() {
  const { t, formatDateTime, formatRelativeTime } = useI18n();
  const { toast } = useToast();

  const [subTab, setSubTab] = useState<SubTab>("hosts");
  const [environments, setEnvironments] = useState<EnvironmentItem[]>([]);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>(
    {},
  );
  const [probingIds, setProbingIds] = useState<Record<string, boolean>>({});
  const [probingAll, setProbingAll] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget>(null);
  const [mutating, setMutating] = useState(false);

  const loadAll = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const [envRes, devRes, sessRes] = await Promise.all([
          api.getEnvironments(),
          api.getDevices(),
          api.getSessions(),
        ]);
        setEnvironments(envRes.environments);
        setDevices(devRes.devices);
        setSessions(sessRes.sessions);
      } catch (err) {
        toast(
          err instanceof ApiError ? err.message : t("common.errorLoad"),
          "error",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t, toast],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const handleProbeOne = async (envId: string) => {
    setProbingIds((prev) => ({ ...prev, [envId]: true }));
    try {
      const result = await api.probeEnvironment(envId);
      setProbeResults((prev) => ({ ...prev, [envId]: result }));
    } catch (err) {
      setProbeResults((prev) => ({
        ...prev,
        [envId]: {
          environmentId: envId,
          status: "offline",
          latencyMs: null,
          checkedAt: new Date().toISOString(),
          error: err instanceof ApiError ? err.message : String(err),
        },
      }));
    } finally {
      setProbingIds((prev) => ({ ...prev, [envId]: false }));
    }
  };

  const handleProbeAll = async () => {
    if (environments.length === 0) return;
    setProbingAll(true);
    const nextProbing: Record<string, boolean> = {};
    for (const env of environments) {
      nextProbing[env.environmentId] = true;
    }
    setProbingIds((prev) => ({ ...prev, ...nextProbing }));

    let online = 0;
    let offline = 0;

    await Promise.allSettled(
      environments.map(async (env) => {
        try {
          const result = await api.probeEnvironment(env.environmentId);
          if (result.status === "online") online += 1;
          else offline += 1;
          setProbeResults((prev) => ({ ...prev, [env.environmentId]: result }));
        } catch (err) {
          offline += 1;
          setProbeResults((prev) => ({
            ...prev,
            [env.environmentId]: {
              environmentId: env.environmentId,
              status: "offline",
              latencyMs: null,
              checkedAt: new Date().toISOString(),
              error: err instanceof ApiError ? err.message : String(err),
            },
          }));
        } finally {
          setProbingIds((prev) => ({ ...prev, [env.environmentId]: false }));
        }
      }),
    );

    setProbingAll(false);
    toast(t("hosts.probeAllDone", { online, offline }), "info");
  };

  const handleCopyUrl = async (id: string, url: string) => {
    const ok = await copyToClipboard(url);
    if (ok) {
      setCopiedId(id);
      toast(t("hosts.copiedUrl"), "success");
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1800);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmTarget) return;
    setMutating(true);
    try {
      if (confirmTarget.kind === "host") {
        await api.deleteEnvironment(confirmTarget.item.environmentId);
        setEnvironments((prev) =>
          prev.filter(
            (e) => e.environmentId !== confirmTarget.item.environmentId,
          ),
        );
        toast(t("hosts.unlinked"), "success");
      } else if (confirmTarget.kind === "device") {
        await api.deleteDevice(confirmTarget.item.deviceId);
        setDevices((prev) =>
          prev.filter((d) => d.deviceId !== confirmTarget.item.deviceId),
        );
        toast(t("mobile.removed"), "success");
      } else if (confirmTarget.kind === "session") {
        await api.deleteSession(confirmTarget.item.id);
        setSessions((prev) =>
          prev.filter((s) => s.id !== confirmTarget.item.id),
        );
        toast(t("sessions.kicked"), "success");
      }
      setConfirmTarget(null);
    } catch (err) {
      toast(
        err instanceof ApiError ? err.message : t("common.errorLoad"),
        "error",
      );
    } finally {
      setMutating(false);
    }
  };

  const tabs: Array<{ id: SubTab; label: string; count: number; icon: typeof Laptop }> = [
    {
      id: "hosts",
      label: t("devices.tabHosts"),
      count: environments.length,
      icon: Laptop,
    },
    {
      id: "mobile",
      label: t("devices.tabMobile"),
      count: devices.length,
      icon: Smartphone,
    },
    {
      id: "sessions",
      label: t("devices.tabSessions"),
      count: sessions.length,
      icon: KeyRound,
    },
  ];

  const confirmDialogProps = (() => {
    if (!confirmTarget) return null;
    if (confirmTarget.kind === "host") {
      return {
        title: t("hosts.unlinkTitle"),
        message: t("hosts.unlinkMessage", {
          name: confirmTarget.item.label || confirmTarget.item.environmentId,
        }),
        confirmLabel: t("hosts.unlink"),
      };
    }
    if (confirmTarget.kind === "device") {
      return {
        title: t("mobile.removeTitle"),
        message: t("mobile.removeMessage", {
          name: confirmTarget.item.label || confirmTarget.item.deviceId,
        }),
        confirmLabel: t("mobile.remove"),
      };
    }
    return {
      title: t("sessions.kickTitle"),
      message: t("sessions.kickMessage", {
        name: confirmTarget.item.deviceLabel || confirmTarget.item.id,
      }),
      confirmLabel: t("sessions.kick"),
    };
  })();

  return (
    <div className="space-y-5">
      {/* Header & actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          {t("devices.title")}
        </h1>
        <div className="flex items-center gap-2">
          {subTab === "hosts" && environments.length > 0 && (
            <Button
              variant="primary"
              size="sm"
              loading={probingAll}
              onClick={() => void handleProbeAll()}
            >
              <Radio className="h-3.5 w-3.5" />
              {probingAll ? t("hosts.probing") : t("hosts.probeAll")}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            loading={refreshing}
            onClick={() => void loadAll(true)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t("common.refresh")}
          </Button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-zinc-200/80 pb-3 dark:border-zinc-800/80">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                  : "bg-transparent text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-100"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              <span
                className={`tabular-nums rounded-full px-1.5 py-0.25 text-[10px] ${
                  active
                    ? "bg-white/20 text-white dark:bg-zinc-900/20 dark:text-zinc-950"
                    : "bg-zinc-200/80 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Panel container */}
      <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60">
        {loading ? (
          <div className="p-8 text-center text-xs text-zinc-500">
            {t("common.loading")}
          </div>
        ) : subTab === "hosts" ? (
          environments.length === 0 ? (
            <EmptyState
              icon={<Laptop className="h-4 w-4" />}
              title={t("hosts.emptyTitle")}
              description={t("hosts.emptyDesc")}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200/70 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/40 dark:text-zinc-400">
                    <th className="px-4 py-2.5">{t("hosts.label")}</th>
                    <th className="px-3 py-2.5">{t("hosts.endpoints")}</th>
                    <th className="px-3 py-2.5">{t("hosts.provider")}</th>
                    <th className="px-3 py-2.5">{t("hosts.resources")}</th>
                    <th className="px-3 py-2.5">{t("hosts.reachability")}</th>
                    <th className="px-3 py-2.5">{t("common.updatedAt")}</th>
                    <th className="px-4 py-2.5 text-right">{t("common.actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                  {environments.map((env) => {
                    const probe = probeResults[env.environmentId];
                    const probing = !!probingIds[env.environmentId];
                    const metrics = resolveHostMetrics(env, probe);
                    const ramPair =
                      metrics &&
                      metrics.memoryUsedBytes !== null &&
                      metrics.memoryTotalBytes !== null &&
                      metrics.memoryTotalBytes > 0
                        ? formatMetricBytePair(metrics.memoryUsedBytes, metrics.memoryTotalBytes)
                        : null;
                    const diskPair =
                      metrics &&
                      metrics.diskUsedBytes !== undefined &&
                      metrics.diskUsedBytes !== null &&
                      metrics.diskTotalBytes !== undefined &&
                      metrics.diskTotalBytes !== null &&
                      metrics.diskTotalBytes > 0
                        ? formatMetricBytePair(metrics.diskUsedBytes, metrics.diskTotalBytes)
                        : null;
                    return (
                      <tr
                        key={env.environmentId}
                        className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-zinc-900 dark:text-zinc-100">
                            {env.label || env.environmentId}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                              {env.environmentId}
                            </span>
                            {env.holdWebhooksWhileOffline && (
                              <Badge variant="neutral">
                                {t("hosts.holdWebhooks")}
                              </Badge>
                            )}
                            {env.liveActivitiesEnabled && (
                              <Badge variant="info">
                                {t("hosts.liveActivities")}
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5">
                            <code
                              className="max-w-[220px] truncate rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                              title={env.httpBaseUrl}
                            >
                              {env.httpBaseUrl || "—"}
                            </code>
                            {env.httpBaseUrl && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopyUrl(
                                    env.environmentId,
                                    env.httpBaseUrl,
                                  )
                                }
                                title={t("common.copy")}
                                className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                              >
                                {copiedId === env.environmentId ? (
                                  <Check className="h-3 w-3 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            )}
                          </div>
                          {env.wsBaseUrl && (
                            <div
                              className="mt-0.5 max-w-[240px] truncate font-mono text-[10px] text-zinc-400 dark:text-zinc-500"
                              title={env.wsBaseUrl}
                            >
                              {env.wsBaseUrl}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <Badge variant="neutral">
                            {env.providerKind || "direct"}
                          </Badge>
                        </td>
                        <td className="px-3 py-3">
                          {metrics ? (
                            <div className="flex flex-col gap-1 text-[11px] text-zinc-600 tabular-nums dark:text-zinc-300">
                              {(metrics.cpuPercent !== null ||
                                (metrics.cpuTemperatureC !== undefined &&
                                  metrics.cpuTemperatureC !== null)) && (
                                <div className="flex flex-wrap items-center gap-2">
                                  {metrics.cpuPercent !== null && (
                                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                                      <Cpu className="h-3 w-3 text-zinc-400" />
                                      CPU {Math.round(metrics.cpuPercent)}%
                                    </span>
                                  )}
                                  {metrics.cpuTemperatureC !== undefined &&
                                    metrics.cpuTemperatureC !== null && (
                                      <span className="inline-flex items-center gap-1 whitespace-nowrap">
                                        <Thermometer className="h-3 w-3 text-zinc-400" />
                                        {Math.round(metrics.cpuTemperatureC)}°C
                                      </span>
                                    )}
                                </div>
                              )}
                              {ramPair && (
                                <div className="inline-flex items-center gap-1 whitespace-nowrap">
                                  <MemoryStick className="h-3 w-3 text-zinc-400" />
                                  {t("hosts.metricsRam")} {ramPair.usage} ({ramPair.percent}%)
                                </div>
                              )}
                              {diskPair && (
                                <div className="inline-flex items-center gap-1 whitespace-nowrap">
                                  <HardDrive className="h-3 w-3 text-zinc-400" />
                                  {t("hosts.metricsDisk")} {diskPair.usage} ({diskPair.percent}%)
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-zinc-400 dark:text-zinc-500">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          {!probe ? (
                            env.providerKind === "t3_relay" ? (
                              env.tunnelConnected ? (
                                <Badge variant="success" className="w-fit">
                                  <Wifi className="h-3 w-3" />
                                  {t("hosts.online")}
                                  {env.latencyMs !== undefined && env.latencyMs !== null && (
                                    <span className="tabular-nums font-mono">
                                      {env.latencyMs}ms
                                    </span>
                                  )}
                                </Badge>
                              ) : (
                                <Badge variant="danger" className="w-fit">
                                  <WifiOff className="h-3 w-3" />
                                  {t("hosts.offline")}
                                </Badge>
                              )
                            ) : (
                              <Badge variant="neutral">{t("hosts.untested")}</Badge>
                            )
                          ) : probe.status === "online" ? (
                            <div className="flex flex-col gap-0.5">
                              <Badge variant="success" className="w-fit">
                                <Wifi className="h-3 w-3" />
                                {t("hosts.online")}
                                {probe.latencyMs !== null && (
                                  <span className="tabular-nums font-mono">
                                    {probe.latencyMs}ms
                                  </span>
                                )}
                              </Badge>
                            </div>
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              <Badge
                                variant="danger"
                                className="w-fit"
                                title={
                                  probe.error || probe.endpointFailure || undefined
                                }
                              >
                                <WifiOff className="h-3 w-3" />
                                {t("hosts.offline")}
                              </Badge>
                              {(probe.error || probe.endpointFailure) && (
                                <span
                                  className="max-w-[180px] truncate text-[10px] text-rose-500 dark:text-rose-400"
                                  title={
                                    probe.error || probe.endpointFailure || ""
                                  }
                                >
                                  {probe.error || probe.endpointFailure}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td
                          className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-500 dark:text-zinc-400"
                          title={formatDateTime(env.updatedAt || env.linkedAt)}
                        >
                          {formatRelativeTime(env.updatedAt || env.linkedAt)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="secondary"
                              size="xs"
                              loading={probing}
                              onClick={() => void handleProbeOne(env.environmentId)}
                            >
                              <Radio className="h-3 w-3" />
                              {t("hosts.probe")}
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              className="text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-500/10"
                              onClick={() =>
                                setConfirmTarget({ kind: "host", item: env })
                              }
                            >
                              <Unlink className="h-3 w-3" />
                              {t("hosts.unlink")}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : subTab === "mobile" ? (
          devices.length === 0 ? (
            <EmptyState
              icon={<Smartphone className="h-4 w-4" />}
              title={t("mobile.emptyTitle")}
              description={t("mobile.emptyDesc")}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200/70 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/40 dark:text-zinc-400">
                    <th className="px-4 py-2.5">{t("mobile.device")}</th>
                    <th className="px-3 py-2.5">{t("mobile.platform")}</th>
                    <th className="px-3 py-2.5">{t("mobile.appVersion")}</th>
                    <th className="px-3 py-2.5">{t("common.updatedAt")}</th>
                    <th className="px-4 py-2.5 text-right">{t("common.actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                  {devices.map((dev) => {
                    const platformLower = (dev.platform || "").toLowerCase();
                    const platformLabel =
                      platformLower === "ios"
                        ? dev.iosMajorVersion
                          ? `iOS ${dev.iosMajorVersion}`
                          : "iOS"
                        : platformLower === "android"
                          ? dev.androidApiLevel
                            ? `Android API ${dev.androidApiLevel}`
                            : "Android"
                          : dev.platform || t("common.unknown");

                    return (
                      <tr
                        key={dev.deviceId}
                        className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-zinc-900 dark:text-zinc-100">
                            {dev.label || dev.deviceId}
                          </div>
                          <div className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                            {dev.deviceId}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <Badge
                            variant={
                              platformLower === "android"
                                ? "success"
                                : platformLower === "ios"
                                  ? "info"
                                  : "neutral"
                            }
                          >
                            {platformLabel}
                          </Badge>
                        </td>
                        <td className="tabular-nums font-mono text-[11px] px-3 py-3 text-zinc-600 dark:text-zinc-400">
                          {dev.appVersion || "—"}
                        </td>
                        <td
                          className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-500 dark:text-zinc-400"
                          title={formatDateTime(dev.updatedAt)}
                        >
                          {formatRelativeTime(dev.updatedAt)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            variant="ghost"
                            size="xs"
                            className="text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-500/10"
                            onClick={() =>
                              setConfirmTarget({ kind: "device", item: dev })
                            }
                          >
                            <Trash2 className="h-3 w-3" />
                            {t("mobile.remove")}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : sessions.length === 0 ? (
          <EmptyState
            icon={<KeyRound className="h-4 w-4" />}
            title={t("sessions.emptyTitle")}
            description={t("sessions.emptyDesc")}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200/70 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/40 dark:text-zinc-400">
                  <th className="px-4 py-2.5">{t("sessions.deviceLabel")}</th>
                  <th className="px-3 py-2.5">{t("sessions.sessionId")}</th>
                  <th className="px-3 py-2.5">{t("common.createdAt")}</th>
                  <th className="px-3 py-2.5">{t("sessions.expiresAt")}</th>
                  <th className="px-4 py-2.5 text-right">{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {sessions.map((sess) => (
                  <tr
                    key={sess.id}
                    className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                  >
                    <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                      {sess.deviceLabel || t("common.unknown")}
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      {sess.id.length > 16
                        ? `${sess.id.slice(0, 12)}…`
                        : sess.id}
                    </td>
                    <td
                      className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-500 dark:text-zinc-400"
                      title={formatDateTime(sess.createdAt)}
                    >
                      {formatRelativeTime(sess.createdAt)}
                    </td>
                    <td
                      className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-500 dark:text-zinc-400"
                      title={formatDateTime(sess.expiresAt)}
                    >
                      {formatRelativeTime(sess.expiresAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-500/10"
                        onClick={() =>
                          setConfirmTarget({ kind: "session", item: sess })
                        }
                      >
                        <Trash2 className="h-3 w-3" />
                        {t("sessions.kick")}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {confirmDialogProps && (
        <ConfirmDialog
          open={!!confirmTarget}
          title={confirmDialogProps.title}
          message={confirmDialogProps.message}
          confirmLabel={confirmDialogProps.confirmLabel}
          loading={mutating}
          onConfirm={() => void handleConfirmDelete()}
          onClose={() => !mutating && setConfirmTarget(null)}
        />
      )}
    </div>
  );
}
