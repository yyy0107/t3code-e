import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  formatRelayEnvironmentHealthLines,
  mobileClientRemovalQuestion,
  mobileClientSummary,
  relayFailureReason,
  resolveRelayEnvironmentHealth,
  type RelayEnvironmentHealthState,
} from "@t3tools/client-runtime/relay";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { findErrorTraceId } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";
import { type ReactNode, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { RefreshControl } from "../../components/ui/RefreshControl";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { useNowMinuteMs } from "../../lib/clock";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { appAtomRegistry } from "../../state/atom-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ConnectionStatusDot,
  type ConnectionStatusDotState,
} from "../connection/ConnectionStatusDot";
import { HostRequestsSection } from "./HostRequestsSection";
import {
  deregisterManagedRelayEnvironmentCommand,
  managedRelayQueryManager,
  useManagedRelayEnvironments,
  useManagedRelayHostRequests,
} from "./managedRelayState";

function linkedAtLabel(value: string, locale: string, resolve: MessageResolver): string {
  const linkedAt = new Date(value);
  return Number.isNaN(linkedAt.getTime())
    ? resolve(msg("Link date unavailable"))
    : resolve(
        msg`Linked ${{ date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(linkedAt) }}`,
      );
}

function endpointLabel(
  environment: RelayClientEnvironmentRecord,
  resolve: MessageResolver,
): string {
  if (
    environment.endpoint.providerKind === "cloudflare_tunnel" ||
    environment.endpoint.providerKind === "t3_relay"
  ) {
    return resolve(msg("Managed tunnel"));
  }
  return environment.endpoint.httpBaseUrl || resolve(msg("Activity publishing only"));
}

function confirmDeregister(
  m: MessageResolver,
  environment: RelayClientEnvironmentRecord,
  onConfirm: () => void,
) {
  const title = m(msg("Deregister server?"));
  const message = m(
    msg`“${{ environment: environment.label }}” will be removed from this account. ${{ product: "T3 Connect" }} access will be revoked, any managed tunnel will be removed, and a host space will become available. Local connections on your devices are not changed.`,
  );
  Dialog.confirm({
    title,
    message,
    confirmText: m(msg("Deregister")),
    destructive: true,
    onConfirm,
  });
}

function healthDotState(state: RelayEnvironmentHealthState): ConnectionStatusDotState {
  switch (state) {
    case "online":
      return "connected";
    case "checking":
      return "connecting";
    case "offline":
      return "offline";
    case "unknown":
      return "available";
  }
}

export function T3ConnectProfilePage() {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const nowMs = useNowMinuteMs();
  const environmentsState = useManagedRelayEnvironments();
  const devices = useAtomValue(managedRelayQueryManager.deviceListAtom);
  const removeDevice = useAtomCommand(managedRelayQueryManager.removeDevice, {
    reportFailure: false,
  });
  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);
  const hostRequests = useManagedRelayHostRequests();
  const deregisterEnvironment = useAtomCommand(deregisterManagedRelayEnvironmentCommand, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });
  const refreshRelayStatus = useAtomCommand(relayEnvironmentDiscovery.refreshWithMetrics, {
    reportFailure: false,
  });
  const [deregisteringEnvironmentId, setDeregisteringEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const mutationPendingRef = useRef(false);
  // Hide cached rows by linkedAt until refresh; re-linking changes linkedAt and restores visibility.
  const [removedEnvironments, setRemovedEnvironments] = useState<{
    readonly accountId: string | null;
    readonly linkedAtById: ReadonlyMap<EnvironmentId, string>;
  }>({ accountId: null, linkedAtById: new Map() });

  const confirmRemoveDevice = (device: RelayClientDeviceRecord) => {
    const { accountId } = devices;
    if (!accountId || devices.removingId !== null) return;
    void Dialog.confirm({
      ...mobileClientRemovalQuestion(device, locale, m),
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: async () => {
        const result = await removeDevice({ accountId, deviceId: device.deviceId });
        if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
        const cause = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Could not remove mobile client`,
          relayFailureReason(cause, m) ?? errorDisplayMessage(cause, m) ?? undefined,
        );
      },
    });
  };

  const handleDeregister = async (environment: RelayClientEnvironmentRecord) => {
    const accountId = environmentsState.accountId;
    if (!accountId || mutationPendingRef.current) return;

    mutationPendingRef.current = true;
    setDeregisteringEnvironmentId(environment.environmentId);
    const result = await deregisterEnvironment({
      accountId,
      environmentId: environment.environmentId,
      linkedAt: environment.linkedAt,
    });
    mutationPendingRef.current = false;
    setDeregisteringEnvironmentId(null);
    // Also after a failure: the relay may have removed it first, or another device did.
    environmentsState.refresh();
    void refreshRelayEnvironments();

    if (result._tag === "Success") {
      setRemovedEnvironments((current) => {
        const linkedAtById = new Map(current.accountId === accountId ? current.linkedAtById : []);
        linkedAtById.set(environment.environmentId, environment.linkedAt);
        return { accountId, linkedAtById };
      });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;

    const cause = squashAtomCommandFailure(result);
    const message =
      cause instanceof Error
        ? (errorDisplayMessage(cause, m) ?? cause.message)
        : gt`Could not deregister the server.`;
    const traceId = findErrorTraceId(cause);
    console.error("[t3-connect] Could not deregister environment", {
      environmentId: environment.environmentId,
      message,
      traceId,
      cause,
    });
    Dialog.alert(
      gt`Could not deregister server`,
      traceId
        ? gt`${{ message }}

Trace ID: ${{ traceId }}`
        : message,
      traceId
        ? [
            {
              text: gt`Copy trace ID`,
              onPress: () => copyTextWithHaptic(traceId, { target: "connection-trace-id" }),
            },
            { text: gt`OK`, style: "cancel" },
          ]
        : undefined,
    );
  };

  const removedEnvironmentLinkedAt =
    removedEnvironments.accountId === environmentsState.accountId
      ? removedEnvironments.linkedAtById
      : new Map<EnvironmentId, string>();
  const environments = (environmentsState.data ?? []).filter(
    (environment) =>
      removedEnvironmentLinkedAt.get(environment.environmentId) !== environment.linkedAt,
  );
  const isInitialLoad =
    !environmentsState.accountId || (environmentsState.data === null && !environmentsState.error);
  const errorTraceId = environmentsState.errorTraceId;
  const environmentMenuActions = [
    {
      id: "deregister",
      title: gt`Deregister`,
      image: "trash",
      attributes: { destructive: true },
    },
  ] satisfies MenuAction[];

  return (
    <ScrollView
      className="flex-1 bg-clerk-page"
      contentContainerClassName="pb-8"
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={
        <RefreshControl
          refreshing={
            (environmentsState.isPending || devices.isPending || discovery.refreshing) &&
            environmentsState.data !== null
          }
          onRefresh={() => {
            environmentsState.refresh();
            if (devices.accountId)
              managedRelayQueryManager.refreshDevices(appAtomRegistry, devices.accountId);
            hostRequests.refresh();
            void refreshRelayStatus();
          }}
        />
      }
    >
      <HostRequestsSection />
      <ClerkSectionHeader>{gt`Registered servers`}</ClerkSectionHeader>

      {environmentsState.error ? (
        <>
          <ClerkRow
            title={gt`Could not load ${{ product: "T3 Connect" }} environments`}
            subtitle={environmentsState.error}
          />
          {errorTraceId ? (
            <ClerkButtonRow
              label={gt`Copy trace ID`}
              onPress={() => {
                copyTextWithHaptic(errorTraceId, { target: "connection-trace-id" });
              }}
            />
          ) : null}
        </>
      ) : isInitialLoad ? (
        <View className="flex-row items-center gap-3 px-6 py-4">
          <AppActivityIndicator colorClassName={"accent-clerk-foreground-muted"} size="small" />
          <Text className="text-base text-clerk-foreground-muted">
            <T>Loading environments</T>
          </Text>
        </View>
      ) : environments.length > 0 ? (
        environments.map((environment) => {
          const health = resolveRelayEnvironmentHealth(
            environment,
            discovery.environments.get(environment.environmentId),
          );
          const healthLines = formatRelayEnvironmentHealthLines(health, {
            locale,
            nowMs,
            resolve: m,
          });
          return (
            <ClerkRow
              key={environment.environmentId}
              title={environment.label}
              statusDot={
                <ConnectionStatusDot
                  state={healthDotState(health.state)}
                  pulse={health.state === "checking"}
                  size={8}
                />
              }
              subtitle={[
                ...healthLines,
                `${linkedAtLabel(environment.linkedAt, locale, m)} · ${endpointLabel(environment, m)}`,
              ].join("\n")}
              accessory={
                deregisteringEnvironmentId === environment.environmentId ? (
                  <AppActivityIndicator
                    colorClassName={"accent-clerk-foreground-muted"}
                    size="small"
                  />
                ) : (
                  <View pointerEvents={deregisteringEnvironmentId === null ? "auto" : "none"}>
                    <Menu
                      actions={environmentMenuActions}
                      isAnchoredToRight
                      onPressAction={() =>
                        confirmDeregister(m, environment, () => void handleDeregister(environment))
                      }
                    >
                      <Pressable
                        accessibilityLabel={gt`Actions for ${{ environment: environment.label }}`}
                        accessibilityRole="button"
                        disabled={deregisteringEnvironmentId !== null}
                        className="size-[30px] items-center justify-center active:opacity-60 disabled:opacity-50"
                      >
                        <View className="rotate-90">
                          <SymbolView
                            name="ellipsis"
                            size={18}
                            tintColorClassName={"accent-clerk-foreground-muted"}
                            type="monochrome"
                          />
                        </View>
                      </Pressable>
                    </Menu>
                  </View>
                )
              }
            />
          );
        })
      ) : (
        <ClerkRow
          title={gt`No servers registered`}
          subtitle={gt`Link a server from its local Settings to reach it through ${{ product: "T3 Connect" }}.`}
        />
      )}

      <Text className="px-6 pt-6 text-xs leading-normal text-clerk-foreground-muted">
        <T>Connections on this device are managed in Settings.</T>
      </Text>
      <ClerkSectionHeader>{gt`Mobile clients`}</ClerkSectionHeader>
      {devices.error ? (
        <ClerkRow title={gt`Could not load mobile clients`} subtitle={devices.error} />
      ) : null}
      {devices.data?.length ? (
        devices.data.map((device) => (
          <ClerkRow
            key={device.deviceId}
            title={device.label}
            subtitle={mobileClientSummary(device, locale, m)}
            accessory={
              <Pressable
                accessibilityRole="button"
                disabled={devices.removingId !== null || devices.isPending}
                className="min-h-11 min-w-11 items-center justify-center active:opacity-60 disabled:opacity-50"
                onPress={() => confirmRemoveDevice(device)}
              >
                <Text className="text-sm text-danger">
                  {devices.removingId === device.deviceId ? gt`Removing…` : gt`Remove`}
                </Text>
              </Pressable>
            }
          />
        ))
      ) : devices.error ? null : (
        <Text className="px-6 py-4 text-sm text-clerk-foreground-muted">
          {devices.data === null ? gt`Loading mobile clients` : gt`No mobile clients`}
        </Text>
      )}
    </ScrollView>
  );
}

function ClerkSectionHeader(props: { readonly children: string }) {
  return (
    <Text className="min-h-4 border-b border-clerk-border px-6 pt-8 pb-4 text-xs font-medium tracking-[0.3px] text-clerk-foreground-muted">
      {props.children.toUpperCase()}
    </Text>
  );
}

function ClerkRow(props: {
  readonly title: string;
  readonly statusDot?: ReactNode;
  readonly subtitle: string;
  readonly accessory?: ReactNode;
}) {
  return (
    <View
      collapsable={false}
      className="flex-row items-center gap-3 border-b border-clerk-border px-6 py-4"
    >
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-1.5">
          {props.statusDot}
          <Text className="min-h-[22px] flex-1 text-base text-clerk-foreground" numberOfLines={1}>
            {props.title}
          </Text>
        </View>
        <Text className="min-h-5 text-sm text-clerk-foreground-muted" numberOfLines={6}>
          {props.subtitle}
        </Text>
      </View>
      {props.accessory}
    </View>
  );
}

function ClerkButtonRow(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="border-b border-clerk-border px-6 py-4 active:opacity-60"
    >
      <Text className="text-base font-semibold text-clerk-foreground">{props.label}</Text>
    </Pressable>
  );
}
