import { normalizeSelfHostedRelayInput } from "@t3tools/client-runtime/relay";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { requestConnectOnboarding } from "./connectOnboarding";
import { resolveCloudPublicConfig } from "./publicConfig";
import { selfHostedAuthController, useSelfHostedAuthSnapshot } from "./selfHostedAuth";
import { T3ConnectProfilePage } from "./T3ConnectProfilePage";

export function SelfHostedAccountView(props: { readonly onClose: () => void }) {
  const gt = useGT();
  const snapshot = useSelfHostedAuthSnapshot();
  const defaultRelayUrl = snapshot.relayUrl ?? resolveCloudPublicConfig().relay.url ?? "";
  const [serverUrl, setServerUrl] = useState(defaultRelayUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);

  const handleSignIn = () => {
    if (submitting) return;
    const normalizedServerUrl = normalizeSelfHostedRelayInput(serverUrl);
    if (!normalizedServerUrl) {
      setError(gt`Enter a valid server address, e.g. http://47.100.0.130 or 192.168.1.10:8787.`);
      return;
    }
    if (!username.trim() || !password) return;
    setSubmitting(true);
    setError(null);
    void selfHostedAuthController
      .signIn({
        relayUrl: normalizedServerUrl,
        username: username.trim(),
        password,
        deviceLabel: Platform.OS === "android" ? "Android" : "iOS",
      })
      .then((session) => {
        requestConnectOnboarding(session.user.id);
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

  const handleChangePassword = () => {
    if (changingPassword || !currentPassword || !newPassword) return;
    setChangingPassword(true);
    setPasswordError(null);
    setPasswordMessage(null);
    void selfHostedAuthController
      .changePassword({ currentPassword, newPassword })
      .then(() => {
        setCurrentPassword("");
        setNewPassword("");
        setPasswordMessage(gt`Password updated.`);
        setShowPasswordForm(false);
      })
      .catch((cause: unknown) => {
        setPasswordError(cause instanceof Error ? cause.message : gt`Failed to update password.`);
      })
      .finally(() => {
        setChangingPassword(false);
      });
  };

  if (snapshot.isSignedIn && snapshot.user) {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <AppBar
          title={snapshot.user.displayName || snapshot.user.username}
          onClose={props.onClose}
        />
        <View className="border-b border-border px-6 py-4">
          <Text className="text-base font-t3-bold text-foreground">
            {snapshot.user.displayName || snapshot.user.username}
          </Text>
          <Text className="mt-0.5 text-sm text-foreground-muted">
            {snapshot.user.username} · {snapshot.session?.relayUrl ?? defaultRelayUrl}
          </Text>
          <View className="mt-4 flex-row gap-3">
            <View className="flex-1">
              <Button
                label={showPasswordForm ? gt`Cancel` : gt`Change password`}
                tone="secondary"
                disabled={submitting || changingPassword}
                onPress={() => {
                  setShowPasswordForm((prev) => !prev);
                  setPasswordError(null);
                  setPasswordMessage(null);
                }}
              />
            </View>
            <View className="flex-1">
              <Button
                label={gt`Sign out`}
                tone="danger"
                loading={submitting}
                disabled={submitting || changingPassword}
                onPress={() => void handleSignOut()}
              />
            </View>
          </View>

          {passwordMessage ? (
            <Text className="mt-3 text-sm text-foreground-muted">{passwordMessage}</Text>
          ) : null}

          {showPasswordForm ? (
            <View className="mt-4 gap-3">
              <AppTextInput
                autoCapitalize="none"
                autoCorrect={false}
                editable={!changingPassword}
                secureTextEntry
                placeholder={gt`Current password`}
                value={currentPassword}
                onChangeText={setCurrentPassword}
              />
              <AppTextInput
                autoCapitalize="none"
                autoCorrect={false}
                editable={!changingPassword}
                secureTextEntry
                placeholder={gt`New password (at least 6 characters)`}
                value={newPassword}
                onChangeText={setNewPassword}
                onSubmitEditing={() => void handleChangePassword()}
              />
              {passwordError ? <Text className="text-sm text-danger">{passwordError}</Text> : null}
              <Button
                label={changingPassword ? gt`Updating…` : gt`Save new password`}
                tone="primary"
                loading={changingPassword}
                disabled={changingPassword || !currentPassword || newPassword.length < 6}
                onPress={() => void handleChangePassword()}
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
          <Text className="text-xs font-t3-medium text-foreground-muted">{gt`Username`}</Text>
          <AppTextInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!submitting}
            placeholder={gt`Username`}
            value={username}
            onChangeText={setUsername}
          />
        </View>

        <View className="gap-1.5">
          <Text className="text-xs font-t3-medium text-foreground-muted">{gt`Password`}</Text>
          <AppTextInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!submitting}
            secureTextEntry
            placeholder={gt`Password`}
            value={password}
            onChangeText={setPassword}
            onSubmitEditing={() => void handleSignIn()}
          />
        </View>

        {error ? <Text className="text-sm text-danger">{error}</Text> : null}

        <View className="pt-2">
          <Button
            label={submitting ? gt`Signing in…` : gt`Sign in`}
            tone="primary"
            loading={submitting}
            disabled={submitting || !serverUrl.trim() || !username.trim() || !password}
            onPress={() => void handleSignIn()}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
