import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  mobileClientPlatformLabel,
  mobileClientRemovalQuestion,
  mobileClientUpdatedAtLabel,
  relayFailureReason,
} from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { RelayClientDeviceRecord } from "@t3tools/contracts/relay";
import { T, useGT, useMessages } from "gt-react";
import { SmartphoneIcon } from "lucide-react";
import { useId } from "react";

import {
  removeManagedRelayDeviceCommand,
  useManagedRelayAccount,
} from "../../cloud/managedRelayState";
import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveHour12 } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { mobileClientNotificationDetail } from "./MobileClientsUserProfilePage.logic";
import {
  ClerkUserProfilePage,
  ClerkUserProfileRefreshButton,
  ClerkUserProfileRow,
} from "./ClerkUserProfilePage";

const MOBILE_CLIENT_SKELETON_ROWS = ["primary", "secondary"] as const;

function MobileClientStatusBadge({
  enabled,
  label,
}: {
  readonly enabled: boolean;
  readonly label: string;
}) {
  const gt = useGT();
  return (
    <Badge variant={enabled ? "success" : "outline"}>
      {enabled
        ? gt({ context: "a setting is on" })`${{ label }}: On`
        : gt({ context: "a setting is off" })`${{ label }}: Off`}
    </Badge>
  );
}

function MobileClientRow({
  device,
  disabled,
  removing,
  onRemove,
}: {
  readonly device: RelayClientDeviceRecord;
  readonly disabled: boolean;
  readonly removing: boolean;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const hour12 = useClientSettings((settings) => resolveHour12(settings.timestampFormat));
  const detailsId = useId();
  const confirmRemoval = async () => {
    const question = mobileClientRemovalQuestion(device, locale, m, hour12);
    const confirmed = await requestConfirmDialog(`${question.title}\n${question.message}`, {
      variant: "destructive",
    });
    if (confirmed) onRemove();
  };
  return (
    <ClerkUserProfileRow icon={<SmartphoneIcon className="size-4" />}>
      <div className="flex flex-col gap-0.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div id={detailsId} className="min-w-0">
          <h3 dir="auto" className="truncate text-sm leading-4.5 font-medium text-foreground">
            {device.label}
          </h3>
          <p className="text-xs leading-4.5 wrap-anywhere text-muted-foreground">
            {mobileClientPlatformLabel(device)}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 sm:gap-3">
          <p className="text-2xs leading-4 text-muted-foreground/75">
            {mobileClientUpdatedAtLabel(device.updatedAt, locale, m, hour12)}
          </p>
          <Button
            size="sm"
            variant="destructive-outline"
            aria-describedby={detailsId}
            disabled={disabled}
            onClick={() => void confirmRemoval()}
          >
            {removing ? gt`Removing…` : gt`Remove`}
          </Button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <MobileClientStatusBadge
          enabled={device.notifications.enabled}
          label={gt`Push notifications`}
        />
        <MobileClientStatusBadge
          enabled={device.liveActivities.enabled}
          label={gt`Live Activities`}
        />
      </div>
      <p className="mt-1.5 text-xs leading-4.5 text-muted-foreground/80">
        {mobileClientNotificationDetail(device, m)}
      </p>
    </ClerkUserProfileRow>
  );
}

function MobileClientsSkeleton() {
  const gt = useGT();
  return (
    <div aria-label={gt`Loading mobile clients`} className="divide-y border-t" role="status">
      {MOBILE_CLIENT_SKELETON_ROWS.map((row) => (
        <div key={row} className="py-4">
          <div className="flex gap-3">
            <Skeleton shape="card" className="size-8 shrink-0" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3.5 w-36" />
              <Skeleton className="h-3 w-28" />
              <div className="flex gap-2">
                <Skeleton className="h-4.5 w-28" />
                <Skeleton className="h-4.5 w-24" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyMobileClients() {
  return (
    <Empty size="compact">
      <EmptyMedia variant="icon">
        <SmartphoneIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>No mobile clients</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            Install T3 Code on your phone and sign in to T3 Connect to get push notifications and
            Live Activities.
          </T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function MobileClientsUserProfilePage() {
  const { devices: devicesState, refresh, isPending } = useManagedRelayAccount();
  const removeDevice = useAtomCommand(removeManagedRelayDeviceCommand, { reportFailure: false });
  const gt = useGT();
  const m = useMessages();
  const devices = devicesState.data ?? [];
  const isInitialLoad =
    !devicesState.accountId || (devicesState.data === null && !devicesState.error);
  const hasErrorWithoutData = devicesState.error !== null && devicesState.data === null;

  const handleRemove = async (device: RelayClientDeviceRecord) => {
    const { accountId } = devicesState;
    if (!accountId || devicesState.removingId !== null) return;
    const result = await removeDevice({ accountId, deviceId: device.deviceId });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Mobile client removed` });
    } else if (!isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not remove mobile client`,
        description: relayFailureReason(cause, m) ?? errorDisplayMessage(cause, m) ?? undefined,
      });
    }
  };

  return (
    <ClerkUserProfilePage
      title={gt`Mobile clients`}
      description={gt`Mobile devices that get notifications from your environments.`}
      action={<ClerkUserProfileRefreshButton isPending={isPending} onClick={refresh} />}
    >
      <div>
        {devicesState.error ? (
          <div
            className="mb-4 flex flex-col gap-3 border-t border-destructive/35 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
            role="alert"
          >
            <div>
              <p className="font-medium text-destructive-foreground">
                <T>Could not load mobile clients</T>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{devicesState.error}</p>
            </div>
            <Button size="xs" variant="outline" disabled={isPending} onClick={refresh}>
              <T>Try again</T>
            </Button>
          </div>
        ) : null}

        {isInitialLoad ? (
          <MobileClientsSkeleton />
        ) : hasErrorWithoutData ? null : devices.length > 0 ? (
          <ul className="border-t">
            {devices.map((device) => (
              <MobileClientRow
                key={device.deviceId}
                device={device}
                disabled={devicesState.removingId !== null || devicesState.isPending}
                removing={devicesState.removingId === device.deviceId}
                onRemove={() => void handleRemove(device)}
              />
            ))}
          </ul>
        ) : (
          <div className="border-t">
            <EmptyMobileClients />
          </div>
        )}
      </div>
    </ClerkUserProfilePage>
  );
}
