import { normalizeSelfHostedRelayInput } from "@t3tools/client-runtime/relay";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { authClientMetadata } from "../../lib/authClientMetadata";
import { appAtomRegistry } from "../../state/atom-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { requestConnectOnboarding } from "./connectOnboarding";
import { refreshManagedRelayEnvironments } from "./managedRelayState";
import { resolveCloudPublicConfig } from "./publicConfig";
import { selfHostedAuthController, useSelfHostedAuthSnapshot } from "./selfHostedAuth";
import { T3ConnectProfilePage } from "./T3ConnectProfilePage";

export function SelfHostedAccountView(props: { readonly onClose: () => void }) {
  const gt = useGT();
  const snapshot = useSelfHostedAuthSnapshot();
  const defaultRelayUrl = snapshot.relayUrl ?? resolveCloudPublicConfig().relay.url ?? "";
  const [serverUrl, setServerUrl] = useState(defaultRelayUrl);
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTokenForm, setShowTokenForm] = useState(false);
  const [currentToken, setCurrentToken] = useState("");
  const [newToken, setNewToken] = useState("");
  const [tokenMessage, setTokenMessage] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [changingToken, setChangingToken] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes relay hosts once when opening the signed-in account view
  useEffect(() => {
    if (!snapshot.isSignedIn) return;
    refreshManagedRelayEnvironments();
    void runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refresh, undefined);
  }, [snapshot.isSignedIn]);

  const handleSignIn = () => {
    if (submitting) return;
    const normalizedServerUrl = normalizeSelfHostedRelayInput(serverUrl);
    if (!normalizedServerUrl) {
      setError(gt`Enter a valid server address, e.g. http://47.100.0.130 or 192.168.1.10:8787.`);
      return;
    }
    if (!token) {
      setError(gt`Enter your access token.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    void selfHostedAuthController
      .signIn({
        relayUrl: normalizedServerUrl,
        token,
        deviceLabel: authClientMetadata().label ?? (Platform.OS === "android" ? "Android" : "iOS"),
      })
      .then((session) => {
        refreshManagedRelayEnvironments();
        void runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refresh, undefined);
        requestConnectOnboarding(session.user.id);
        setToken("");
        props.onClose();
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : gt`Sign in failed.`);
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  const handleSignOut = () => {
    setSubmitting(true);
    void selfHostedAuthController
      .signOut()
      .then(() => {
        props.onClose();
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  const handleChangeToken = () => {
    if (changingToken || !currentToken || !newToken) return;
    setChangingToken(true);
    setTokenError(null);
    setTokenMessage(null);
    void selfHostedAuthController
      .changeToken({ currentToken, newToken })
      .then(() => {
        setCurrentToken("");
        setNewToken("");
        setTokenMessage(gt`Token updated.`);
        setShowTokenForm(false);
      })
      .catch((cause: unknown) => {
        setTokenError(cause instanceof Error ? cause.message : gt`Failed to update token.`);
      })
      .finally(() => {
        setChangingToken(false);
      });
  };

  if (snapshot.isSignedIn) {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <AppBar title={gt`Self-hosted Relay`} onClose={props.onClose} />
        <View className="border-b border-border px-6 py-4">
          <Text className="text-base font-t3-bold text-foreground">{gt`Self-hosted Relay`}</Text>
          <Text className="mt-0.5 text-sm text-foreground-muted">
            {snapshot.session?.relayUrl ?? defaultRelayUrl}
          </Text>
          <View className="mt-4 flex-row gap-3">
            <View className="flex-1">
              <Button
                label={showTokenForm ? gt`Cancel` : gt`Change token`}
                tone="secondary"
                disabled={submitting || changingToken}
                onPress={() => {
                  setShowTokenForm((prev) => !prev);
                  setTokenError(null);
                  setTokenMessage(null);
                }}
              />
            </View>
            <View className="flex-1">
              <Button
                label={gt`Sign out`}
                tone="danger"
                loading={submitting}
                disabled={submitting || changingToken}
                onPress={() => void handleSignOut()}
              />
            </View>
          </View>

          {tokenMessage ? (
            <Text className="mt-3 text-sm text-foreground-muted">{tokenMessage}</Text>
          ) : null}

          {showTokenForm ? (
            <View className="mt-4 gap-3">
              <AppTextInput
                autoCapitalize="none"
                autoCorrect={false}
                editable={!changingToken}
                secureTextEntry
                placeholder={gt`Current token`}
                value={currentToken}
                onChangeText={setCurrentToken}
              />
              <AppTextInput
                autoCapitalize="none"
                autoCorrect={false}
                editable={!changingToken}
                secureTextEntry
                placeholder={gt`New token (at least 6 characters)`}
                value={newToken}
                onChangeText={setNewToken}
                onSubmitEditing={() => void handleChangeToken()}
              />
              {tokenError ? <Text className="text-sm text-danger">{tokenError}</Text> : null}
              <Button
                label={changingToken ? gt`Updating…` : gt`Save new token`}
                tone="primary"
                loading={changingToken}
                disabled={changingToken || !currentToken || newToken.length < 6}
                onPress={() => void handleChangeToken()}
              />
            </View>
          ) : null}
        </View>
        <T3ConnectProfilePage />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      className="flex-1 bg-sheet"
    >
      <AppBar title={gt`Sign in`} onClose={props.onClose} />
      <ScrollView contentContainerClassName="gap-4 px-6 py-6" keyboardShouldPersistTaps="handled">
        <View className="gap-1">
          <Text className="text-lg font-t3-bold text-foreground">{gt`Self-hosted Relay`}</Text>
        </View>

        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">{gt`Server Address`}</Text>
          <AppTextInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!submitting}
            keyboardType="url"
            placeholder="http://47.100.0.130:8787"
            value={serverUrl}
            onChangeText={(value) => {
              setServerUrl(value);
              setError(null);
            }}
          />
        </View>

        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">{gt`Access Token`}</Text>
          <AppTextInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!submitting}
            secureTextEntry
            placeholder={gt`Access Token`}
            value={token}
            onChangeText={(value) => {
              setToken(value);
              setError(null);
            }}
            onSubmitEditing={() => void handleSignIn()}
          />
        </View>

        {error ? <Text className="text-sm text-danger">{error}</Text> : null}

        <View className="pt-2">
          <Button
            label={submitting ? gt`Signing in…` : gt`Sign in`}
            tone="primary"
            loading={submitting}
            disabled={submitting || !serverUrl.trim() || !token}
            onPress={() => void handleSignIn()}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
