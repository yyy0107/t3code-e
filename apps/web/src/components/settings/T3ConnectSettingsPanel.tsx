import { formatSelfHostedRelayHost } from "@t3tools/client-runtime/relay";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, LogOutIcon } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";

import { refreshManagedRelayAccountState } from "../../cloud/managedRelayState";
import {
  hasCloudPublicConfig,
  hasSelfHostedCloudConfig,
  resolveCloudPublicConfig,
} from "../../cloud/publicConfig";
import { selfHostedAuthController, useSelfHostedAuthSnapshot } from "../../cloud/selfHostedAuth";
import { useCloudAuth } from "../../cloud/useCloudAuth";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { MobileClientsUserProfilePage } from "../clerk/MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "../clerk/T3ConnectUserProfilePage";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { SelfHostedBoundDevicesSummary } from "../cloud/SelfHostedBoundDevicesSummary";
import { SelfHostedSignInFields, useSelfHostedSignInForm } from "../cloud/SelfHostedSignInForm";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SettingsGroup } from "./SettingsGroup";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";

export function T3ConnectSettingsPanel() {
  if (!hasCloudPublicConfig()) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="t3-connect-unavailable" title="T3 Connect">
          <SettingsRow
            title="T3 Connect"
            description={<T>T3 Connect is not configured for this app.</T>}
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }

  return hasSelfHostedCloudConfig() ? (
    <SelfHostedT3ConnectSettingsPanel />
  ) : (
    <ManagedT3ConnectSettingsPanel />
  );
}

function SelfHostedT3ConnectSettingsPanel() {
  const snapshot = useSelfHostedAuthSnapshot();

  return (
    <SettingsPageContainer>
      {!snapshot.isLoaded ? (
        <SettingsLoadingNotice />
      ) : snapshot.isSignedIn ? (
        <SelfHostedSignedInView />
      ) : (
        <SelfHostedSignedOutView />
      )}
    </SettingsPageContainer>
  );
}

function SelfHostedSignedOutView() {
  const gt = useGT();
  const form = useSelfHostedSignInForm();

  return (
    <SettingsSection
      id="self-hosted-t3-connect-sign-in"
      title={gt`Sign in to T3 Connect`}
      description={gt`Enter your self-hosted server address and access token.`}
    >
      <form
        className="max-w-md space-y-4 p-4 sm:p-5"
        onSubmit={(event) => void form.handleSubmit(event)}
      >
        <SelfHostedSignInFields form={form} autoFocusToken={false} />
        <div className="flex justify-end">
          <Button type="submit" disabled={!form.canSubmit}>
            {form.submitting ? gt`Signing in…` : gt`Sign in`}
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}

function SelfHostedSignedInView() {
  const gt = useGT();
  const snapshot = useSelfHostedAuthSnapshot();
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const relayUrl =
    snapshot.session?.relayUrl ?? snapshot.relayUrl ?? resolveCloudPublicConfig().relayUrl;
  const hostLabel = relayUrl ? formatSelfHostedRelayHost(relayUrl) : gt`T3 Connect`;
  const currentTokenId = useId();
  const newTokenId = useId();
  const [signingOut, setSigningOut] = useState(false);
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [currentToken, setCurrentToken] = useState("");
  const [newToken, setNewToken] = useState("");
  const [changingToken, setChangingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenMessage, setTokenMessage] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes relay hosts and devices once when opening the T3 Connect settings page
  useEffect(() => {
    refreshManagedRelayAccountState(snapshot.user?.id);
    void refreshRelayEnvironments();
  }, [refreshRelayEnvironments, snapshot.user?.id]);

  const handleSignOut = async () => {
    setSigningOut(true);
    await selfHostedAuthController.signOut().finally(() => {
      setSigningOut(false);
    });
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
    }
    setChangingToken(false);
  };

  return (
    <>
      <SettingsSection id="self-hosted-t3-connect-account" title={gt`T3 Connect`} hideTitle>
        <SettingsRow
          title={<span dir="ltr">{hostLabel}</span>}
          description={relayUrl ? <span dir="ltr">{relayUrl}</span> : undefined}
          status={tokenMessage ? <span>{tokenMessage}</span> : undefined}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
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
                size="sm"
                variant="destructive-outline"
                disabled={signingOut || changingToken}
                onClick={() => void handleSignOut()}
              >
                <LogOutIcon />
                {signingOut ? gt`Signing out…` : gt`Sign out`}
              </Button>
            </div>
          }
        >
          {showTokenForm ? (
            <form
              className="mt-3 mb-2 max-w-md space-y-3 rounded-lg border border-border p-4"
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
          <div className="pt-3">
            <SelfHostedBoundDevicesSummary showManageAction={false} showDeviceTags={false} />
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsGroup variant="grouped" divided={false} className="p-4 sm:p-5">
        <T3ConnectUserProfilePage />
      </SettingsGroup>

      <SettingsGroup variant="grouped" divided={false} className="p-4 sm:p-5">
        <MobileClientsUserProfilePage />
      </SettingsGroup>
    </>
  );
}

function ManagedT3ConnectSettingsPanel() {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useCloudAuth();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  return (
    <SettingsPageContainer>
      {isSignedIn ? (
        <>
          <SettingsGroup variant="grouped" divided={false} className="p-4 sm:p-5">
            <T3ConnectUserProfilePage />
          </SettingsGroup>
          <SettingsGroup variant="grouped" divided={false} className="p-4 sm:p-5">
            <MobileClientsUserProfilePage />
          </SettingsGroup>
        </>
      ) : (
        <SettingsSection id="t3-connect-sign-in" title="T3 Connect">
          <SettingsRow
            title={gt`Sign in to T3 Connect`}
            description={gt`Make this environment available to your other devices through T3 Connect.`}
            control={
              <Button size="sm" variant="outline" disabled={!isLoaded} onClick={openAuthPrompt}>
                <T>Sign in</T>
              </Button>
            }
          />
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}
