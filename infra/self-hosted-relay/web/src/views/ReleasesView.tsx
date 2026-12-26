import {
  Check,
  Copy,
  Download,
  FileCode2,
  HardDrive,
  Laptop,
  Monitor,
  Package,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../api";
import {
  Badge,
  Button,
  ConfirmDialog,
  copyToClipboard,
  EmptyState,
  useToast,
} from "../components/ui";
import { formatBytes, useI18n, type TranslationKey } from "../i18n";
import type {
  ReleaseItem,
  ReleasePlatform,
  ReleasesResponse,
} from "../types";

const PLATFORM_GROUPS: Array<{
  id: ReleasePlatform;
  labelKey: TranslationKey;
  icon: typeof Smartphone;
  alwaysShow: boolean;
}> = [
  {
    id: "android",
    labelKey: "releases.group.android",
    icon: Smartphone,
    alwaysShow: true,
  },
  {
    id: "macos",
    labelKey: "releases.group.macos",
    icon: Laptop,
    alwaysShow: true,
  },
  {
    id: "windows",
    labelKey: "releases.group.windows",
    icon: Monitor,
    alwaysShow: true,
  },
  {
    id: "other",
    labelKey: "releases.group.other",
    icon: Package,
    alwaysShow: false,
  },
];

function resolveFullUrl(downloadUrl: string): string {
  if (/^https?:\/\//i.test(downloadUrl)) return downloadUrl;
  const origin =
    typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}${downloadUrl.startsWith("/") ? "" : "/"}${downloadUrl}`;
}

export function ReleasesView() {
  const { t, formatDateTime, formatRelativeTime } = useI18n();
  const { toast } = useToast();

  const [data, setData] = useState<ReleasesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReleaseItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadReleases = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await api.getReleases();
        setData(res);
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
    void loadReleases(false);
  }, [loadReleases]);

  const grouped = useMemo(() => {
    const map: Record<ReleasePlatform, ReleaseItem[]> = {
      android: [],
      macos: [],
      windows: [],
      other: [],
    };
    if (!data) return map;
    for (const item of data.releases) {
      const bucket = map[item.platform] ?? map.other;
      bucket.push(item);
    }
    return map;
  }, [data]);

  const totalDownloads = useMemo(() => {
    if (!data) return 0;
    return data.releases.reduce((acc, item) => acc + (item.downloads || 0), 0);
  }, [data]);

  const canDelete = !!data?.canDelete;

  const handleCopy = async (key: string, fileName: string, downloadUrl: string) => {
    let targetUrl = resolveFullUrl(downloadUrl);
    try {
      const issued = await api.createReleaseDownloadToken(fileName, 3600);
      const separator = targetUrl.includes("?") ? "&" : "?";
      targetUrl = `${targetUrl}${separator}token=${encodeURIComponent(issued.token)}`;
    } catch {
      // Fall back to direct URL if token minting fails
    }
    const ok = await copyToClipboard(targetUrl);
    if (ok) {
      setCopiedKey(key);
      toast(t("releases.urlCopied"), "success");
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1800);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await api.deleteRelease(deleteTarget.fileName);
      toast(t("releases.deleted", { count: res.deleted.length || 1 }), "success");
      setDeleteTarget(null);
      await loadReleases(true);
    } catch (err) {
      toast(
        err instanceof ApiError ? err.message : t("common.errorLoad"),
        "error",
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          {t("releases.title")}
        </h1>
        <Button
          variant="secondary"
          size="sm"
          loading={refreshing}
          onClick={() => void loadReleases(true)}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t("common.refresh")}
        </Button>
      </div>

      {loading ? (
        <div className="rounded-xl border border-zinc-200/80 bg-white p-8 text-center text-xs text-zinc-500 dark:border-zinc-800/80 dark:bg-zinc-900/60">
          {t("common.loading")}
        </div>
      ) : !data || !data.enabled ? (
        <div className="rounded-xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60">
          <EmptyState
            icon={<Package className="h-4 w-4" />}
            title={t("releases.disabledTitle")}
            description={t("releases.disabledDesc")}
          />
        </div>
      ) : (
        <>
          {/* Summary metrics */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{t("releases.totalStorage")}</span>
                <HardDrive className="h-4 w-4 text-zinc-400" />
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold text-zinc-950 dark:text-zinc-50">
                {formatBytes(data.totalSizeBytes)}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{t("releases.totalBuilds")}</span>
                <Package className="h-4 w-4 text-zinc-400" />
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold text-zinc-950 dark:text-zinc-50">
                {data.releases.length}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{t("releases.totalDownloads")}</span>
                <Download className="h-4 w-4 text-zinc-400" />
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold text-zinc-950 dark:text-zinc-50">
                {totalDownloads}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                <span>{t("releases.feedsCount")}</span>
                <FileCode2 className="h-4 w-4 text-zinc-400" />
              </div>
              <div className="tabular-nums mt-2 text-xl font-semibold text-zinc-950 dark:text-zinc-50">
                {data.feeds.length}
              </div>
            </div>
          </div>

          {/* Platform groups */}
          <div className="space-y-5">
            {PLATFORM_GROUPS.map((group) => {
              const items = grouped[group.id];
              if (!group.alwaysShow && items.length === 0) return null;
              const Icon = group.icon;

              return (
                <section
                  key={group.id}
                  className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60"
                >
                  <div className="flex items-center justify-between border-b border-zinc-200/70 px-4 py-3 dark:border-zinc-800/70">
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
                      <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                        {t(group.labelKey)}
                      </h2>
                      <Badge variant="neutral" className="tabular-nums">
                        {items.length}
                      </Badge>
                    </div>
                  </div>

                  {items.length === 0 ? (
                    <div className="px-4 py-8 text-center text-xs text-zinc-400 dark:text-zinc-500">
                      {t("releases.emptyGroup")}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-zinc-200/70 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/40 dark:text-zinc-400">
                            <th className="whitespace-nowrap px-4 py-2.5">{t("releases.colFile")}</th>
                            <th className="whitespace-nowrap px-3 py-2.5">{t("releases.colSize")}</th>
                            <th className="whitespace-nowrap px-3 py-2.5">{t("releases.colUpdated")}</th>
                            <th className="whitespace-nowrap px-3 py-2.5">{t("releases.colDownloads")}</th>
                            <th className="whitespace-nowrap px-3 py-2.5">
                              {t("releases.colLastDownload")}
                            </th>
                            <th className="whitespace-nowrap px-4 py-2.5 text-right">
                              {t("common.actions")}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                          {items.map((item) => {
                            const copyKey = `rel:${item.fileName}`;
                            return (
                              <tr
                                key={item.fileName}
                                className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                              >
                                <td className="max-w-[340px] px-4 py-3">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      className="truncate font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100"
                                      title={item.fileName}
                                    >
                                      {item.fileName}
                                    </span>
                                    {item.isLatest && (
                                      <Badge variant="info" className="shrink-0 whitespace-nowrap">
                                        {t("releases.latest")}
                                      </Badge>
                                    )}
                                    {item.protected && (
                                      <Badge variant="warning" className="shrink-0 whitespace-nowrap">
                                        <ShieldCheck className="h-3 w-3 shrink-0" />
                                        {t("releases.protected")}
                                      </Badge>
                                    )}
                                  </div>
                                  {item.companions.length > 0 && (
                                    <div
                                      className="mt-1 truncate text-[10px] text-zinc-400 dark:text-zinc-500"
                                      title={item.companions.join(", ")}
                                    >
                                      {t("releases.companions")}:{" "}
                                      <span className="font-mono">
                                        {item.companions.join(", ")}
                                      </span>
                                    </div>
                                  )}
                                </td>
                                <td className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-600 dark:text-zinc-300">
                                  {formatBytes(item.sizeBytes)}
                                </td>
                                <td
                                  className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-500 dark:text-zinc-400"
                                  title={formatDateTime(item.updatedAt)}
                                >
                                  {formatRelativeTime(item.updatedAt)}
                                </td>
                                <td className="tabular-nums whitespace-nowrap px-3 py-3 font-medium text-zinc-800 dark:text-zinc-200">
                                  {item.downloads ?? 0}
                                </td>
                                <td
                                  className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-500 dark:text-zinc-400"
                                  title={
                                    item.lastDownloadedAt
                                      ? formatDateTime(item.lastDownloadedAt)
                                      : undefined
                                  }
                                >
                                  {item.lastDownloadedAt
                                    ? formatRelativeTime(item.lastDownloadedAt)
                                    : t("common.never")}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 text-right">
                                  <div className="inline-flex shrink-0 items-center justify-end gap-1.5">
                                    <Button
                                      variant="secondary"
                                      size="xs"
                                      onClick={() =>
                                        void handleCopy(copyKey, item.fileName, item.downloadUrl)
                                      }
                                    >
                                      {copiedKey === copyKey ? (
                                        <Check className="h-3 w-3 shrink-0 text-emerald-500" />
                                      ) : (
                                        <Copy className="h-3 w-3 shrink-0" />
                                      )}
                                      {copiedKey === copyKey
                                        ? t("common.copied")
                                        : t("releases.copyUrl")}
                                    </Button>
                                    <a
                                      href={item.downloadUrl}
                                      download
                                      className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                                    >
                                      <Download className="h-3 w-3 shrink-0" />
                                      {t("releases.download")}
                                    </a>
                                    {canDelete && (
                                      <Button
                                        variant="ghost"
                                        size="xs"
                                        disabled={item.protected}
                                        title={
                                          item.protected
                                            ? t("releases.deleteProtectedHint")
                                            : t("common.delete")
                                        }
                                        className={
                                          item.protected
                                            ? ""
                                            : "text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-500/10"
                                        }
                                        onClick={() => setDeleteTarget(item)}
                                      >
                                        <Trash2 className="h-3 w-3 shrink-0" />
                                        {t("common.delete")}
                                      </Button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          {/* Update Feeds summary */}
          <section className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60">
            <div className="flex items-center justify-between border-b border-zinc-200/70 px-4 py-3 dark:border-zinc-800/70">
              <div className="flex items-center gap-2">
                <FileCode2 className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  {t("releases.feedsTitle")}
                </h2>
                <Badge variant="neutral" className="tabular-nums">
                  {data.feeds.length}
                </Badge>
              </div>
            </div>
            {data.feeds.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-zinc-400 dark:text-zinc-500">
                {t("releases.noFeeds")}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200/70 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/40 dark:text-zinc-400">
                      <th className="whitespace-nowrap px-4 py-2.5">{t("releases.colFile")}</th>
                      <th className="whitespace-nowrap px-3 py-2.5">{t("releases.colSize")}</th>
                      <th className="whitespace-nowrap px-3 py-2.5">{t("releases.colUpdated")}</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-right">{t("common.actions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                    {data.feeds.map((feed) => {
                      const copyKey = `feed:${feed.fileName}`;
                      return (
                        <tr
                          key={feed.fileName}
                          className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30"
                        >
                          <td className="px-4 py-2.5 font-mono text-xs text-zinc-800 dark:text-zinc-200">
                            {feed.fileName}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-zinc-500 dark:text-zinc-400">
                            {formatBytes(feed.sizeBytes)}
                          </td>
                          <td
                            className="tabular-nums whitespace-nowrap px-3 py-2.5 text-zinc-500 dark:text-zinc-400"
                            title={formatDateTime(feed.updatedAt)}
                          >
                            {formatRelativeTime(feed.updatedAt)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            <div className="inline-flex shrink-0 items-center justify-end gap-1.5">
                              <Button
                                variant="secondary"
                                size="xs"
                                onClick={() =>
                                  void handleCopy(copyKey, feed.fileName, feed.downloadUrl)
                                }
                              >
                                {copiedKey === copyKey ? (
                                  <Check className="h-3 w-3 shrink-0 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3 w-3 shrink-0" />
                                )}
                                {copiedKey === copyKey
                                  ? t("common.copied")
                                  : t("releases.copyUrl")}
                              </Button>
                              <a
                                href={feed.downloadUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                              >
                                <Download className="h-3 w-3 shrink-0" />
                                {t("releases.download")}
                              </a>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title={t("releases.deleteTitle")}
        message={
          deleteTarget
            ? deleteTarget.companions.length > 0
              ? t("releases.deleteWithCompanions", {
                  name: deleteTarget.fileName,
                  count: deleteTarget.companions.length,
                })
              : t("releases.deleteMessage", { name: deleteTarget.fileName })
            : ""
        }
        confirmLabel={t("common.delete")}
        loading={deleting}
        onConfirm={() => void handleDelete()}
        onClose={() => !deleting && setDeleteTarget(null)}
      />
    </div>
  );
}
