import {
  AlertCircle,
  KeyRound,
  Laptop,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Smartphone,
  Trash2,
  UserCheck,
  UserMinus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Modal,
  useToast,
} from "../components/ui";
import { useI18n } from "../i18n";
import type { AdminUserItem, AuthUser, UserRole } from "../types";

export function AccountsView({ currentUser }: { currentUser: AuthUser }) {
  const { t, formatDateTime, formatRelativeTime } = useI18n();
  const { toast } = useToast();

  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState("");

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [editUser, setEditUser] = useState<AdminUserItem | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUserItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUserItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadUsers = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await api.getUsers();
        setUsers(res.users);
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
    void loadUsers(false);
  }, [loadUsers]);

  const activeAdminCount = useMemo(
    () => users.filter((u) => u.role === "admin" && !u.disabled).length,
    [users],
  );

  const filteredUsers = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.username.toLowerCase().includes(q) ||
        (u.displayName || "").toLowerCase().includes(q),
    );
  }, [users, filter]);

  const isLastActiveAdmin = (u: AdminUserItem) =>
    u.role === "admin" && !u.disabled && activeAdminCount <= 1;

  const handleToggleDisabled = async (u: AdminUserItem) => {
    setBusyId(u.id);
    try {
      const res = await api.updateUser(u.id, { disabled: !u.disabled });
      setUsers((prev) =>
        prev.map((item) =>
          item.id === u.id ? { ...item, ...res.user } : item,
        ),
      );
      toast(t("accounts.updated"), "success");
    } catch (err) {
      toast(
        err instanceof ApiError ? err.message : t("common.errorLoad"),
        "error",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleRole = async (u: AdminUserItem) => {
    const nextRole: UserRole = u.role === "admin" ? "user" : "admin";
    setBusyId(u.id);
    try {
      const res = await api.updateUser(u.id, { role: nextRole });
      setUsers((prev) =>
        prev.map((item) =>
          item.id === u.id ? { ...item, ...res.user } : item,
        ),
      );
      toast(t("accounts.updated"), "success");
    } catch (err) {
      toast(
        err instanceof ApiError ? err.message : t("common.errorLoad"),
        "error",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteUser(deleteTarget.id);
      setUsers((prev) => prev.filter((u) => u.id !== deleteTarget.id));
      toast(t("accounts.deleted", { name: deleteTarget.username }), "success");
      setDeleteTarget(null);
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
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          {t("accounts.title")}
        </h1>
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => setCreateOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            {t("accounts.create")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={refreshing}
            onClick={() => void loadUsers(true)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t("common.refresh")}
          </Button>
        </div>
      </div>

      {/* Search */}
      <div className="relative max-w-xs">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("accounts.searchPlaceholder")}
          className="h-8 w-full rounded-lg border border-zinc-200 bg-white pr-8 pl-8 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600"
        />
        {filter && (
          <button
            type="button"
            onClick={() => setFilter("")}
            aria-label={t("common.clear")}
            className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/60">
        {loading ? (
          <div className="p-8 text-center text-xs text-zinc-500">
            {t("common.loading")}
          </div>
        ) : filteredUsers.length === 0 ? (
          <EmptyState
            icon={<Users className="h-4 w-4" />}
            title={t("accounts.emptyTitle")}
            description={t("accounts.emptyDesc")}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200/70 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/70 dark:bg-zinc-950/40 dark:text-zinc-400">
                  <th className="px-4 py-2.5">{t("accounts.colUser")}</th>
                  <th className="px-3 py-2.5">{t("accounts.colRole")}</th>
                  <th className="px-3 py-2.5">{t("accounts.colStatus")}</th>
                  <th className="px-3 py-2.5">{t("accounts.colResources")}</th>
                  <th className="px-3 py-2.5">{t("common.createdAt")}</th>
                  <th className="px-4 py-2.5 text-right">{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  const lastAdmin = isLastActiveAdmin(u);
                  const protectedReason = isSelf
                    ? t("accounts.selfProtected")
                    : lastAdmin
                      ? t("accounts.lastAdminProtected")
                      : undefined;
                  const rowBusy = busyId === u.id;

                  return (
                    <tr
                      key={u.id}
                      className={`hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30 ${
                        u.disabled ? "opacity-75" : ""
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-zinc-900 dark:text-zinc-100">
                            {u.displayName || u.username}
                          </span>
                          {isSelf && (
                            <Badge variant="info">{t("accounts.you")}</Badge>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                          @{u.username}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <Badge
                          variant={u.role === "admin" ? "violet" : "neutral"}
                        >
                          {u.role === "admin"
                            ? t("role.admin")
                            : t("role.user")}
                        </Badge>
                      </td>
                      <td className="px-3 py-3">
                        <Badge variant={u.disabled ? "danger" : "success"}>
                          {u.disabled
                            ? t("accounts.statusDisabled")
                            : t("accounts.statusActive")}
                        </Badge>
                      </td>
                      <td className="px-3 py-3">
                        <div className="tabular-nums flex items-center gap-3 text-zinc-600 dark:text-zinc-300">
                          <span
                            className="inline-flex items-center gap-1"
                            title={t("overview.kpiHosts")}
                          >
                            <Laptop className="h-3 w-3 text-zinc-400" />
                            {u.environmentCount}
                          </span>
                          <span
                            className="inline-flex items-center gap-1"
                            title={t("overview.kpiDevices")}
                          >
                            <Smartphone className="h-3 w-3 text-zinc-400" />
                            {u.deviceCount}
                          </span>
                          <span
                            className="inline-flex items-center gap-1"
                            title={t("overview.kpiSessions")}
                          >
                            <KeyRound className="h-3 w-3 text-zinc-400" />
                            {u.activeSessionCount}
                          </span>
                        </div>
                      </td>
                      <td
                        className="tabular-nums whitespace-nowrap px-3 py-3 text-zinc-500 dark:text-zinc-400"
                        title={formatDateTime(u.createdAt)}
                      >
                        {formatRelativeTime(u.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="xs"
                            title={t("accounts.editAccount")}
                            onClick={() => setEditUser(u)}
                          >
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() => setResetTarget(u)}
                          >
                            <KeyRound className="h-3 w-3" />
                            {t("accounts.resetPassword")}
                          </Button>
                          <Button
                            variant="secondary"
                            size="xs"
                            loading={rowBusy}
                            disabled={
                              rowBusy ||
                              (u.role === "admin" && (isSelf || lastAdmin))
                            }
                            title={
                              u.role === "admin" && protectedReason
                                ? protectedReason
                                : u.role === "admin"
                                  ? t("accounts.makeUser")
                                  : t("accounts.makeAdmin")
                            }
                            onClick={() => void handleToggleRole(u)}
                          >
                            <Shield className="h-3 w-3" />
                            {u.role === "admin"
                              ? t("accounts.makeUser")
                              : t("accounts.makeAdmin")}
                          </Button>
                          <Button
                            variant="secondary"
                            size="xs"
                            loading={rowBusy}
                            disabled={
                              rowBusy ||
                              (!u.disabled && (isSelf || lastAdmin))
                            }
                            title={
                              !u.disabled && protectedReason
                                ? protectedReason
                                : u.disabled
                                  ? t("accounts.enable")
                                  : t("accounts.disable")
                            }
                            onClick={() => void handleToggleDisabled(u)}
                          >
                            {u.disabled ? (
                              <UserCheck className="h-3 w-3" />
                            ) : (
                              <UserMinus className="h-3 w-3" />
                            )}
                            {u.disabled
                              ? t("accounts.enable")
                              : t("accounts.disable")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={isSelf || lastAdmin}
                            title={protectedReason ?? t("common.delete")}
                            className={
                              isSelf || lastAdmin
                                ? ""
                                : "text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-500/10"
                            }
                            onClick={() => setDeleteTarget(u)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create User Modal */}
      <CreateUserModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void loadUsers(true);
        }}
      />

      {/* Edit User Modal */}
      <EditUserModal
        user={editUser}
        protectedRole={
          editUser
            ? editUser.id === currentUser.id || isLastActiveAdmin(editUser)
            : false
        }
        onClose={() => setEditUser(null)}
        onUpdated={() => {
          setEditUser(null);
          void loadUsers(true);
        }}
      />

      {/* Reset Password Modal */}
      <ResetPasswordModal
        user={resetTarget}
        onClose={() => setResetTarget(null)}
      />

      {/* Delete Confirm */}
      <ConfirmDialog
        open={!!deleteTarget}
        title={t("accounts.deleteTitle")}
        message={
          deleteTarget
            ? t("accounts.deleteMessage", { name: deleteTarget.username })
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

function CreateUserModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setUsername("");
      setDisplayName("");
      setPassword("");
      setRole("user");
      setError(null);
    }
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError(t("auth.emptyCreds"));
      return;
    }
    if (password.length < 6) {
      setError(t("password.tooShort"));
      return;
    }
    setSubmitting(true);
    try {
      await api.createUser({
        username: trimmedUser,
        password,
        displayName: displayName.trim() || undefined,
        role,
      });
      toast(t("accounts.created", { name: trimmedUser }), "success");
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.errorLoad"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} title={t("accounts.createTitle")} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("auth.username")}
          </label>
          <input
            type="text"
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={t("auth.usernamePlaceholder")}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
          />
          <p className="mt-1 text-[11px] text-zinc-400 dark:text-zinc-500">
            {t("accounts.usernameHint")}
          </p>
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("accounts.displayName")}
          </label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={t("accounts.displayNamePlaceholder")}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("auth.password")}
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("password.newPlaceholder")}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("accounts.colRole")}
          </label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-500"
          >
            <option value="user">{t("role.user")}</option>
            <option value="admin">{t("role.admin")}</option>
          </select>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={submitting}>
            {t("common.create")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function EditUserModal({
  user,
  protectedRole,
  onClose,
  onUpdated,
}: {
  user: AdminUserItem | null;
  protectedRole: boolean;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user) {
      setDisplayName(user.displayName ?? "");
      setRole(user.role);
      setError(null);
    }
  }, [user]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.updateUser(user.id, {
        displayName: displayName.trim(),
        role,
      });
      toast(t("accounts.updated"), "success");
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.errorLoad"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={!!user}
      title={user ? t("accounts.editTitle", { name: user.username }) : ""}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("accounts.displayName")}
          </label>
          <input
            type="text"
            autoFocus
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={t("accounts.displayNamePlaceholder")}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("accounts.colRole")}
          </label>
          <select
            value={role}
            disabled={protectedRole && user?.role === "admin"}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-400 focus:outline-none disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-500"
          >
            <option value="user">{t("role.user")}</option>
            <option value="admin">{t("role.admin")}</option>
          </select>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={submitting}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ResetPasswordModal({
  user,
  onClose,
}: {
  user: AdminUserItem | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user) {
      setNewPassword("");
      setConfirmPassword("");
      setError(null);
    }
  }, [user]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setError(null);
    if (newPassword.length < 6) {
      setError(t("password.tooShort"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t("password.mismatch"));
      return;
    }
    setSubmitting(true);
    try {
      await api.resetUserPassword(user.id, newPassword);
      toast(t("accounts.resetDone", { name: user.username }), "success");
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.errorLoad"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={!!user}
      title={user ? t("accounts.resetTitle", { name: user.username }) : ""}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("password.new")}
          </label>
          <input
            type="password"
            autoFocus
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t("password.newPlaceholder")}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t("password.confirm")}
          </label>
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t("password.confirmPlaceholder")}
            className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
          />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={submitting}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
