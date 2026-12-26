import { normalizeSelfHostedRelayInput } from "@t3tools/client-runtime/relay";
import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, LogOutIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";

import { cloudLinkStateAtom } from "../../cloud/cloudLinkState";
import {
  linkEnvironment as linkEnvironmentAtom,
  readLinkState as readLinkStateAtom,
  unlinkEnvironment as unlinkEnvironmentAtom,
  updateEnvironmentPreferences as updateEnvironmentPreferencesAtom,
} from "../../cloud/linkEnvironmentAtoms";
import { refreshManagedRelayAccountState } from "../../cloud/managedRelayState";
import { resolveCloudPublicConfig } from "../../cloud/publicConfig";
import {
  closeSelfHostedAuthDialog,
  selfHostedAuthController,
  useSelfHostedAuthDialogMode,
  useSelfHostedAuthSnapshot,
} from "../../cloud/selfHostedAuth";
import { I18nProvider } from "../../i18n/I18nProvider";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useEnvironmentCanConfigureRelay, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { MobileClientsUserProfilePage } from "../clerk/MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "../clerk/T3ConnectUserProfilePage";
import { SelfHostedBoundDevicesSummary } from "./SelfHostedBoundDevicesSummary";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
  const [signInFlowActive, setSignInFlowActive] = useState(false);
  const open = mode !== "closed";

  if (!open) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !signInFlowActive) closeSelfHostedAuthDialog();
      }}
    >
      {snapshot.isSignedIn && !signInFlowActive ? (
        <SignedInAccountPopup />
      ) : (
        <SignInPopup onSignInFlowChange={setSignInFlowActive} />
      )}
    </Dialog>
  );
}

function SignInPopup({
  onSignInFlowChange,
}: {
  readonly onSignInFlowChange: (active: boolean) => void;
}) {
  const gt = useGT();
  const snapshot = useSelfHostedAuthSnapshot();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canReadRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope);
  const canConfigureRelay = useEnvironmentCanConfigureRelay(primaryEnvironmentId);
  const canRegisterThisDevice =
    primaryEnvironmentId !== null && canReadRelay && canWriteRelay && canConfigureRelay;
  const readLinkState = useAtomCommand(readLinkStateAtom, { reportFailure: false });
  const linkEnvironment = useAtomCommand(linkEnvironmentAtom, { reportFailure: false });
  const unlinkEnvironment = useAtomCommand(unlinkEnvironmentAtom, { reportFailure: false });
  const updatePreferences = useAtomCommand(updateEnvironmentPreferencesAtom, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const initialRelayUrl = snapshot.relayUrl ?? resolveCloudPublicConfig().relayUrl ?? "";
  const serverUrlId = useId();
  const tokenId = useId();
  const [serverUrl, setServerUrl] = useState(initialRelayUrl);
  const [token, setToken] = useState("");
  const [registerThisDevice, setRegisterThisDevice] = useState(true);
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
    if (!token) {
      setError(gt`Please enter your access token.`);
      return;
    }
    setSubmitting(true);
    onSignInFlowChange(true);
    setError(null);
    try {
      const session = await selfHostedAuthController.signIn({
        relayUrl: normalizedServerUrl,
        token,
      });
      if (registerThisDevice && canRegisterThisDevice && primaryEnvironmentId !== null) {
        const target = { environmentId: primaryEnvironmentId };
        const stateResult = await readLinkState({ target });
        const currentState = stateResult._tag === "Success" ? stateResult.value : null;
        if (
          currentState?.linked &&
          currentState.cloudUserId &&
          currentState.cloudUserId !== session.user.id
        ) {
          await unlinkEnvironment({ target, clerkToken: null });
        }
        const linked = await linkEnvironment({
          target,
          clerkToken: session.accessToken,
          mode: "managed",
        });
        if (linked._tag === "Success") {
          await updatePreferences({ target, publishAgentActivity: true });
          appAtomRegistry.refresh(cloudLinkStateAtom(primaryEnvironmentId));
        }
      }
      refreshManagedRelayAccountState(session.user.id);
      await refreshRelayEnvironments();
      setToken("");
      onSignInFlowChange(false);
      closeSelfHostedAuthDialog();
    } catch (cause) {
      onSignInFlowChange(false);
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
            <T>Enter your self-hosted server address and access token.</T>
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
              <Label htmlFor={tokenId}>
                <T>Access token</T>
              </Label>
              <Input
                id={tokenId}
                type="password"
                value={token}
                onChange={(event) => {
                  setToken(event.currentTarget.value);
                  setError(null);
                }}
                autoComplete="current-password"
                autoFocus={Boolean(initialRelayUrl)}
                disabled={submitting}
                placeholder="••••••••"
              />
            </div>
            {canRegisterThisDevice ? (
              <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-muted-foreground">
                <Checkbox
                  checked={registerThisDevice}
                  disabled={submitting}
                  onCheckedChange={(checked) => setRegisterThisDevice(checked === true)}
                />
                <T>Register this device for remote access</T>
              </label>
            ) : null}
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
          <Button type="submit" disabled={submitting || !serverUrl.trim() || !token}>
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
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const relayUrl =
    snapshot.session?.relayUrl ?? snapshot.relayUrl ?? resolveCloudPublicConfig().relayUrl;
  const currentTokenId = useId();
  const newTokenId = useId();
  const [signingOut, setSigningOut] = useState(false);
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [currentToken, setCurrentToken] = useState("");
  const [newToken, setNewToken] = useState("");
  const [changingToken, setChangingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenMessage, setTokenMessage] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes relay hosts and devices once when opening the account dialog
  useEffect(() => {
    refreshManagedRelayAccountState(snapshot.user?.id);
    void refreshRelayEnvironments();
  }, [refreshRelayEnvironments, snapshot.user?.id]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await selfHostedAuthController.signOut();
      closeSelfHostedAuthDialog();
    } finally {
      setSigningOut(false);
    }
  };

  const handleChangeToken = async (event: FormEvent) => {
    event.preventDefault();
    if (!currentToken || newToken.length < 6) return;
    setChangingToken(true);
    setTokenError(null);
    setTokenMessage(null);
    try {
      await selfHostedAuthController.changeToken({ currentToken, newToken });
      setCurrentToken("");
      setNewToken("");
      setTokenMessage(gt`Token updated.`);
      setShowTokenForm(false);
    } catch (cause) {
      setTokenError(cause instanceof Error ? cause.message : gt`Failed to update token.`);
    } finally {
      setChangingToken(false);
    }
  };

  return (
    <DialogPopup className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          <T>T3 Connect</T>
        </DialogTitle>
        {relayUrl ? <DialogDescription>{relayUrl}</DialogDescription> : null}
      </DialogHeader>
      <DialogPanel>
        {tokenMessage ? <p className="text-sm text-muted-foreground">{tokenMessage}</p> : null}
        {showTokenForm ? (
          <form
            className="space-y-3 rounded-lg border border-border p-4"
            onSubmit={(event) => void handleChangeToken(event)}
          >
            <div className="space-y-1.5">
              <Label htmlFor={currentTokenId}>
                <T>Current token</T>
              </Label>
              <Input
                id={currentTokenId}
                type="password"
                value={currentToken}
                onChange={(event) => setCurrentToken(event.currentTarget.value)}
                autoComplete="current-password"
                disabled={changingToken}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={newTokenId}>
                <T>New token</T>
              </Label>
              <Input
                id={newTokenId}
                type="password"
                value={newToken}
                onChange={(event) => setNewToken(event.currentTarget.value)}
                autoComplete="new-password"
                disabled={changingToken}
                placeholder={gt`At least 6 characters`}
              />
            </div>
            {tokenError ? <p className="text-sm text-destructive">{tokenError}</p> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={changingToken}
                onClick={() => setShowTokenForm(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={changingToken || !currentToken || newToken.length < 6}
              >
                {changingToken ? gt`Updating…` : gt`Save new token`}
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
          disabled={signingOut || changingToken}
          onClick={() => {
            setShowTokenForm((prev) => !prev);
            setTokenError(null);
            setTokenMessage(null);
          }}
        >
          <KeyRoundIcon />
          {showTokenForm ? gt`Hide token form` : gt`Change token`}
        </Button>
        <Button
          type="button"
          variant="destructive-outline"
          disabled={signingOut || changingToken}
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
