import type { RelayClientDeviceRecord } from "@t3tools/contracts/relay";
import { type M, msg } from "gt-i18n";

export function mobileClientPlatformLabel(device: RelayClientDeviceRecord): string {
  const platform =
    device.platform === "android"
      ? "Android"
      : device.iosMajorVersion === null
        ? "iOS"
        : `iOS ${device.iosMajorVersion}`;
  return `${platform}${device.appVersion ? ` · T3 Code ${device.appVersion}` : ""}`;
}

export function mobileClientUpdatedAtLabel(
  updatedAt: string,
  locale: string | undefined,
  resolve: M,
  hour12?: boolean,
): string {
  const date = Date.parse(updatedAt);
  return Number.isNaN(date)
    ? resolve(msg("Update time unavailable"))
    : resolve(
        msg`Updated ${{
          date: new Intl.DateTimeFormat(locale, {
            dateStyle: "medium",
            timeStyle: "short",
            hour12,
          }).format(date),
        }}`,
      );
}

export function mobileClientSummary(
  device: RelayClientDeviceRecord,
  locale: string | undefined,
  resolve: M,
  hour12?: boolean,
): string {
  return `${mobileClientPlatformLabel(device)}\n${mobileClientUpdatedAtLabel(device.updatedAt, locale, resolve, hour12)}`;
}

export function mobileClientRemovalQuestion(
  device: RelayClientDeviceRecord,
  locale: string | undefined,
  resolve: M,
  hour12?: boolean,
) {
  const summary = mobileClientSummary(device, locale, resolve, hour12);
  const effect = resolve(
    msg(
      "Push notifications and Live Activities will stop for this registration. The device stays signed in and may register again.",
    ),
  );
  return {
    title: resolve(msg`Remove “${{ device: device.label }}”?`),
    message: `${summary}\n\n${effect}`,
  };
}
