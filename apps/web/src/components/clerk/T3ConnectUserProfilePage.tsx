import { findErrorTraceId, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import { CpuIcon, HardDriveIcon, MemoryStickIcon, ServerIcon, ThermometerIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { hasSelfHostedCloudConfig } from "../../cloud/publicConfig";
import {
  deregisterManagedRelayEnvironmentCommand,
  useManagedRelayAccount,
  useManagedRelayT3ChatLink,
  useManagedRelayHostRequests,
  useManagedTunnelUsage,
} from "../../cloud/managedRelayState";
import {
  formatRelayEnvironmentMetricsDisplay,
  formatRelayLatencyMs,
  formatRelayOfflineDuration,
  formatRelayOfflineSince,
  formatRelayOnlineDuration,
  formatRelayOnlineSince,
  relayEnvironmentStatusLabel,
  relayFailureReason,
  resolveRelayEnvironmentHealth,
  type RelayEnvironmentHealthInfo,
} from "@t3tools/client-runtime/relay";
import { useNowMinute } from "../../hooks/useNowMinute";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { T3ConnectHostRequests } from "../cloud/HostRequests";
import { T3CHAT_SUBSCRIPTION_URL, TunnelUsageMeter, tunnelUpgradeCopy } from "../cloud/TunnelUsage";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";
import {
  ClerkUserProfilePage,
  ClerkUserProfileRefreshButton,
  ClerkUserProfileRow,
} from "./ClerkUserProfilePage";
import { type MessageResolver } from "../../i18n/messages";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useT3ChatLink } from "./useT3ChatLink";

function linkedAtLabel(
  value: string,
  locale: string | undefined,
  resolve: MessageResolver,
): string {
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
  if (environment.endpoint.providerKind === "manual") {
    return environment.endpoint.httpBaseUrl;
  }
  return resolve(msg("Activity publishing only"));
}

function statusBadgeVariant(
  state: RelayEnvironmentHealthInfo["state"],
): "success" | "secondary" | "warning" | "outline" {
  switch (state) {
    case "online":
      return "success";
    case "offline":
      return "secondary";
    case "checking":
      return "warning";
    case "unknown":
      return "outline";
  }
}

function statusDotClassName(state: RelayEnvironmentHealthInfo["state"]): string {
  switch (state) {
    case "online":
      return "bg-success";
    case "offline":
      return "bg-muted-foreground/55";
    case "checking":
      return "bg-warning";
    case "unknown":
      return "bg-muted-foreground/35";
  }
}

function T3ConnectEnvironmentRow(props: {
  readonly environment: RelayClientEnvironmentRecord;
  readonly health: RelayEnvironmentHealthInfo;
  readonly nowMs: number;
  readonly confirmationOpen: boolean;
  readonly mutationPending: boolean;
  readonly onConfirmationChange: (open: boolean) => void;
  readonly onDeregister: (environment: RelayClientEnvironmentRecord) => void;
}) {
  const { environment, health, nowMs } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const statusLabel = relayEnvironmentStatusLabel(health.state, m);
  const latencyLabel = health.state === "online" ? formatRelayLatencyMs(health.latencyMs) : null;
  const durationLabel =
    health.state === "online"
      ? formatRelayOnlineDuration(health.onlineSince, m, nowMs)
      : health.state === "offline"
        ? formatRelayOfflineDuration(health.offlineSince, m, nowMs)
        : null;
  const statusSinceLabel =
    health.state === "online"
      ? formatRelayOnlineSince(health.onlineSince, locale, m)
      : health.state === "offline"
        ? formatRelayOfflineSince(health.offlineSince, locale, m)
        : null;
  const metricsDisplay =
    health.state === "online"
      ? formatRelayEnvironmentMetricsDisplay(health.metrics, {
          resolve: m,
          includePercentages: true,
        })
      : null;
  return (
    <ClerkUserProfileRow icon={<ServerIcon className="size-4" />}>
      <Collapsible open={props.confirmationOpen} onOpenChange={props.onConfirmationChange}>
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 dir="auto" className="truncate text-sm leading-4.5 font-medium text-foreground">
                {environment.label}
              </h3>
              <Badge size="sm" variant={statusBadgeVariant(health.state)}>
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${statusDotClassName(health.state)}`}
                />
                <span>{statusLabel}</span>
                {latencyLabel ? (
                  <span className="font-mono tabular-nums opacity-85">{latencyLabel}</span>
                ) : null}
              </Badge>
              {durationLabel ? (
                <span className="text-xs leading-4.5 text-muted-foreground tabular-nums">
                  {durationLabel}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-xs leading-4.5 text-muted-foreground">
              {statusSinceLabel ? `${statusSinceLabel} · ` : null}
              {linkedAtLabel(environment.linkedAt, locale, m)} · {endpointLabel(environment, m)}
            </p>
            {metricsDisplay ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-4.5 text-muted-foreground tabular-nums">
                {metricsDisplay.cpu ? (
                  <span className="inline-flex items-center gap-1">
                    <CpuIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                    <span>{metricsDisplay.cpu}</span>
                  </span>
                ) : null}
                {metricsDisplay.temperature ? (
                  <span className="inline-flex items-center gap-1">
                    <ThermometerIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                    <span>{metricsDisplay.temperature}</span>
                  </span>
                ) : null}
                {metricsDisplay.memory ? (
                  <span className="inline-flex items-center gap-1">
                    <MemoryStickIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                    <span>{metricsDisplay.memory}</span>
                  </span>
                ) : null}
                {metricsDisplay.disk ? (
                  <span className="inline-flex items-center gap-1">
                    <HardDriveIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                    <span>{metricsDisplay.disk}</span>
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          <CollapsibleTrigger
            render={
              <Button size="sm" variant="destructive-outline" disabled={props.mutationPending}>
                <T>Deregister</T>
              </Button>
            }
          />
        </div>

        <CollapsiblePanel>
          <div className="pt-3">
            <div
              className="rounded-lg border border-input bg-muted/32 px-5 py-4 shadow-xs/5"
              role="group"
              aria-label={gt`Confirm deregistration of ${{ environment: environment.label }}`}
            >
              <h4 className="text-sm leading-4.5 font-semibold text-foreground">
                <T>Deregister server</T>
              </h4>
              <p className="mt-1 text-xs leading-4.5 text-muted-foreground">
                <T>
                  “<Var>{environment.label}</Var>” will be removed from this account.
                </T>
              </p>
              <p className="mt-4 max-w-xl text-xs leading-4.5 text-muted-foreground">
                <T>
                  T3 Connect access will be revoked, any managed tunnel will be removed, and a host
                  space will become available. Local connections on your devices are not changed.
                </T>
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={props.mutationPending}
                  onClick={() => props.onConfirmationChange(false)}
                >
                  <T>Cancel</T>
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={props.mutationPending}
                  onClick={() => props.onDeregister(environment)}
                >
                  {props.mutationPending ? gt`Deregistering…` : gt`Deregister`}
                </Button>
              </div>
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </ClerkUserProfileRow>
  );
}

function T3ConnectTunnelUsage() {
  if (hasSelfHostedCloudConfig()) return null;
  return <ManagedT3ConnectTunnelUsage />;
}

function ManagedT3ConnectTunnelUsage() {
  const usage = useManagedTunnelUsage();
  const t3Chat = useT3ChatLink();
  const gt = useGT();
  const m = useMessages();
  if (usage.used === null || usage.limit === null) return null;
  return (
    <div className="border-t py-4">
      <TunnelUsageMeter used={usage.used} limit={usage.limit} />
      {usage.upgrade ? (
        <p className="mt-2 text-xs leading-4.5 text-muted-foreground">
          {usage.upgrade === "link" && t3Chat.linkUrl ? (
            <T>
              Confirm on{" "}
              <a
                className="underline"
                href={t3Chat.linkUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                t3.chat
              </a>
              , then select Refresh.
            </T>
          ) : (
            <>
              {tunnelUpgradeCopy(usage.upgrade, m)}{" "}
              {usage.upgrade === "link" ? (
                <InlineButton disabled={t3Chat.pending !== null} onClick={() => void t3Chat.link()}>
                  {t3Chat.pending === "link" ? gt`Opening…` : gt`Link T3 Chat`}
                </InlineButton>
              ) : (
                <a
                  className="underline"
                  href={T3CHAT_SUBSCRIPTION_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <T>Upgrade on T3 Chat</T>
                </a>
              )}
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}

export function T3ConnectUserProfilePage() {
  const m = useMessages();
  const {
    environments: environmentsState,
    discovery,
    isPending,
    refresh,
  } = useManagedRelayAccount();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const gt = useGT();
  const deregisterEnvironment = useAtomCommand(deregisterManagedRelayEnvironmentCommand, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });
  const refreshRelayStatus = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const [deregisteringEnvironmentId, setDeregisteringEnvironmentId] =
    useState<EnvironmentId | null>(null);
  // The link the user saw. A machine linked again meanwhile closes its confirmation.
  const [confirming, setConfirming] = useState<RelayClientEnvironmentRecord | null>(null);
  const mutationPendingRef = useRef(false);
  const [removedEnvironments, setRemovedEnvironments] = useState<{
    readonly accountId: string | null;
    readonly linkedAtById: ReadonlyMap<EnvironmentId, string>;
  }>({ accountId: null, linkedAtById: new Map() });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes live host status and latency when opening the T3 Connect environments view
  useEffect(() => {
    if (!environmentsState.accountId) return;
    if (!discovery.listed && !discovery.refreshing) {
      void refreshRelayStatus();
    }
  }, [discovery.listed, discovery.refreshing, environmentsState.accountId, refreshRelayStatus]);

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
    setConfirming(null);
    // Also after a failure: the relay may have removed it first, or another device did.
    environmentsState.refresh();
    void refreshRelayEnvironments();

    if (result._tag === "Success") {
      setRemovedEnvironments((current) => {
        const linkedAtById = new Map(current.accountId === accountId ? current.linkedAtById : []);
        linkedAtById.set(environment.environmentId, environment.linkedAt);
        return { accountId, linkedAtById };
      });
      toastManager.add({
        type: "success",
        title: gt`Server deregistered`,
        description: gt`T3 Connect access was revoked and a host space is now available.`,
      });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;

    const cause = squashAtomCommandFailure(result);
    const message = thrownErrorMessage(cause, m) ?? gt`Could not deregister the server.`;
    const traceId = findErrorTraceId(cause);
    console.error("[t3-connect] Could not deregister environment", {
      environmentId: environment.environmentId,
      message,
      traceId,
      cause,
    });
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not deregister server`,
        description: relayFailureReason(cause, m) ?? message,
        ...(traceId
          ? {
              actionProps: {
                children: gt`Copy trace ID`,
                onClick: () => void navigator.clipboard?.writeText(traceId),
              },
              actionVariant: "outline",
            }
          : {}),
        data: { hideCopyButton: true },
      }),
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
  const t3ChatLink = useManagedRelayT3ChatLink();
  const hostRequests = useManagedRelayHostRequests();
  const refreshAll = () => {
    refresh();
    t3ChatLink.refresh();
    hostRequests.refresh();
  };
  const isInitialLoad =
    !environmentsState.accountId || (environmentsState.data === null && !environmentsState.error);

  return (
    <ClerkUserProfilePage
      title="T3 Connect"
      description={gt`Environments registered to your account. Connections on this device are managed in Settings.`}
      action={
        <ClerkUserProfileRefreshButton
          disabled={deregisteringEnvironmentId !== null}
          isPending={isPending}
          onClick={refreshAll}
        />
      }
    >
      <div>
        <T3ConnectHostRequests />
        <T3ConnectTunnelUsage />
        {environmentsState.error ? (
          <div className="mb-4 border-t border-destructive/35 py-3 text-xs" role="alert">
            <p className="font-medium text-destructive-foreground">
              <T>Could not load T3 Connect environments</T>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{environmentsState.error}</p>
          </div>
        ) : null}

        {isInitialLoad ? (
          <p className="border-t py-4 text-xs text-muted-foreground" role="status">
            <T>Loading environments…</T>
          </p>
        ) : environments.length > 0 ? (
          <ul className="border-t">
            {environments.map((environment) => (
              <T3ConnectEnvironmentRow
                key={environment.environmentId}
                environment={environment}
                health={resolveRelayEnvironmentHealth(
                  environment,
                  discovery.environments.get(environment.environmentId),
                )}
                nowMs={nowMs}
                confirmationOpen={
                  confirming?.environmentId === environment.environmentId &&
                  confirming.linkedAt === environment.linkedAt
                }
                mutationPending={deregisteringEnvironmentId !== null}
                onConfirmationChange={(open) => setConfirming(open ? environment : null)}
                onDeregister={(selected) => void handleDeregister(selected)}
              />
            ))}
          </ul>
        ) : environmentsState.error ? null : (
          <div className="border-t">
            <Empty size="compact">
              <EmptyMedia variant="icon">
                <ServerIcon />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle>
                  <T>No T3 Connect environments</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Link an environment from its local Settings to make it available through T3
                    Connect.
                  </T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        )}
      </div>
    </ClerkUserProfilePage>
  );
}
