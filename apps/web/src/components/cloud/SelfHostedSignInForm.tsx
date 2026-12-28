import { normalizeSelfHostedRelayInput } from "@t3tools/client-runtime/relay";
import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import { T, useGT } from "gt-react";
import { type FormEvent, useId, useState } from "react";

import { cloudLinkStateAtom } from "../../cloud/cloudLinkState";
import {
  linkEnvironment as linkEnvironmentAtom,
  readLinkState as readLinkStateAtom,
  unlinkEnvironment as unlinkEnvironmentAtom,
  updateEnvironmentPreferences as updateEnvironmentPreferencesAtom,
} from "../../cloud/linkEnvironmentAtoms";
import { refreshManagedRelayAccountState } from "../../cloud/managedRelayState";
import { resolveCloudPublicConfig } from "../../cloud/publicConfig";
import { selfHostedAuthController, useSelfHostedAuthSnapshot } from "../../cloud/selfHostedAuth";
import { currentClientMetadata } from "../../connection/platform";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useEnvironmentCanConfigureRelay, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export function useSelfHostedSignInForm({
  onSubmittingChange,
  onSuccess,
}: {
  readonly onSubmittingChange?: (submitting: boolean) => void;
  readonly onSuccess?: () => void;
} = {}) {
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
    onSubmittingChange?.(true);
    setError(null);
    try {
      const deviceLabel = currentClientMetadata().label;
      const session = await selfHostedAuthController.signIn({
        relayUrl: normalizedServerUrl,
        token,
        ...(deviceLabel ? { deviceLabel } : {}),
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
      setSubmitting(false);
      onSubmittingChange?.(false);
      onSuccess?.();
    } catch (cause) {
      setSubmitting(false);
      onSubmittingChange?.(false);
      setError(cause instanceof Error ? cause.message : gt`Sign in failed.`);
    }
  };

  return {
    initialRelayUrl,
    serverUrl,
    setServerUrl: (next: string) => {
      setServerUrl(next);
      setError(null);
    },
    token,
    setToken: (next: string) => {
      setToken(next);
      setError(null);
    },
    canRegisterThisDevice,
    registerThisDevice,
    setRegisterThisDevice,
    submitting,
    canSubmit: !submitting && Boolean(serverUrl.trim()) && Boolean(token),
    error,
    handleSubmit,
  };
}

export function SelfHostedSignInFields({
  form,
  autoFocusToken = true,
}: {
  readonly form: ReturnType<typeof useSelfHostedSignInForm>;
  readonly autoFocusToken?: boolean;
}) {
  const serverUrlId = useId();
  const tokenId = useId();

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={serverUrlId}>
          <T>Server address (IP:port)</T>
        </Label>
        <Input
          id={serverUrlId}
          type="text"
          inputMode="url"
          value={form.serverUrl}
          onChange={(event) => form.setServerUrl(event.currentTarget.value)}
          autoComplete="url"
          spellCheck={false}
          disabled={form.submitting}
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
          value={form.token}
          onChange={(event) => form.setToken(event.currentTarget.value)}
          autoComplete="current-password"
          autoFocus={autoFocusToken && Boolean(form.initialRelayUrl)}
          disabled={form.submitting}
          placeholder="••••••••"
        />
      </div>
      {form.canRegisterThisDevice ? (
        <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-muted-foreground">
          <Checkbox
            checked={form.registerThisDevice}
            disabled={form.submitting}
            onCheckedChange={(checked) => form.setRegisterThisDevice(checked === true)}
          />
          <T>Register this device for remote access</T>
        </label>
      ) : null}
      {form.error ? <p className="text-sm text-destructive">{form.error}</p> : null}
    </div>
  );
}
