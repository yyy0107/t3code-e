import {
  FileText,
  KeyRound,
  Languages,
  Laptop,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, loadStoredSession, onSessionExpired } from "./api";
import { Badge, Button, ChangePasswordModal, useToast } from "./components/ui";
import { useI18n, type TranslationKey } from "./i18n";
import { useTheme } from "./theme";
import type { AuthUser, NavTab } from "./types";
import { AccountsView } from "./views/AccountsView";
import { AuditLogsView } from "./views/AuditLogsView";
import { DevicesSessionsView } from "./views/DevicesSessionsView";
import { LoginView } from "./views/LoginView";
import { OverviewView } from "./views/OverviewView";
import { ReleasesView } from "./views/ReleasesView";

const SIDEBAR_STORAGE_KEY = "t3-relay-sidebar-collapsed";

interface NavItem {
  id: NavTab;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { id: "overview", labelKey: "nav.overview", icon: LayoutDashboard },
  { id: "devices", labelKey: "nav.devices", icon: Laptop },
  { id: "logs", labelKey: "nav.logs", icon: FileText },
  { id: "releases", labelKey: "nav.releases", icon: Package },
  { id: "accounts", labelKey: "nav.accounts", icon: Users, adminOnly: true },
];

export function App() {
  const { lang, toggleLang, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { toast } = useToast();

  const [user, setUser] = useState<AuthUser | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [activeTab, setActiveTab] = useState<NavTab>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  // Bootstrap existing session
  useEffect(() => {
    const stored = loadStoredSession();
    if (!stored) {
      setBootstrapping(false);
      return;
    }
    api
      .getMe()
      .then((res) => {
        setUser(res.user);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setBootstrapping(false);
      });
  }, []);

  // Listen for forced logout on failed refresh
  useEffect(() => {
    return onSessionExpired(() => {
      setUser(null);
      setActiveTab("overview");
      toast(t("common.sessionExpired"), "error");
    });
  }, [t, toast]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const visibleNavItems = useMemo(
    () =>
      NAV_ITEMS.filter(
        (item) => !item.adminOnly || user?.role === "admin",
      ),
    [user?.role],
  );

  // Guard active tab if role changes
  useEffect(() => {
    if (activeTab === "accounts" && user && user.role !== "admin") {
      setActiveTab("overview");
    }
  }, [activeTab, user]);

  const handleSignOut = async () => {
    await api.logout();
    setUser(null);
    setActiveTab("overview");
    setMobileMenuOpen(false);
    toast(t("auth.signedOut"), "info");
  };

  const handleNavigate = (tab: NavTab) => {
    if (tab === "accounts" && user?.role !== "admin") return;
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  if (bootstrapping) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="flex items-center gap-2.5 text-xs text-zinc-500 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{t("auth.verifying")}</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        onAuthenticated={(loggedInUser) => {
          setUser(loggedInUser);
          setActiveTab("overview");
        }}
      />
    );
  }

  const serverHost =
    typeof window !== "undefined" ? window.location.host : "localhost";

  return (
    <div className="flex min-h-screen bg-zinc-50 text-zinc-950 dark:bg-zinc-950 dark:text-zinc-50">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden shrink-0 flex-col border-r border-zinc-200/80 bg-white transition-[width] duration-150 lg:flex dark:border-zinc-800/80 dark:bg-zinc-900/50 ${
          sidebarCollapsed ? "w-16" : "w-56"
        }`}
      >
        {/* Brand */}
        <div className="flex h-14 items-center justify-between border-b border-zinc-200/80 px-3.5 dark:border-zinc-800/80">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 font-mono text-xs font-bold text-white dark:bg-zinc-100 dark:text-zinc-950">
              T3
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                  {t("app.name")}
                </div>
                <div className="truncate font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                  {serverHost}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Navigation */}
        <nav className="flex-1 space-y-1 p-2.5">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={sidebarCollapsed ? t(item.labelKey) : undefined}
                onClick={() => handleNavigate(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                  sidebarCollapsed ? "justify-center" : ""
                } ${
                  active
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                    : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-100"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && (
                  <span className="truncate">{t(item.labelKey)}</span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Collapse button */}
        <div className="border-t border-zinc-200/80 p-2.5 dark:border-zinc-800/80">
          <button
            type="button"
            onClick={toggleSidebar}
            title={
              sidebarCollapsed
                ? t("common.expandSidebar")
                : t("common.collapseSidebar")
            }
            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 ${
              sidebarCollapsed ? "justify-center" : ""
            }`}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <>
                <PanelLeftClose className="h-4 w-4" />
                <span>{t("common.collapseSidebar")}</span>
              </>
            )}
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/45 backdrop-blur-[2px] lg:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileMenuOpen(false);
          }}
        >
          <div className="flex w-64 flex-col border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex h-14 items-center justify-between border-b border-zinc-200/80 px-4 dark:border-zinc-800/80">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 font-mono text-xs font-bold text-white dark:bg-zinc-100 dark:text-zinc-950">
                  T3
                </div>
                <span className="text-xs font-semibold">{t("app.name")}</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label={t("common.close")}
                className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-3">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                      active
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                        : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-100"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{t(item.labelKey)}</span>
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-zinc-200/80 p-3 dark:border-zinc-800/80">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  {user.displayName || user.username}
                </span>
                <Badge variant={user.role === "admin" ? "violet" : "neutral"}>
                  {user.role === "admin" ? t("role.admin") : t("role.user")}
                </Badge>
              </div>
              <Button
                variant="secondary"
                size="sm"
                className="mb-1.5 w-full justify-start"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setPasswordModalOpen(true);
                }}
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t("password.change")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                onClick={() => void handleSignOut()}
              >
                <LogOut className="h-3.5 w-3.5" />
                {t("auth.signOut")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Header */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-zinc-200/80 bg-white/90 px-4 backdrop-blur-sm lg:px-6 dark:border-zinc-800/80 dark:bg-zinc-950/90">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={t("common.openMenu")}
              className="rounded-md p-1.5 text-zinc-600 hover:bg-zinc-100 lg:hidden dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 lg:hidden">
              <div className="flex h-6 w-6 items-center justify-center rounded-md bg-zinc-900 font-mono text-[10px] font-bold text-white dark:bg-zinc-100 dark:text-zinc-950">
                T3
              </div>
              <span className="text-xs font-semibold">{t("app.name")}</span>
            </div>
            <div className="hidden items-center gap-2 lg:flex">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                {t(
                  NAV_ITEMS.find((n) => n.id === activeTab)?.labelKey ??
                    "nav.overview",
                )}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Current User Badge */}
            <div className="hidden items-center gap-2 rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-1 sm:flex dark:border-zinc-800 dark:bg-zinc-900">
              <span className="max-w-[140px] truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">
                {user.displayName || user.username}
              </span>
              <Badge variant={user.role === "admin" ? "violet" : "neutral"}>
                {user.role === "admin" ? t("role.admin") : t("role.user")}
              </Badge>
            </div>

            {/* Change Password */}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPasswordModalOpen(true)}
              title={t("password.change")}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span className="hidden md:inline">{t("password.change")}</span>
            </Button>

            {/* Language Toggle */}
            <Button
              variant="secondary"
              size="sm"
              onClick={toggleLang}
              title="中 / EN"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>{lang === "zh" ? "EN" : "中"}</span>
            </Button>

            {/* Theme Toggle */}
            <Button
              variant="secondary"
              size="sm"
              onClick={toggleTheme}
              aria-label={
                theme === "dark" ? t("common.themeLight") : t("common.themeDark")
              }
              title={
                theme === "dark" ? t("common.themeLight") : t("common.themeDark")
              }
            >
              {theme === "dark" ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </Button>

            {/* Sign Out */}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void handleSignOut()}
              title={t("auth.signOut")}
              className="text-zinc-600 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t("auth.signOut")}</span>
            </Button>
          </div>
        </header>

        {/* Mobile Quick Nav Tabs */}
        <div className="flex gap-1 overflow-x-auto border-b border-zinc-200/80 bg-white px-3 py-2 lg:hidden dark:border-zinc-800/80 dark:bg-zinc-900/50">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                    : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </div>

        {/* Page Container */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 lg:px-6">
          {activeTab === "overview" && (
            <OverviewView user={user} onNavigate={handleNavigate} />
          )}
          {activeTab === "devices" && <DevicesSessionsView />}
          {activeTab === "logs" && <AuditLogsView user={user} />}
          {activeTab === "releases" && <ReleasesView user={user} />}
          {activeTab === "accounts" && user.role === "admin" && (
            <AccountsView currentUser={user} />
          )}
        </main>
      </div>

      <ChangePasswordModal
        open={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
      />
    </div>
  );
}
