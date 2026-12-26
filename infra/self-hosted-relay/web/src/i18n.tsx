import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type Lang = "zh" | "en";

const LANG_STORAGE_KEY = "t3-relay-lang";

function getInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "zh" || saved === "en") {
      return saved;
    }
  } catch {
    // ignore
  }
  return "zh";
}

const DICTIONARY = {
  // Brand & common
  "app.name": { zh: "T3 Relay 控制台", en: "T3 Relay Console" },
  "app.subtitle": { zh: "自托管中继与分发管理", en: "Self-Hosted Relay & Distribution" },
  "common.refresh": { zh: "刷新", en: "Refresh" },
  "common.loading": { zh: "加载中…", en: "Loading…" },
  "common.cancel": { zh: "取消", en: "Cancel" },
  "common.confirm": { zh: "确认", en: "Confirm" },
  "common.save": { zh: "保存", en: "Save" },
  "common.create": { zh: "创建", en: "Create" },
  "common.delete": { zh: "删除", en: "Delete" },
  "common.close": { zh: "关闭", en: "Close" },
  "common.copy": { zh: "复制", en: "Copy" },
  "common.copied": { zh: "已复制", en: "Copied" },
  "common.search": { zh: "搜索", en: "Search" },
  "common.clear": { zh: "清除", en: "Clear" },
  "common.none": { zh: "无", en: "None" },
  "common.never": { zh: "从未", en: "Never" },
  "common.unknown": { zh: "未知", en: "Unknown" },
  "common.actions": { zh: "操作", en: "Actions" },
  "common.status": { zh: "状态", en: "Status" },
  "common.owner": { zh: "所属账号", en: "Owner" },
  "common.updatedAt": { zh: "更新时间", en: "Updated" },
  "common.createdAt": { zh: "创建时间", en: "Created" },
  "common.errorLoad": { zh: "加载数据失败", en: "Failed to load data" },
  "common.sessionExpired": { zh: "登录已过期，请重新登录", en: "Session expired, please sign in again" },
  "common.themeLight": { zh: "浅色模式", en: "Light mode" },
  "common.themeDark": { zh: "深色模式", en: "Dark mode" },
  "common.collapseSidebar": { zh: "收起侧边栏", en: "Collapse sidebar" },
  "common.expandSidebar": { zh: "展开侧边栏", en: "Expand sidebar" },
  "common.openMenu": { zh: "打开导航菜单", en: "Open navigation menu" },

  // Roles
  "role.admin": { zh: "管理员", en: "Admin" },
  "role.user": { zh: "普通用户", en: "User" },

  // Navigation
  "nav.overview": { zh: "概览", en: "Overview" },
  "nav.devices": { zh: "设备与会话", en: "Devices & Sessions" },
  "nav.logs": { zh: "审计日志", en: "Audit Logs" },
  "nav.releases": { zh: "安装包", en: "Releases" },
  "nav.accounts": { zh: "账号管理", en: "Accounts" },

  // Auth & Header
  "auth.signIn": { zh: "登录", en: "Sign In" },
  "auth.signingIn": { zh: "登录中…", en: "Signing in…" },
  "auth.signOut": { zh: "退出登录", en: "Sign Out" },
  "auth.signedOut": { zh: "已安全退出", en: "Signed out" },
  "auth.username": { zh: "用户名", en: "Username" },
  "auth.usernamePlaceholder": { zh: "请输入用户名", en: "Enter username" },
  "auth.password": { zh: "密码", en: "Password" },
  "auth.passwordPlaceholder": { zh: "请输入密码", en: "Enter password" },
  "auth.loginTitle": { zh: "登录 Relay 控制台", en: "Sign in to Relay Console" },
  "auth.loginDesc": {
    zh: "使用您的自托管 Relay 账号登录以管理设备、日志和安装包。",
    en: "Use your self-hosted Relay credentials to manage hosts, logs, and releases.",
  },
  "auth.relayServer": { zh: "中继节点", en: "Relay Server" },
  "auth.loginError": { zh: "用户名或密码错误", en: "Invalid username or password" },
  "auth.emptyCreds": { zh: "请输入用户名和密码", en: "Please enter both username and password" },
  "auth.showPassword": { zh: "显示密码", en: "Show password" },
  "auth.hidePassword": { zh: "隐藏密码", en: "Hide password" },
  "auth.verifying": { zh: "正在验证会话…", en: "Verifying session…" },

  // Change password modal
  "password.change": { zh: "修改密码", en: "Change Password" },
  "password.current": { zh: "当前密码", en: "Current Password" },
  "password.currentPlaceholder": { zh: "输入当前密码", en: "Enter current password" },
  "password.new": { zh: "新密码", en: "New Password" },
  "password.newPlaceholder": { zh: "输入新密码（至少 6 位）", en: "Enter new password (min 6 chars)" },
  "password.confirm": { zh: "确认新密码", en: "Confirm New Password" },
  "password.confirmPlaceholder": { zh: "再次输入新密码", en: "Re-enter new password" },
  "password.mismatch": { zh: "两次输入的新密码不一致", en: "New passwords do not match" },
  "password.tooShort": { zh: "新密码长度至少为 6 位", en: "Password must be at least 6 characters" },
  "password.required": { zh: "请填写当前密码和新密码", en: "Please fill in current and new passwords" },
  "password.updated": { zh: "密码已修改", en: "Password updated" },

  // Overview
  "overview.title": { zh: "系统概览", en: "System Overview" },
  "overview.issuer": { zh: "签发源 (Issuer)", en: "Issuer" },
  "overview.kpiUsers": { zh: "账号总数", en: "Total Accounts" },
  "overview.kpiActiveUsers": { zh: "活跃启用", en: "active" },
  "overview.kpiHosts": { zh: "绑定电脑", en: "Linked Hosts" },
  "overview.kpiDevices": { zh: "移动设备", en: "Mobile Devices" },
  "overview.kpiSessions": { zh: "在线会话", en: "Active Sessions" },
  "overview.kpiConnections24h": { zh: "24h 连接次数", en: "24h Connections" },
  "overview.kpiAuthFailures24h": { zh: "24h 认证失败", en: "24h Auth Failures" },
  "overview.kpiReleases": { zh: "安装包版本", en: "Release Builds" },
  "overview.kpiDownloads": { zh: "累计下载", en: "Total Downloads" },
  "overview.kpiDownloads24h": { zh: "近 24h", en: "last 24h" },
  "overview.healthTitle": { zh: "服务运行摘要", en: "Relay Health Summary" },
  "overview.healthHealthy": { zh: "运行正常", en: "Healthy" },
  "overview.healthAttention": { zh: "存在认证失败告警", en: "Auth failures detected" },
  "overview.healthDescHealthy": {
    zh: "过去 24 小时内未检测到认证异常，中继节点工作正常。",
    en: "No authentication failures in the last 24 hours. Relay is operating normally.",
  },
  "overview.healthDescAlert": {
    zh: "过去 24 小时内记录了认证失败事件，建议检查审计日志。",
    en: "Authentication failures were recorded in the last 24 hours. Review audit logs.",
  },
  "overview.recentEvents": { zh: "最近审计事件", en: "Recent Audit Events" },
  "overview.viewAllLogs": { zh: "查看全部日志", en: "View all logs" },
  "overview.noRecentEvents": { zh: "暂无最近审计记录", en: "No recent audit events" },
  "overview.scopeNoteUser": {
    zh: "当前为普通用户视图，仅展示您账号名下的数据。",
    en: "Standard user view: showing resources owned by your account.",
  },

  // Devices & Sessions
  "devices.title": { zh: "设备与会话", en: "Devices & Sessions" },
  "devices.tabHosts": { zh: "绑定电脑", en: "Linked Hosts" },
  "devices.tabMobile": { zh: "移动设备", en: "Mobile Devices" },
  "devices.tabSessions": { zh: "在线会话", en: "Active Sessions" },

  // Hosts
  "hosts.probeAll": { zh: "全部探测", en: "Probe All" },
  "hosts.probing": { zh: "探测中…", en: "Probing…" },
  "hosts.probe": { zh: "探测", en: "Probe" },
  "hosts.unlink": { zh: "解绑", en: "Unlink" },
  "hosts.label": { zh: "主机名称", en: "Host" },
  "hosts.endpoints": { zh: "访问地址", en: "Endpoints" },
  "hosts.provider": { zh: "接入方式", en: "Provider" },
  "hosts.features": { zh: "推送特性", en: "Capabilities" },
  "hosts.reachability": { zh: "连通状态", en: "Reachability" },
  "hosts.untested": { zh: "未探测", en: "Untested" },
  "hosts.online": { zh: "在线", en: "Online" },
  "hosts.offline": { zh: "离线", en: "Offline" },
  "hosts.holdWebhooks": { zh: "离线暂存", en: "Hold Webhooks" },
  "hosts.liveActivities": { zh: "实时活动", en: "Live Activities" },
  "hosts.emptyTitle": { zh: "暂无绑定电脑", en: "No linked hosts" },
  "hosts.emptyDesc": {
    zh: "当桌面端或服务端注册到该 Relay 后，会显示在这里。",
    en: "Hosts registered to this Relay from T3 Code desktop or server will appear here.",
  },
  "hosts.unlinkTitle": { zh: "解绑主机", en: "Unlink Host" },
  "hosts.unlinkMessage": {
    zh: "确定要解绑主机「{name}」吗？该主机将无法通过中继被移动端发现，直到重新绑定。",
    en: "Unlink host \"{name}\"? Mobile clients will no longer reach it through the relay until it links again.",
  },
  "hosts.unlinked": { zh: "主机已解绑", en: "Host unlinked" },
  "hosts.probeAllDone": {
    zh: "全部探测完成：{online} 在线，{offline} 离线",
    en: "Probe complete: {online} online, {offline} offline",
  },
  "hosts.copiedUrl": { zh: "地址已复制", en: "Endpoint URL copied" },

  // Mobile devices
  "mobile.device": { zh: "设备名称", en: "Device" },
  "mobile.platform": { zh: "系统平台", en: "Platform" },
  "mobile.appVersion": { zh: "客户端版本", en: "App Version" },
  "mobile.remove": { zh: "移除", en: "Remove" },
  "mobile.emptyTitle": { zh: "暂无移动设备", en: "No mobile devices" },
  "mobile.emptyDesc": {
    zh: "登录了 iOS 或 Android 客户端的设备会自动注册到这里。",
    en: "iOS and Android clients signed in to this Relay will appear here.",
  },
  "mobile.removeTitle": { zh: "移除移动设备", en: "Remove Mobile Device" },
  "mobile.removeMessage": {
    zh: "确定要移除设备「{name}」吗？该设备将停止接收推送通知。",
    en: "Remove device \"{name}\"? It will stop receiving relay notifications until it re-registers.",
  },
  "mobile.removed": { zh: "设备已移除", en: "Device removed" },

  // Active Sessions
  "sessions.deviceLabel": { zh: "登录终端", en: "Client / Device" },
  "sessions.user": { zh: "用户", en: "Account" },
  "sessions.sessionId": { zh: "会话 ID", en: "Session ID" },
  "sessions.expiresAt": { zh: "过期时间", en: "Expires" },
  "sessions.kick": { zh: "踢下线", en: "Revoke" },
  "sessions.emptyTitle": { zh: "暂无在线会话", en: "No active sessions" },
  "sessions.emptyDesc": {
    zh: "当前没有有效的刷新令牌会话。",
    en: "There are currently no active refresh-token sessions.",
  },
  "sessions.kickTitle": { zh: "强制下线会话", en: "Revoke Session" },
  "sessions.kickMessage": {
    zh: "确定要撤销「{name}」的会话吗？该终端将需要重新登录。",
    en: "Revoke session for \"{name}\"? That client will need to sign in again.",
  },
  "sessions.kicked": { zh: "会话已撤销", en: "Session revoked" },

  // Audit logs
  "logs.title": { zh: "审计日志", en: "Audit Logs" },
  "logs.cat.all": { zh: "全部", en: "All" },
  "logs.cat.auth": { zh: "认证", en: "Auth" },
  "logs.cat.connect": { zh: "连接", en: "Connect" },
  "logs.cat.update": { zh: "更新", en: "Update" },
  "logs.cat.download": { zh: "下载", en: "Download" },
  "logs.cat.release": { zh: "安装包", en: "Release" },
  "logs.cat.env": { zh: "主机", en: "Host" },
  "logs.cat.device": { zh: "设备", en: "Device" },
  "logs.outcome.all": { zh: "全部结果", en: "All" },
  "logs.outcome.ok": { zh: "成功", en: "OK" },
  "logs.outcome.fail": { zh: "失败", en: "Failed" },
  "logs.searchPlaceholder": { zh: "搜索事件、用户名、IP 或目标…", en: "Search event, user, IP, or target…" },
  "logs.allUsers": { zh: "全部用户", en: "All users" },
  "logs.autoRefresh": { zh: "5s 自动刷新", en: "Auto 5s" },
  "logs.exportCsv": { zh: "导出 CSV", en: "Export CSV" },
  "logs.exportJson": { zh: "导出 JSON", en: "Export JSON" },
  "logs.exportSuccess": { zh: "日志已导出", en: "Logs exported" },
  "logs.exportError": { zh: "导出失败", en: "Export failed" },
  "logs.colTime": { zh: "时间", en: "Time" },
  "logs.colCategory": { zh: "分类", en: "Category" },
  "logs.colEvent": { zh: "事件", en: "Event" },
  "logs.colOutcome": { zh: "结果", en: "Outcome" },
  "logs.colUser": { zh: "用户", en: "User" },
  "logs.colIp": { zh: "来源 IP", en: "IP" },
  "logs.colTarget": { zh: "目标 / 详情", en: "Target / Detail" },
  "logs.emptyTitle": { zh: "没有匹配的审计日志", en: "No matching audit logs" },
  "logs.emptyDesc": {
    zh: "尝试放宽筛选条件或清空搜索关键词。",
    en: "Try broadening your filters or clearing the search query.",
  },
  "logs.showingRange": {
    zh: "第 {from}–{to} 条，共 {total} 条",
    en: "Showing {from}–{to} of {total}",
  },
  "logs.prevPage": { zh: "上一页", en: "Previous" },
  "logs.nextPage": { zh: "下一页", en: "Next" },

  // Releases
  "releases.title": { zh: "安装包与更新源", en: "Releases & Feeds" },
  "releases.disabledTitle": { zh: "安装包托管未启用", en: "Release hosting is disabled" },
  "releases.disabledDesc": {
    zh: "服务器未配置静态安装包目录（RELEASES_DIR），如需分发桌面端与移动端安装包请在服务端启用。",
    en: "The relay server does not have release hosting enabled. Configure RELEASES_DIR on the server to host artifacts.",
  },
  "releases.totalStorage": { zh: "总占用空间", en: "Total Storage" },
  "releases.totalBuilds": { zh: "安装包数量", en: "Artifacts" },
  "releases.totalDownloads": { zh: "总下载次数", en: "Downloads" },
  "releases.feedsCount": { zh: "更新清单", en: "Update Feeds" },
  "releases.group.android": { zh: "Android Nitro", en: "Android Nitro" },
  "releases.group.macos": { zh: "macOS (arm64)", en: "macOS (arm64)" },
  "releases.group.windows": { zh: "Windows (x64)", en: "Windows (x64)" },
  "releases.group.other": { zh: "其他文件", en: "Other Artifacts" },
  "releases.colFile": { zh: "文件名", en: "File" },
  "releases.colSize": { zh: "大小", en: "Size" },
  "releases.colUpdated": { zh: "发布时间", en: "Updated" },
  "releases.colDownloads": { zh: "下载次数", en: "Downloads" },
  "releases.colLastDownload": { zh: "最近下载", en: "Last Downloaded" },
  "releases.latest": { zh: "最新", en: "Latest" },
  "releases.protected": { zh: "受保护", en: "Protected" },
  "releases.companions": { zh: "附带文件", en: "Companions" },
  "releases.copyUrl": { zh: "复制链接", en: "Copy URL" },
  "releases.urlCopied": { zh: "下载链接已复制", en: "Download URL copied" },
  "releases.download": { zh: "下载", en: "Download" },
  "releases.deleteProtectedHint": {
    zh: "最新版本受保护，不可删除",
    en: "Latest release is protected and cannot be deleted",
  },
  "releases.deleteTitle": { zh: "删除历史安装包", en: "Delete Release Artifact" },
  "releases.deleteMessage": {
    zh: "确定要永久删除「{name}」吗？此操作无法撤销。",
    en: "Permanently delete \"{name}\"? This action cannot be undone.",
  },
  "releases.deleteWithCompanions": {
    zh: "确定要永久删除「{name}」及其 {count} 个附带校验/差分文件吗？此操作无法撤销。",
    en: "Permanently delete \"{name}\" and {count} companion file(s)? This cannot be undone.",
  },
  "releases.deleted": { zh: "已删除 {count} 个文件", en: "Deleted {count} file(s)" },
  "releases.emptyGroup": { zh: "该平台暂无安装包", en: "No builds for this platform" },
  "releases.feedsTitle": { zh: "自动更新清单 (Feeds)", en: "Update Feeds" },
  "releases.noFeeds": { zh: "暂无更新清单文件", en: "No update feed manifests" },

  // Accounts (Admin only)
  "accounts.title": { zh: "账号管理", en: "Account Management" },
  "accounts.create": { zh: "新建账号", en: "New Account" },
  "accounts.searchPlaceholder": { zh: "筛选用户名或显示名称…", en: "Filter by username or display name…" },
  "accounts.colUser": { zh: "账号", en: "Account" },
  "accounts.colRole": { zh: "角色", en: "Role" },
  "accounts.colStatus": { zh: "状态", en: "Status" },
  "accounts.colResources": { zh: "主机 / 设备 / 会话", en: "Hosts / Devices / Sessions" },
  "accounts.statusActive": { zh: "正常", en: "Active" },
  "accounts.statusDisabled": { zh: "已停用", en: "Disabled" },
  "accounts.you": { zh: "当前账号", en: "You" },
  "accounts.resetPassword": { zh: "重置密码", en: "Reset Password" },
  "accounts.editAccount": { zh: "编辑账号", en: "Edit" },
  "accounts.enable": { zh: "启用", en: "Enable" },
  "accounts.disable": { zh: "停用", en: "Disable" },
  "accounts.makeAdmin": { zh: "设为管理员", en: "Promote to Admin" },
  "accounts.makeUser": { zh: "降为普通用户", en: "Set as User" },
  "accounts.selfProtected": { zh: "不能对当前登录账号执行此操作", en: "Cannot perform this action on your own account" },
  "accounts.lastAdminProtected": { zh: "至少保留一个处于启用状态的管理员账号", en: "At least one active admin account must remain" },
  "accounts.emptyTitle": { zh: "暂无账号", en: "No accounts found" },
  "accounts.emptyDesc": { zh: "点击右上角按钮创建新的 Relay 用户账号。", en: "Create a new Relay user account to get started." },
  "accounts.createTitle": { zh: "新建 Relay 账号", en: "Create Relay Account" },
  "accounts.displayName": { zh: "显示名称", en: "Display Name" },
  "accounts.displayNamePlaceholder": { zh: "可选，例如：张三", en: "Optional, e.g. Alice" },
  "accounts.usernameHint": { zh: "仅支持字母、数字、下划线或短横线", en: "Letters, numbers, underscores, or hyphens" },
  "accounts.created": { zh: "账号「{name}」已创建", en: "Account \"{name}\" created" },
  "accounts.updated": { zh: "账号已更新", en: "Account updated" },
  "accounts.editTitle": { zh: "编辑账号「{name}」", en: "Edit Account \"{name}\"" },
  "accounts.resetTitle": { zh: "重置密码 — {name}", en: "Reset Password — {name}" },
  "accounts.resetDone": { zh: "已重置「{name}」的密码", en: "Password reset for \"{name}\"" },
  "accounts.deleteTitle": { zh: "删除账号", en: "Delete Account" },
  "accounts.deleteMessage": {
    zh: "确定要删除账号「{name}」吗？该账号关联的会话与绑定信息将被一并清理。",
    en: "Delete account \"{name}\"? All associated sessions and bindings will be removed.",
  },
  "accounts.deleted": { zh: "账号「{name}」已删除", en: "Account \"{name}\" deleted" },
} as const;

export type TranslationKey = keyof typeof DICTIONARY;

export function parseTimestamp(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value === "number") {
    // Handle Unix seconds vs milliseconds
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const asNum = Number(value);
  if (!Number.isNaN(asNum) && /^\d+$/.test(value.trim())) {
    const ms = asNum < 1e12 ? asNum * 1000 : asNum;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return "0 B";
  }
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let unitIdx = 0;
  while (val >= 1024 && unitIdx < units.length - 1) {
    val /= 1024;
    unitIdx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[unitIdx]}`;
}

interface I18nContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  formatDateTime: (value: string | number | null | undefined) => string;
  formatRelativeTime: (value: string | number | null | undefined) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(getInitialLang);

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    try {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // ignore
    }
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => (prev === "zh" ? "en" : "zh"));
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>): string => {
      let text: string = DICTIONARY[key][lang];
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          text = text.replaceAll(`{${k}}`, String(v));
        }
      }
      return text;
    },
    [lang],
  );

  const formatDateTime = useCallback(
    (value: string | number | null | undefined): string => {
      const date = parseTimestamp(value);
      if (!date) return "—";
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    },
    [],
  );

  const formatRelativeTime = useCallback(
    (value: string | number | null | undefined): string => {
      const date = parseTimestamp(value);
      if (!date) return lang === "zh" ? "从未" : "Never";
      const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
      if (diffSec < 0) {
        const aheadMin = Math.ceil(Math.abs(diffSec) / 60);
        if (aheadMin < 60) {
          return lang === "zh" ? `${aheadMin} 分钟后` : `in ${aheadMin}m`;
        }
        const aheadHours = Math.ceil(aheadMin / 60);
        if (aheadHours < 24) {
          return lang === "zh" ? `${aheadHours} 小时后` : `in ${aheadHours}h`;
        }
        const aheadDays = Math.ceil(aheadHours / 24);
        return lang === "zh" ? `${aheadDays} 天后` : `in ${aheadDays}d`;
      }
      if (diffSec < 45) return lang === "zh" ? "刚刚" : "just now";
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return lang === "zh" ? `${diffMin} 分钟前` : `${diffMin}m ago`;
      const diffHours = Math.floor(diffMin / 60);
      if (diffHours < 24) return lang === "zh" ? `${diffHours} 小时前` : `${diffHours}h ago`;
      const diffDays = Math.floor(diffHours / 24);
      if (diffDays < 30) return lang === "zh" ? `${diffDays} 天前` : `${diffDays}d ago`;
      return formatDateTime(value);
    },
    [lang, formatDateTime],
  );

  const value = useMemo(
    () => ({ lang, setLang, toggleLang, t, formatDateTime, formatRelativeTime }),
    [lang, setLang, toggleLang, t, formatDateTime, formatRelativeTime],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
