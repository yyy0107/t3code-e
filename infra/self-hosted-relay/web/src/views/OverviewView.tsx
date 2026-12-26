import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  KeyRound,
  Laptop,
  Package,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../api";
import {
  Badge,
  Button,
  EmptyState,
  formatDetailValue,
  useToast,
} from "../components/ui";
import { useI18n, type TranslationKey } from "../i18n";
import type {
  AuditLogEntry,
  AuthUser,
  NavTab,
  OverviewResponse,
} from "../types";

const CATEGORY_LABEL: Record<string, TranslationKey> = {
  auth: "logs.cat.auth",
  connect: "logs.cat.connect",
  update: "logs.cat.update",
  download: "logs.cat.download",
  release: "logs.cat.release",
  env: "logs.cat.env",
  device: "logs.cat.device",
};

function KpiCard({
  label,
  value,
  sub,
  icon,
  tone = "neutral",
  onClick,
}: {
  label: string;
  value: number | string;
  sub?: string;
  icon: ReactNode;
  tone?: "neutral" | "danger" | "success";
  onClick?: () => void;
}) {
  const toneRing =
    tone === "danger"
      ? "border-rose-200/90 bg-rose-50/40 dark:border-rose-500/25 dark:bg-rose-500/[0.06]"
      : "border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60";

  const Wrapper = onClick ? "button" : "div";

  return (
    <Wrapper
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={`flex flex-col justify-between rounded-xl border p-4 text-left transition-colors ${toneRing} ${
        onClick
          ? "cursor-pointer hover:border-zinc-300 dark:hover:border-zinc-700"
          : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
          {label}
        </span>
        <span
          className={
            tone === "danger"
              ? "text-rose-500"
              : "text-zinc-400 dark:text-zinc-500"
          }
        >
          {icon}
        </span>
      </div>
      <div className="mt-3 flex items-baseline justify-between gap-2">
        <span
          className={`tabular-nums text-2xl font-semibold tracking-tight ${
            tone === "danger"
              ? "text-rose-600 dark:text-rose-400"
              : "text-zinc-950 dark:text-zinc-50"
          }`}
        >
          {value}
        </span>
        {sub && (
          <span className="tabular-nums text-xs text-zinc-500 dark:text-zinc-400">
            {sub}
          </span>
        )}
      </div>
    </Wrapper>
  );
}

export function OverviewView({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate: (tab: NavTab) => void;
}) {
  const { t, formatDateTime, formatRelativeTime } = useI18n();
  const { toast } = useToast();
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [recentLogs, setRecentLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadData = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const [ov, logsRes] = await Promise.all([
          api.getOverview(),
          api.getLogs({ limit: 10, offset: 0 }),
        ]);
        setOverview(ov);
        setRecentLogs(logsRes.logs);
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
    void loadData(false);
  }, [loadData]);

  const counts = overview?.counts;
  const hasAuthFailures = (counts?.authFailures24h ?? 0) > 0;

  return (
    <div className="space-y-6">
      {/* Top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t("overview.title")}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span>{t("overview.issuer")}:</span>
            <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {overview?.issuer || window.location.origin}
            </code>
            {user.role !== "admin" && (
              <span className="text-zinc-400 dark:text-zinc-500">
                · {t("overview.scopeNoteUser")}
              </span>
            )}
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={refreshing}
          onClick={() => void loadData(true)}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t("common.refresh")}
        </Button>
      </div>

      {/* Health banner */}
      {counts && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${
            hasAuthFailures
              ? "border-amber-200 bg-amber-50/70 dark:border-amber-500/25 dark:bg-amber-500/10"
              : "border-emerald-200/80 bg-emerald-50/50 dark:border-emerald-500/20 dark:bg-emerald-500/[0.07]"
          }`}
        >
          <div className="flex items-start gap-3">
            {hasAuthFailures ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            )}
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {t("overview.healthTitle")}
                </span>
                <Badge variant={hasAuthFailures ? "warning" : "success"}>
                  {hasAuthFailures
                    ? t("overview.healthAttention")
                    : t("overview.healthHealthy")}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                {hasAuthFailures
                  ? t("overview.healthDescAlert")
                  : t("overview.healthDescHealthy")}
              </p>
            </div>
          </div>
          {hasAuthFailures && (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => onNavigate("logs")}
            >
              {t("overview.viewAllLogs")}
              <ArrowRight className="h-3 w-3" />
            </Button>
          )}
        </div>
      )}

      {/* KPI Grid */}
      {loading && !counts ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-24 rounded-xl border border-zinc-200/70 bg-white p-4 dark:border-zinc-800/70 dark:bg-zinc-900/50"
            >
              <div className="h-3 w-20 rounded bg-zinc-200/70 dark:bg-zinc-800" />
              <div className="mt-5 h-6 w-14 rounded bg-zinc-200/70 dark:bg-zinc-800" />
            </div>
          ))}
        </div>
      ) : counts ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard
            label={t("overview.kpiUsers")}
            value={counts.users}
            sub={`${counts.activeUsers} ${t("overview.kpiActiveUsers")}`}
            icon={<Users className="h-4 w-4" />}
            onClick={
              user.role === "admin" ? () => onNavigate("accounts") : undefined
            }
          />
          <KpiCard
            label={t("overview.kpiHosts")}
            value={counts.environments}
            icon={<Laptop className="h-4 w-4" />}
            onClick={() => onNavigate("devices")}
          />
          <KpiCard
            label={t("overview.kpiDevices")}
            value={counts.devices}
            icon={<Smartphone className="h-4 w-4" />}
            onClick={() => onNavigate("devices")}
          />
          <KpiCard
            label={t("overview.kpiSessions")}
            value={counts.activeSessions}
            icon={<KeyRound className="h-4 w-4" />}
            onClick={() => onNavigate("devices")}
          />
          <KpiCard
            label={t("overview.kpiConnections24h")}
            value={counts.connections24h}
            icon={<Activity className="h-4 w-4" />}
            onClick={() => onNavigate("logs")}
          />
          <KpiCard
            label={t("overview.kpiAuthFailures24h")}
            value={counts.authFailures24h}
            icon={<ShieldAlert className="h-4 w-4" />}
            tone={counts.authFailures24h > 0 ? "danger" : "neutral"}
            onClick={() => onNavigate("logs")}
          />
          <KpiCard
            label={t("overview.kpiReleases")}
            value={counts.releasesCount}
            icon={<Package className="h-4 w-4" />}
            onClick={() => onNavigate("releases")}
          />
          <KpiCard
            label={t("overview.kpiDownloads")}
            value={counts.downloadsTotal}
            sub={`${counts.downloads24h} ${t("overview.kpiDownloads24h")}`}
            icon={<Download className="h-4 w-4" />}
            onClick={() => onNavigate("releases")}
          />
        </div>
      ) : null}

      {/* Recent Audit Events */}
      <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60">
        <div className="flex items-center justify-between border-b border-zinc-200/80 px-4 py-3 dark:border-zinc-800/80">
          <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
            {t("overview.recentEvents")}
          </h2>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => onNavigate("logs")}
          >
            {t("overview.viewAllLogs")}
            <ArrowRight className="h-3 w-3" />
          </Button>
        </div>

        {recentLogs.length === 0 ? (
          <EmptyState
            icon={<Activity className="h-4 w-4" />}
            title={t("overview.noRecentEvents")}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200/70 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/40 dark:text-zinc-400">
                  <th className="px-4 py-2.5">{t("logs.colTime")}</th>
                  <th className="px-3 py-2.5">{t("logs.colCategory")}</th>
                  <th className="px-3 py-2.5">{t("logs.colEvent")}</th>
                  <th className="px-3 py-2.5">{t("logs.colOutcome")}</th>
                  <th className="px-3 py-2.5">{t("logs.colUser")}</th>
                  <th className="px-3 py-2.5">{t("logs.colIp")}</th>
                  <th className="px-4 py-2.5">{t("logs.colTarget")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {recentLogs.map((log) => {
                  const isFail = log.outcome === "fail";
                  const catKey = CATEGORY_LABEL[log.category];
                  const detailStr = formatDetailValue(log.detail);
                  return (
                    <tr
                      key={log.id}
                      className={
                        isFail
                          ? "bg-rose-50/60 dark:bg-rose-500/[0.08]"
                          : "hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                      }
                    >
                      <td
                        className="tabular-nums whitespace-nowrap px-4 py-2.5 text-zinc-500 dark:text-zinc-400"
                        title={formatDateTime(log.createdAt)}
                      >
                        {formatRelativeTime(log.createdAt)}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant="neutral">
                          {catKey ? t(catKey) : log.category}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                        {log.event}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant={isFail ? "danger" : "success"}>
                          {isFail ? t("logs.outcome.fail") : t("logs.outcome.ok")}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 text-zinc-700 dark:text-zinc-300">
                        {log.username || "—"}
                      </td>
                      <td className="tabular-nums font-mono text-[11px] px-3 py-2.5 text-zinc-500 dark:text-zinc-400">
                        {log.ip || "—"}
                      </td>
                      <td
                        className="max-w-xs truncate px-4 py-2.5 text-zinc-600 dark:text-zinc-400"
                        title={[log.target, detailStr].filter(Boolean).join(" · ")}
                      >
                        {log.target && (
                          <span className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                            {log.target}
                          </span>
                        )}
                        {log.target && detailStr && " · "}
                        {detailStr}
                        {!log.target && !detailStr && "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
