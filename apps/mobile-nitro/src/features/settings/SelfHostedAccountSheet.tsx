import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  managedRelaySessionAtom,
  normalizeSelfHostedRelayInput,
  readManagedRelaySnapshotState,
} from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useState } from "react";
import { createStackNavigator, NavigationContainer } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { IS_SELF_HOSTED_AUTH } from "../../cloud/config.ts";
import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { PresentedGroup } from "../../navigation/createSheetStackNavigator.tsx";
import {
  changeSelfHostedAccountPassword,
  cloudAccountAtom,
  deregisterRelayEnvironment,
  managedRelayQueries,
  relayEnvironmentDiscovery,
  selfHostedRelayUrlAtom,
  signInSelfHostedAccount,
  signOutOfConnect,
} from "../../state/cloud.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, dismissKeyboard, showAlert } from "../../ui/uikit.ts";
import { requestConnectOnboarding } from "./connectOnboarding.ts";
import { FieldRow, Note } from "./controls.tsx";
import { accountSheetOpenAtom } from "./T3ConnectProfilePage.tsx";

type AccountModalRoutes = { SelfHostedAccount: undefined };
const Stack = createStackNavigator<AccountModalRoutes>();

const EMPTY_ENVS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayClientEnvironmentRecord>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:self-hosted:environments:none"));

function closeAccountSheet(): void {
  dismissKeyboard();
  appAtomRegistry.set(accountSheetOpenAtom, false);
}

function SelfHostedAccountContent() {
  const theme = useTheme();
  const m = useMessages();
  const account = useAtomValue(cloudAccountAtom);
  const activeRelayUrl = useAtomValue(selfHostedRelayUrlAtom);
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const envsResult = useAtomValue(
    accountId === null ? EMPTY_ENVS_ATOM : managedRelayQueries.environmentsAtom(accountId),
  );
  const envsState = readManagedRelaySnapshotState(envsResult);

  const [serverUrl, setServerUrl] = useState(activeRelayUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  const [showChangePassword, setShowChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const [passwordFieldsKey, setPasswordFieldsKey] = useState(0);

  const [signingOut, setSigningOut] = useState(false);
  const [deregisteringId, setDeregisteringId] = useState<EnvironmentId | null>(null);

  const handleSignIn = async () => {
    if (signingIn) return;
    const normalizedServerUrl = normalizeSelfHostedRelayInput(serverUrl);
    if (!normalizedServerUrl) {
      setSignInError(
        mNow(msg("Enter a valid server address, e.g. http://47.100.0.130 or 192.168.1.10:8787.")),
      );
      return;
    }
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setSignInError(mNow(msg("Enter both username and password.")));
      return;
    }
    dismissKeyboard();
    setSigningIn(true);
    setSignInError(null);
    try {
      const user = await signInSelfHostedAccount({
        relayUrl: normalizedServerUrl,
        username: trimmedUser,
        password,
      });
      managedRelayQueries.refreshEnvironments(appAtomRegistry, user.id);
      void requestConnectOnboarding(user.id).catch(() => undefined);
      setPassword("");
      closeAccountSheet();
    } catch (err) {
      setSignInError(err instanceof Error ? err.message : mNow(msg("Sign in failed.")));
    } finally {
      setSigningIn(false);
    }
  };

  const handleChangePassword = async () => {
    if (passwordBusy) return;
    setPasswordError(null);
    setPasswordSuccess(null);
    if (!currentPassword || !newPassword) {
      setPasswordError(mNow(msg("Enter your current password and a new password.")));
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError(mNow(msg("New password must be at least 6 characters.")));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(mNow(msg("New passwords do not match.")));
      return;
    }
    dismissKeyboard();
    setPasswordBusy(true);
    try {
      await changeSelfHostedAccountPassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordFieldsKey((k) => k + 1);
      setPasswordSuccess(mNow(msg("Password updated.")));
      setShowChangePassword(false);
    } catch (err) {
      setPasswordError(
        err instanceof Error ? err.message : mNow(msg("Failed to update password.")),
      );
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    const ok = await confirmAlert({
      title: mNow(msg("Sign out")),
      message: mNow(
        msg("Signing out removes relay connections from this device. Local connections stay."),
      ),
      confirmTitle: mNow(msg("Sign out")),
      destructive: true,
    });
    if (!ok) return;
    setSigningOut(true);
    try {
      await signOutOfConnect();
      closeAccountSheet();
    } catch (err) {
      await showAlert(mNow(msg("Sign out")), err instanceof Error ? err.message : String(err), [
        { title: mNow(msg("OK")), style: "cancel" },
      ]);
    } finally {
      setSigningOut(false);
    }
  };

  const handleDeregister = async (env: RelayClientEnvironmentRecord) => {
    if (accountId === null || deregisteringId !== null) return;
    const confirmed = await confirmAlert({
      title: mNow(msg("Deregister server?")),
      message: mNow(
        msg`“${{ environment: env.label }}” will be removed from this account. ${{ product: "T3 Connect" }} access will be revoked, any managed tunnel will be removed, and a host space will become available. Local connections on your devices are not changed.`,
      ),
      confirmTitle: mNow(msg("Deregister")),
      destructive: true,
    });
    if (!confirmed) return;
    setDeregisteringId(env.environmentId);
    const result = await runAtomCommand(appAtomRegistry, deregisterRelayEnvironment, {
      accountId,
      environmentId: env.environmentId,
    });
    setDeregisteringId(null);
    if (result._tag === "Success") {
      managedRelayQueries.refreshEnvironments(appAtomRegistry, accountId);
      void runAtomCommand(
        appAtomRegistry,
        relayEnvironmentDiscovery.refreshAfterMutation,
        undefined,
      );
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    await showAlert(
      mNow(msg("Could not deregister server")),
      cause instanceof Error
        ? (errorDisplayMessage(cause) ?? cause.message)
        : mNow(msg("Could not deregister the server.")),
      [{ title: mNow(msg("OK")), style: "cancel" }],
    );
  };

  const environments = envsState.data ?? [];

  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        title={{ text: m(msg("T3 Account")) }}
        actions={{
          items: [{ id: "close", title: m(msg("Done")), systemImage: "xmark" }],
          onSelect: () => closeAccountSheet(),
        }}
      />
      <ScrollPage
        gap={24}
        paddingTop={12}
        paddingBottom={36}
        paddingHorizontal={16}
        background={theme.screen}
        refreshControl={
          accountId !== null
            ? {
                refreshing: envsState.isPending && envsState.data !== null,
                onRefresh: () => {
                  managedRelayQueries.refreshEnvironments(appAtomRegistry, accountId);
                  void runAtomCommand(
                    appAtomRegistry,
                    relayEnvironmentDiscovery.refreshAfterMutation,
                    undefined,
                  );
                },
              }
            : undefined
        }
      >
        {account === null ? (
          <>
            <GroupedSection title={m(msg("Relay Server"))}>
              <FieldRow
                label={m(msg("Server Address"))}
                placeholder="http://47.100.0.130:8787"
                defaultValue={serverUrl}
                verbatim
                disabled={signingIn}
                onChange={(value) => {
                  setServerUrl(value);
                  setSignInError(null);
                }}
              />
            </GroupedSection>
            <GroupedSection title={m(msg("Sign in"))}>
              <FieldRow
                label={m(msg("Username"))}
                placeholder={m(msg("Username"))}
                defaultValue={username}
                verbatim
                disabled={signingIn}
                onChange={(value) => {
                  setUsername(value);
                  setSignInError(null);
                }}
              />
              <FieldRow
                label={m(msg("Password"))}
                placeholder={m(msg("Password"))}
                defaultValue={password}
                secret
                disabled={signingIn}
                onChange={(value) => {
                  setPassword(value);
                  setSignInError(null);
                }}
              />
            </GroupedSection>
            {signInError !== null ? <Note tone="danger">{signInError}</Note> : null}
            <Button
              label={signingIn ? m(msg("Signing in…")) : m(msg("Sign in"))}
              tone="primary"
              fullWidth
              disabled={
                signingIn ||
                serverUrl.trim().length === 0 ||
                username.trim().length === 0 ||
                password.length === 0
              }
              onPress={() => void handleSignIn()}
            />
          </>
        ) : (
          <>
            <GroupedSection title={m(msg("Relay Server"))}>
              <GroupedRow
                icon="server.rack"
                title={m(msg("Relay Server"))}
                subtitle={activeRelayUrl}
              />
            </GroupedSection>
            <GroupedSection title={m(msg("T3 Account"))}>
              <GroupedRow
                icon="person.crop.circle"
                title={
                  account.displayName || account.email || account.username || m(msg("Signed in"))
                }
                subtitle={account.username ? `@${account.username}` : account.userId}
              />
              <GroupedRow
                icon="key"
                title={m(msg("Change Password"))}
                chevron
                onPress={() => {
                  setShowChangePassword((open) => !open);
                  setPasswordError(null);
                  setPasswordSuccess(null);
                }}
              />
            </GroupedSection>

            {passwordSuccess !== null ? (
              <Text fontSize={14} color={theme.primaryText} layout={{ paddingLeft: 4 }}>
                {passwordSuccess}
              </Text>
            ) : null}

            {showChangePassword ? (
              <View key={`pwd-${passwordFieldsKey}`} layout={{ gap: 12 }}>
                <GroupedSection title={m(msg("Change Password"))}>
                  <FieldRow
                    label={m(msg("Current Password"))}
                    placeholder={m(msg("Current Password"))}
                    defaultValue={currentPassword}
                    secret
                    disabled={passwordBusy}
                    onChange={(v) => {
                      setCurrentPassword(v);
                      setPasswordError(null);
                    }}
                  />
                  <FieldRow
                    label={m(msg("New Password"))}
                    placeholder={m(msg("At least 6 characters"))}
                    defaultValue={newPassword}
                    secret
                    disabled={passwordBusy}
                    onChange={(v) => {
                      setNewPassword(v);
                      setPasswordError(null);
                    }}
                  />
                  <FieldRow
                    label={m(msg("Confirm New Password"))}
                    placeholder={m(msg("Confirm New Password"))}
                    defaultValue={confirmPassword}
                    secret
                    disabled={passwordBusy}
                    onChange={(v) => {
                      setConfirmPassword(v);
                      setPasswordError(null);
                    }}
                  />
                </GroupedSection>
                {passwordError !== null ? <Note tone="danger">{passwordError}</Note> : null}
                <Button
                  label={passwordBusy ? m(msg("Saving…")) : m(msg("Save Password"))}
                  tone="primary"
                  fullWidth
                  disabled={passwordBusy}
                  onPress={() => void handleChangePassword()}
                />
              </View>
            ) : null}

            <GroupedSection title={m(msg("Registered servers"))}>
              {envsState.error !== null ? (
                <GroupedRow
                  icon="exclamationmark.triangle"
                  title={m(msg`Could not load ${{ product: "T3 Connect" }} environments`)}
                  subtitle={envsState.error}
                  onPress={() => {
                    if (accountId !== null) {
                      managedRelayQueries.refreshEnvironments(appAtomRegistry, accountId);
                    }
                  }}
                />
              ) : environments.length === 0 ? (
                <GroupedRow
                  icon="desktopcomputer"
                  title={
                    envsState.isPending
                      ? m(msg("Loading environments"))
                      : m(msg("No servers registered"))
                  }
                  subtitle={
                    envsState.isPending
                      ? undefined
                      : m(
                          msg`Link a server from its local Settings to reach it through ${{ product: "T3 Connect" }}.`,
                        )
                  }
                />
              ) : (
                environments.map((env) => (
                  <GroupedRow
                    key={env.environmentId}
                    icon="desktopcomputer"
                    title={env.label}
                    subtitle={env.endpoint.httpBaseUrl}
                    detail={
                      deregisteringId === env.environmentId
                        ? m(msg("Deregistering…"))
                        : m(msg("Deregister"))
                    }
                    onPress={() => void handleDeregister(env)}
                  />
                ))
              )}
            </GroupedSection>

            <Button
              label={signingOut ? m(msg("Signing out…")) : m(msg("Sign out"))}
              tone="danger"
              fullWidth
              disabled={signingOut}
              onPress={() => void handleSignOut()}
            />
          </>
        )}
      </ScrollPage>
    </View>
  );
}

export function SelfHostedAccountCoordinator() {
  const open = useAtomValue(accountSheetOpenAtom);
  if (!IS_SELF_HOSTED_AUTH || !open) return null;
  return (
    <PresentedGroup presentation="fullScreenModal" detents={[]} onDismiss={closeAccountSheet}>
      <NavigationContainer>
        <Stack.Navigator initialRouteName="SelfHostedAccount">
          <Stack.Screen
            name="SelfHostedAccount"
            component={SelfHostedAccountContent}
            options={{ headerShown: false }}
          />
        </Stack.Navigator>
      </NavigationContainer>
    </PresentedGroup>
  );
}
