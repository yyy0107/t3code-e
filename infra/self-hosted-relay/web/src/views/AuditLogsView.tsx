import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
  AdminUserItem,
  AuditLogEntry,
  AuthUser,
  LogCategory,
  LogOutcome,
} from "../types";

const PAGE_LIMIT = 50;

const CATEGORIES: Array<{ id: LogCategory; key: TranslationKey }> = [
  { id: "all", key: "logs.cat.all" },
  { id: "auth", key: "logs.cat.auth" },
  { id: "connect", key: "logs.cat.connect" },
  { id: "update", key: "logs.cat.update" },
  { id: "download", key: "logs.cat.download" },
  { id: "release", key: "logs.cat.release" },
  { id: "env", key: "logs.cat.env" },
  { id: "device", key: "logs.cat.device" },
];

const OUTCOMES: Array<{ id: LogOutcome; key: TranslationKey }> = [
  { id: "all", key: "logs.outcome.all" },
  { id: "ok", key: "logs.outcome.ok" },
  { id: "fail", key: "logs.outcome.fail" },
];

const CATEGORY_MAP: Record<string, TranslationKey> = {
  auth: "logs.cat.auth",
  connect: "logs.cat.connect",
  update: "logs.cat.update",
  download: "logs.cat.download",
  release: "logs.cat.release",
  env: "logs.cat.env",
  device: "logs.cat.device",
};

export function AuditLogsView({ user }: { user: AuthUser }) {
  const { t, formatDateTime } = useI18n();
  const { toast } = useToast();

  const [category, setCategory] = useState<LogCategory>("all");
  const [outcome, setOutcome] = useState<LogOutcome>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [offset, setOffset] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);

  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Load user list for admin filter dropdown
  useEffect(() => {
    if (user.role !== "admin") return;
    api
      .getUsers()
      .then((res) => setUsers(res.users))
      .catch(() => {
        // ignore non-critical filter list failure
      });
  }, [user.role]);

  const fetchLogs = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await api.getLogs({
          category,
          outcome,
          q: debouncedQuery,
          userId: selectedUserId || undefined,
          limit: PAGE_LIMIT,
          offset,
        });
        setLogs(res.logs);
        setTotal(res.total);
      } catch (err) {
        if (!silent) {
          toast(
            err instanceof ApiError ? err.message : t("common.errorLoad"),
            "error",
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [category, outcome, debouncedQuery, selectedUserId, offset, t, toast],
  );

  useEffect(() => {
    void fetchLogs(false);
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void fetchLogs(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoRefresh, fetchLogs]);

  const handleExport = async (format: "csv" | "json") => {
    setExporting(format);
    try {
      await api.exportLogs({
        format,
        category,
        outcome,
        q: debouncedQuery,
        userId: selectedUserId || undefined,
        limit: 1000,
      });
      toast(t("logs.exportSuccess"), "success");
    } catch (err) {
      toast(
        err instanceof ApiError ? err.message : t("logs.exportError"),
        "error",
      );
    } finally {
      setExporting(null);
    }
  };

  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + logs.length, total);
  const hasPrev = offset > 0;
  const hasNext = offset + PAGE_LIMIT < total;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          {t("logs.title")}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          {/* Auto-refresh toggle */}
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 select-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-zinc-900 dark:accent-zinc-100"
            />
            <span>{t("logs.autoRefresh")}</span>
          </label>
          <Button
            variant="secondary"
            size="sm"
            loading={exporting === "csv"}
            onClick={() => void handleExport("csv")}
          >
            <Download className="h-3.5 w-3.5" />
            {t("logs.exportCsv")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={exporting === "json"}
            onClick={() => void handleExport("json")}
          >
            <Download className="h-3.5 w-3.5" />
            {t("logs.exportJson")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={refreshing}
            onClick={() => void fetchLogs(true)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t("common.refresh")}
          </Button>
        </div>
      </div>

      {/* Filters bar */}
      <div className="space-y-3 rounded-xl border border-zinc-200/80 bg-white p-3.5 dark:border-zinc-800/80 dark:bg-zinc-900/60">
        {/* Category pills */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setCategory(cat.id);
                    setOffset(0);
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                      : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  }`}
                >
                  {t(cat.key)}
                </button>
              );
            })}
          </div>

          {/* Outcome segmented control */}
          <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
            {OUTCOMES.map((item) => {
              const active = outcome === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setOutcome(item.id);
                    setOffset(0);
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? item.id === "fail"
                        ? "bg-rose-600 text-white"
                        : "bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                  }`}
                >
                  {t(item.key)}
                </button>
              );
            })}
          </div>
        </div>

        {/* Search + User filter */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t("logs.searchPlaceholder")}
              className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 pr-8 pl-8 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600 dark:focus:bg-zinc-950"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                aria-label={t("common.clear")}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {user.role === "admin" && users.length > 0 && (
            <select
              value={selectedUserId}
              onChange={(e) => {
                setSelectedUserId(e.target.value);
                setOffset(0);
              }}
              className="h-8 rounded-lg border border-zinc-200 bg-zinc-50/50 px-2.5 text-xs text-zinc-800 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-200 dark:focus:border-zinc-600"
            >
              <option value="">{t("logs.allUsers")}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName ? `${u.displayName} (@${u.username})` : `@${u.username}`}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Logs table */}
      <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60">
        {loading ? (
          <div className="p-8 text-center text-xs text-zinc-500">
            {t("common.loading")}
          </div>
        ) : logs.length === 0 ? (
          <EmptyState
            icon={<FileText className="h-4 w-4" />}
            title={t("logs.emptyTitle")}
            description={t("logs.emptyDesc")}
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
                {logs.map((log) => {
                  const isFail = log.outcome === "fail";
                  const catKey = CATEGORY_MAP[log.category];
                  const detailStr = formatDetailValue(log.detail);
                  return (
                    <tr
                      key={log.id}
                      className={
                        isFail
                          ? "bg-rose-50/65 hover:bg-rose-50 dark:bg-rose-500/[0.08] dark:hover:bg-rose-500/[0.12]"
                          : "hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                      }
                    >
                      <td
                        className={`tabular-nums whitespace-nowrap px-4 py-2.5 font-mono text-[11px] ${
                          isFail
                            ? "border-l-2 border-l-rose-500 text-rose-800 dark:text-rose-300"
                            : "text-zinc-500 dark:text-zinc-400"
                        }`}
                      >
                        {formatDateTime(log.createdAt)}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant="neutral">
                          {catKey ? t(catKey) : log.category}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-900 dark:text-zinc-100">
                        {log.event}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant={isFail ? "danger" : "success"}>
                          {isFail ? t("logs.outcome.fail") : t("logs.outcome.ok")}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-zinc-700 dark:text-zinc-300">
                        {log.username ? `@${log.username}` : "—"}
                      </td>
                      <td className="tabular-nums whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {log.ip || "—"}
                      </td>
                      <td className="max-w-md px-4 py-2.5 text-zinc-600 dark:text-zinc-400">
                        <div
                          className="truncate"
                          title={[log.target, detailStr]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          {log.target && (
                            <span className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                              {log.target}
                            </span>
                          )}
                          {log.target && detailStr && (
                            <span className="mx-1.5 text-zinc-300 dark:text-zinc-700">
                              ·
                            </span>
                          )}
                          {detailStr && (
                            <span className="font-mono text-[11px]">
                              {detailStr}
                            </span>
                          )}
                          {!log.target && !detailStr && "—"}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/70 bg-zinc-50/50 px-4 py-2.5 text-xs text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/30 dark:text-zinc-400">
          <span className="tabular-nums">
            {t("logs.showingRange", { from, to, total })}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              disabled={!hasPrev || loading}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE_LIMIT))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {t("logs.prevPage")}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              disabled={!hasNext || loading}
              onClick={() => setOffset((o) => o + PAGE_LIMIT)}
            >
              {t("logs.nextPage")}
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
