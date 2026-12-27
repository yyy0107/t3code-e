import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  mobileClientRemovalQuestion,
  mobileClientSummary,
  relayFailureReason,
} from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { RelayClientDeviceRecord } from "@t3tools/contracts/relay";
import { msg } from "gt-i18n";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { managedRelayQueries } from "../../state/cloud.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";

export function MobileClientsSection() {
  const m = useMessages();
  const locale = useFormattingLocale();
  const devices = useAtomValue(managedRelayQueries.deviceListAtom);

  const remove = async (device: RelayClientDeviceRecord) => {
    const { accountId } = devices;
    if (accountId === null || devices.removingId !== null) return;
    const confirmed = await confirmAlert({
      ...mobileClientRemovalQuestion(device, locale, m),
      confirmTitle: m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      managedRelayQueries.removeDevice,
      {
        accountId,
        deviceId: device.deviceId,
      },
      { reportFailure: false },
    );
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    await showAlert(
      m(msg("Could not remove mobile client")),
      relayFailureReason(cause, m) ??
        errorDisplayMessage(cause, m) ??
        m(msg("Try again in a moment.")),
      [{ title: m(msg("OK")), style: "cancel" }],
    );
  };

  return (
    <GroupedSection title={m(msg("Mobile clients"))} separated>
      {devices.error ? (
        <GroupedRow
          icon="exclamationmark.triangle"
          title={m(msg("Could not load mobile clients"))}
          subtitle={devices.error}
          onPress={() => {
            if (devices.accountId)
              managedRelayQueries.refreshDevices(appAtomRegistry, devices.accountId);
          }}
        />
      ) : null}
      {devices.data?.length ? (
        devices.data.map((device) => (
          <GroupedRow
            key={device.deviceId}
            icon="iphone"
            title={device.label}
            subtitle={mobileClientSummary(device, locale, m)}
            subtitleLines={0}
            detail={devices.removingId === device.deviceId ? m(msg("Removing…")) : m(msg("Remove"))}
            disabled={devices.removingId !== null || devices.isPending}
            onPress={() => void remove(device)}
          />
        ))
      ) : devices.error ? null : (
        <GroupedRow
          icon="iphone"
          title={
            devices.data === null ? m(msg("Loading mobile clients")) : m(msg("No mobile clients"))
          }
        />
      )}
    </GroupedSection>
  );
}
