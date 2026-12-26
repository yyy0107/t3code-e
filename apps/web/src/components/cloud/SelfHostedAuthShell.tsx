import { normalizeSelfHostedRelayInput } from "@t3tools/client-runtime/relay";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, LogOutIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";

import { resolveCloudPublicConfig } from "../../cloud/publicConfig";
import {
  closeSelfHostedAuthDialog,
  selfHostedAuthController,
  useSelfHostedAuthDialogMode,
  useSelfHostedAuthSnapshot,
} from "../../cloud/selfHostedAuth";
import { I18nProvider } from "../../i18n/I18nProvider";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { MobileClientsUserProfilePage } from "../clerk/MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "../clerk/T3ConnectUserProfilePage";
import { SelfHostedBoundDevicesSummary } from "./SelfHostedBoundDevicesSummary";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

/** Hydrates self-hosted auth state and hosts the sign-in / account modal without loading Clerk. */
export default function SelfHostedAuthShell({ children }: { readonly children: ReactNode }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates persisted self-hosted auth credentials once on app mount
  useEffect(() => {
    void selfHostedAuthController.hydrate();
  }, []);

  return (
    <>
      {children}
      <I18nProvider>
        <AppAtomRegistryProvider>
          <SelfHostedAuthDialog />
        </AppAtomRegistryProvider>
      </I18nProvider>
    </>
  );
}

function SelfHostedAuthDialog() {
  const mode = useSelfHostedAuthDialogMode();
  const snapshot = useSelfHostedAuthSnapshot();
  const open = mode !== "closed";

  if (!open) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => (nextOpen ? undefined : closeSelfHostedAuthDialog())}
    >
      {snapshot.isSignedIn ? <SignedInAccountPopup /> : <SignInPopup />}
    </Dialog>
  );
}

function SignInPopup() {
  const gt = useGT();
  const snapshot = useSelfHostedAuthSnapshot();
  const initialRelayUrl = snapshot.relayUrl ?? resolveCloudPublicConfig().relayUrl ?? "";
  const serverUrlId = useId();
  const usernameId = useId();
  const passwordId = useId();
  const [serverUrl, setServerUrl] = useState(initialRelayUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedServerUrl = normalizeSelfHostedRelayInput(serverUrl);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!normalizedServerUrl) {
      setError(
        gt`Please enter a valid server address, e.g. http://47.100.0.130 or 192.168.1.10:8787.`,
      );
      return;
    }
    if (!username.trim() || !password) {
      setError(gt`Please enter your username and password.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await selfHostedAuthController.signIn({
        relayUrl: normalizedServerUrl,
        username: username.trim(),
        password,
      });
      setPassword("");
      closeSelfHostedAuthDialog();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Sign in failed.`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogPopup className="max-w-md">
      <form className="flex min-h-0 flex-col" onSubmit={(event) => void handleSubmit(event)}>
        <DialogHeader>
          <DialogTitle>
            <T>Sign in to T3 Connect</T>
          </DialogTitle>
          <DialogDescription>
            <T>Configure your self-hosted server address and sign in with your account.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={serverUrlId}>
                <T>Server address (IP:port)</T>
              </Label>
              <Input
                id={serverUrlId}
                type="text"
                inputMode="url"
                value={serverUrl}
                onChange={(event) => {
                  setServerUrl(event.currentTarget.value);
                  setError(null);
                }}
                autoComplete="url"
                spellCheck={false}
                disabled={submitting}
                placeholder="http://47.100.0.130:8787"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={usernameId}>
                <T>Username</T>
              </Label>
              <Input
                id={usernameId}
                value={username}
                onChange={(event) => {
                  setUsername(event.currentTarget.value);
                  setError(null);
                }}
                autoComplete="username"
                autoFocus={Boolean(initialRelayUrl)}
                disabled={submitting}
                placeholder="admin"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={passwordId}>
                <T>Password</T>
              </Label>
              <Input
                id={passwordId}
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.currentTarget.value);
                  setError(null);
                }}
                autoComplete="current-password"
                disabled={submitting}
                placeholder="••••••••"
              />
            </div>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={closeSelfHostedAuthDialog}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            disabled={submitting || !serverUrl.trim() || !username.trim() || !password}
          >
            {submitting ? gt`Signing in…` : gt`Sign in`}
          </Button>
        </DialogFooter>
      </form>
    </DialogPopup>
  );
}

function SignedInAccountPopup() {
  const gt = useGT();
  const snapshot = useSelfHostedAuthSnapshot();
  const relayUrl =
    snapshot.session?.relayUrl ?? snapshot.relayUrl ?? resolveCloudPublicConfig().relayUrl;
  const currentPasswordId = useId();
  const newPasswordId = useId();
  const [signingOut, setSigningOut] = useState(false);
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await selfHostedAuthController.signOut();
      closeSelfHostedAuthDialog();
    } finally {
      setSigningOut(false);
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!currentPassword || newPassword.length < 6) return;
    setChangingPassword(true);
    setPasswordError(null);
    setPasswordMessage(null);
    try {
      await selfHostedAuthController.changePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setPasswordMessage(gt`Password updated.`);
      setShowPasswordForm(false);
    } catch (cause) {
      setPasswordError(cause instanceof Error ? cause.message : gt`Failed to update password.`);
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <DialogPopup className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          {snapshot.user?.displayName || snapshot.user?.username || gt`Account`}
        </DialogTitle>
        <DialogDescription>
          @{snapshot.user?.username}
          {relayUrl ? ` · ${relayUrl}` : ""}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {passwordMessage ? (
          <p className="text-sm text-muted-foreground">{passwordMessage}</p>
        ) : null}
        {showPasswordForm ? (
          <form
            className="space-y-3 rounded-lg border border-border p-4"
            onSubmit={(event) => void handleChangePassword(event)}
          >
            <div className="space-y-1.5">
              <Label htmlFor={currentPasswordId}>
                <T>Current password</T>
              </Label>
              <Input
                id={currentPasswordId}
                type="password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.currentTarget.value)}
                autoComplete="current-password"
                disabled={changingPassword}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={newPasswordId}>
                <T>New password</T>
              </Label>
              <Input
                id={newPasswordId}
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.currentTarget.value)}
                autoComplete="new-password"
                disabled={changingPassword}
                placeholder={gt`At least 6 characters`}
              />
            </div>
            {passwordError ? <p className="text-sm text-destructive">{passwordError}</p> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={changingPassword}
                onClick={() => setShowPasswordForm(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={changingPassword || !currentPassword || newPassword.length < 6}
              >
                {changingPassword ? gt`Updating…` : gt`Save new password`}
              </Button>
            </div>
          </form>
        ) : null}
        <SelfHostedBoundDevicesSummary showManageAction={false} showDeviceTags={false} />
        <T3ConnectUserProfilePage />
        <div className="mt-6 border-t pt-6">
          <MobileClientsUserProfilePage />
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={signingOut || changingPassword}
          onClick={() => {
            setShowPasswordForm((prev) => !prev);
            setPasswordError(null);
            setPasswordMessage(null);
          }}
        >
          <KeyRoundIcon />
          {showPasswordForm ? gt`Hide password form` : gt`Change password`}
        </Button>
        <Button
          type="button"
          variant="destructive-outline"
          disabled={signingOut || changingPassword}
          onClick={() => void handleSignOut()}
        >
          <LogOutIcon />
          {signingOut ? gt`Signing out…` : gt`Sign out`}
        </Button>
        <Button type="button" variant="outline" onClick={closeSelfHostedAuthDialog}>
          <T>Close</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
