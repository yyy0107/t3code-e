import { AuthRelayReadScope, AuthRelayWriteScope } from "@t3tools/contracts/auth";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { RefreshCwIcon, ServerIcon, SmartphoneIcon } from "lucide-react";
import { useState } from "react";

import { useManagedRelayDevices, useManagedRelayEnvironments } from "../../cloud/managedRelayState";
import { hasSelfHostedCloudConfig, resolveCloudPublicConfig } from "../../cloud/publicConfig";
import { useSelfHostedAuthSnapshot } from "../../cloud/selfHostedAuth";
import { useCloudLinkController } from "../../cloud/useCloudLinkController";
import { usePrimaryEnvironmentId, useRelayEnvironmentDiscovery } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useEnvironmentCanConfigureRelay, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";

export function useSelfHostedBoundCounts() {
  const environments = useManagedRelayEnvironments();
  const devices = useManagedRelayDevices();
  const discovery = useRelayEnvironmentDiscovery();
  const refreshRelayDiscovery = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const hostList = environments.data ?? [];
  const mobileList = devices.data ?? [];
  const hostCount = environments.data?.length ?? null;
  const mobileCount = devices.data?.length ?? null;
  const totalCount = hostCount !== null && mobileCount !== null ? hostCount + mobileCount : null;
  const isInitialLoad =
    (environments.accountId === null && devices.accountId === null) ||
    (environments.data === null && !environments.error) ||
    (devices.data === null && !devices.error);
  const isPending = environments.isPending || devices.isPending || discovery.refreshing;
  const error = environments.error ?? devices.error;

  const refresh = () => {
    environments.refresh();
    devices.refresh();
    void refreshRelayDiscovery();
  };

  return {
    environments,
    devices,
    hostList,
    mobileList,
    hostCount,
    mobileCount,
    totalCount,
    isInitialLoad,
    isPending,
    error,
    refresh,
  };
}

function isLoopbackEndpointUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return (
      hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function SelfHostedBoundDevicesSummary({
  showManageAction = true,
  showDeviceTags = true,
}: {
  readonly showManageAction?: boolean;
  readonly showDeviceTags?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const snapshot = useSelfHostedAuthSnapshot();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canReadRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope);
  const canConfigureRelay = useEnvironmentCanConfigureRelay(primaryEnvironmentId);
  const cloudLink = useCloudLinkController(primaryEnvironmentId);
  const [registering, setRegistering] = useState(false);
  const {
    hostList,
    mobileList,
    hostCount,
    mobileCount,
    totalCount,
    isInitialLoad,
    isPending,
    error,
    refresh,
  } = useSelfHostedBoundCounts();

  const canRegisterThisDevice =
    snapshot.isSignedIn &&
    primaryEnvironmentId !== null &&
    canReadRelay &&
    canWriteRelay &&
    canConfigureRelay;
  const thisDevicePoolEntry =
    primaryEnvironmentId !== null
      ? hostList.find((host) => host.environmentId === primaryEnvironmentId)
      : undefined;
  const isThisDeviceInPool = thisDevicePoolEntry !== undefined;
  const hasUnreachableLoopbackLink =
    thisDevicePoolEntry?.endpoint.providerKind === "manual" &&
    isLoopbackEndpointUrl(thisDevicePoolEntry.endpoint.httpBaseUrl);
  const needsThisDeviceRegistration =
    canRegisterThisDevice &&
    !isInitialLoad &&
    (!isThisDeviceInPool ||
      hasUnreachableLoopbackLink ||
      (thisDevicePoolEntry.endpoint.providerKind === "t3_relay" && !cloudLink.managedTunnelActive));

  const handleRegisterThisDevice = async () => {
    if (registering || primaryEnvironmentId === null) return;
    setRegistering(true);
    await (async () => {
      const currentLink = cloudLink.linkState.data;
      if (
        currentLink?.linked &&
        snapshot.user &&
        currentLink.cloudUserId &&
        currentLink.cloudUserId !== snapshot.user.id
      ) {
        await cloudLink.reconcileCloudState({ managedTunnel: false, publish: false });
      }
      const ok = await cloudLink.reconcileCloudState({ managedTunnel: true, publish: true });
      if (ok) {
        refresh();
        toastManager.add({
          type: "success",
          title: gt`T3 Connect linked`,
          description: gt`This environment is available to your other devices through T3 Connect.`,
        });
      }
    })().finally(() => {
      setRegistering(false);
    });
  };

  return (
    <div className="flex flex-col gap-2 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-foreground tabular-nums">
          {isInitialLoad ? (
            <span className="text-muted-foreground">
              <T>Loading bound devices…</T>
            </span>
          ) : error && totalCount === null ? (
            <span className="text-destructive-foreground">
              <T>Could not load bound devices</T>
            </span>
          ) : (
            <>
              <span className="font-medium">{gt`${{ total: totalCount ?? 0 }} bound devices`}</span>
              <span className="text-muted-foreground">
                ({gt`${{ hosts: hostCount ?? 0 }} hosts`} ·{" "}
                {gt`${{ mobile: mobileCount ?? 0 }} mobile`})
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-3">
          <InlineButton disabled={isPending} onClick={refresh}>
            {isPending ? gt`Refreshing…` : gt`Refresh`}
          </InlineButton>
          {showManageAction ? (
            <InlineButton
              onClick={() =>
                void navigate({
                  to: "/settings/t3-connect",
                  hash: "",
                  replace: true,
                  hashScrollIntoView: false,
                })
              }
            >
              <T>Manage devices</T>
            </InlineButton>
          ) : null}
        </div>
      </div>

      {needsThisDeviceRegistration ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            <T>This device is not registered on this server yet.</T>
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={registering || cloudLink.linkState.isPending}
            onClick={() => void handleRegisterThisDevice()}
          >
            {registering ? gt`Enabling…` : gt`Register this device`}
          </Button>
        </div>
      ) : null}

      {showDeviceTags && (hostList.length > 0 || mobileList.length > 0) ? (
        <div className="flex flex-wrap gap-1.5">
          {hostList.map((environment) => (
            <Badge key={environment.environmentId} variant="secondary" size="sm">
              <ServerIcon />
              <span dir="auto" className="max-w-44 truncate">
                {environment.label}
              </span>
            </Badge>
          ))}
          {mobileList.map((device) => (
            <Badge key={device.deviceId} variant="outline" size="sm">
              <SmartphoneIcon />
              <span dir="auto" className="max-w-44 truncate">
                {device.label}
                {device.appVersion ? ` (${device.appVersion})` : ""}
              </span>
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SelfHostedConnectSettingsSection() {
  if (!hasSelfHostedCloudConfig()) return null;
  return <ConfiguredSelfHostedConnectSettingsSection />;
}

function ConfiguredSelfHostedConnectSettingsSection() {
  const gt = useGT();
  const navigate = useNavigate();
  const snapshot = useSelfHostedAuthSnapshot();
  const relayUrl =
    snapshot.session?.relayUrl ?? snapshot.relayUrl ?? resolveCloudPublicConfig().relayUrl;
  const { isPending, refresh } = useSelfHostedBoundCounts();
  const openConnectPage = () => {
    void navigate({
      to: "/settings/t3-connect",
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  return (
    <SettingsSection id="self-hosted-t3-connect" title={gt`T3 Connect`}>
      <SettingsRow
        title={gt`Bound devices`}
        description={
          snapshot.isSignedIn
            ? (relayUrl ?? "")
            : relayUrl
              ? gt`Sign in to view devices bound to ${{ relayUrl }}.`
              : gt`Sign in to view bound devices.`
        }
        control={
          snapshot.isSignedIn ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isPending}
                onClick={refresh}
              >
                <RefreshCwIcon />
                {isPending ? gt`Refreshing…` : gt`Refresh`}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={openConnectPage}>
                <T>Manage devices</T>
              </Button>
            </div>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={openConnectPage}>
              <T>Sign in</T>
            </Button>
          )
        }
      >
        {snapshot.isSignedIn ? <SelfHostedBoundDevicesSummary showManageAction={false} /> : null}
      </SettingsRow>
    </SettingsSection>
  );
}
