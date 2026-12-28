import { formatClientDeviceLabel } from "@t3tools/client-runtime/connect-device-notices";
import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import { Platform } from "nitro-ui-core";

import { t3Platform } from "../platform/native.ts";

export function nitroClientMetadata(): AuthClientPresentationMetadata {
  let build: ReturnType<ReturnType<typeof t3Platform>["getAppBuild"]> | undefined;
  try {
    build = t3Platform().getAppBuild();
  } catch {
    build = undefined;
  }
  const osMajorVersion = Number.parseInt(build?.systemVersion.split(".")[0] ?? "", 10);
  const deviceModel = build?.deviceName.trim();

  return {
    label: formatClientDeviceLabel("T3 Code Nitro", deviceModel),
    deviceType: "mobile",
    ...(Platform.OS === "ios"
      ? { os: "iOS" as const }
      : Platform.OS === "android"
        ? { os: "Android" as const }
        : {}),
    ...(Number.isFinite(osMajorVersion) && osMajorVersion > 0 ? { osMajorVersion } : {}),
    ...(deviceModel ? { deviceModel } : {}),
    surface: "mobile",
    ...(build?.version ? { appVersion: build.version } : {}),
  };
}
