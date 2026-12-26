import {
  AlertCircle,
  Eye,
  EyeOff,
  Languages,
  Moon,
  Server,
  Sun,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { Button } from "../components/ui";
import { useI18n } from "../i18n";
import { useTheme } from "../theme";
import type { AuthUser } from "../types";

export function LoginView({
  onAuthenticated,
}: {
  onAuthenticated: (user: AuthUser) => void;
}) {
  const { lang, toggleLang, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const serverHost =
    typeof window !== "undefined" ? window.location.host : "localhost";

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = username.trim();
    if (!trimmed || !password) {
      setError(t("auth.emptyCreds"));
      return;
    }
    setLoading(true);
    try {
      const session = await api.login(trimmed, password);
      onAuthenticated(session.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.status === 401 ? t("auth.loginError") : err.message);
      } else {
        setError(t("auth.loginError"));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-12 dark:bg-zinc-950">
      <div className="fixed top-4 right-4 flex items-center gap-1.5">
        <Button
          variant="secondary"
          size="sm"
          onClick={toggleLang}
          aria-label="Switch language"
        >
          <Languages className="h-3.5 w-3.5" />
          <span>{lang === "zh" ? "EN" : "中"}</span>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={toggleTheme}
          aria-label={theme === "dark" ? t("common.themeLight") : t("common.themeDark")}
        >
          {theme === "dark" ? (
            <Sun className="h-3.5 w-3.5" />
          ) : (
            <Moon className="h-3.5 w-3.5" />
          )}
        </Button>
      </div>

      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-900 text-white shadow-sm dark:border-zinc-700 dark:bg-zinc-100 dark:text-zinc-950">
            <span className="font-mono text-sm font-bold tracking-tight">T3</span>
          </div>
          <h1 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            {t("auth.loginTitle")}
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t("auth.loginDesc")}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-200/90 bg-white p-6 shadow-sm dark:border-zinc-800/90 dark:bg-zinc-900/80">
          <div className="mb-5 flex items-center justify-between rounded-lg border border-zinc-200/80 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950/70">
            <span className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              <Server className="h-3.5 w-3.5" />
              {t("auth.relayServer")}
            </span>
            <span className="font-mono text-xs font-medium text-zinc-800 dark:text-zinc-200">
              {serverHost}
            </span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="login-username"
                className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                {t("auth.username")}
              </label>
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t("auth.usernamePlaceholder")}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                {t("auth.password")}
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("auth.passwordPlaceholder")}
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 pr-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={
                    showPassword ? t("auth.hidePassword") : t("auth.showPassword")
                  }
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={loading}
              className="w-full"
            >
              {loading ? t("auth.signingIn") : t("auth.signIn")}
            </Button>
          </form>
        </div>

        <p className="mt-5 text-center text-[11px] text-zinc-400 dark:text-zinc-500">
          {t("app.name")} · {t("app.subtitle")}
        </p>
      </div>
    </div>
  );
}
