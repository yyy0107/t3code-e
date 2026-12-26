import {
  createHourlyCheck,
  fetchAppStoreUpdate,
  storePageUrl,
} from "@t3tools/client-runtime/app-store";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";

import { IS_SELF_HOSTED_AUTH, RELAY_URL } from "../../cloud/config.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { openUrl, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { appAtomRegistry } from "../../state/registry.ts";

export const storePlatform = Platform.OS === "ios" ? "ios" : "android";

export interface SelfHostedAndroidRelease {
  readonly versionCode: number;
  readonly versionName: string;
  readonly apkUrl: string;
}

/** The newer store release this device can install, or null. */
export const storeUpdateAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:store-update"),
);

export const storeUpdateInstallingAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:store-update-installing"),
);

export const selfHostedReleaseAtom = Atom.make<SelfHostedAndroidRelease | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:self-hosted-release"),
);

function parseLocalVersionCode(): number {
  const raw = t3Platform().appVersion();
  const match = /\((\d+)\)\s*$/u.exec(raw);
  return match ? Number(match[1]) : 0;
}

async function readSelfHostedAndroidUpdate(): Promise<string | null> {
  const feedUrl = `${RELAY_URL.replace(/\/+$/u, "")}/releases/android-nightly.json?t=${Date.now()}`;
  const response = await fetch(feedUrl, { cache: "no-store" });
  if (!response.ok) return null;
  const data = (await response.json()) as Partial<SelfHostedAndroidRelease>;
  if (
    typeof data.versionCode !== "number" ||
    typeof data.versionName !== "string" ||
    typeof data.apkUrl !== "string" ||
    data.apkUrl.trim().length === 0
  ) {
    return null;
  }
  const localCode = parseLocalVersionCode();
  if (localCode > 0 && data.versionCode <= localCode) {
    appAtomRegistry.set(selfHostedReleaseAtom, null);
    return null;
  }
  const release: SelfHostedAndroidRelease = {
    versionCode: data.versionCode,
    versionName: data.versionName,
    apkUrl: data.apkUrl,
  };
  appAtomRegistry.set(selfHostedReleaseAtom, release);
  return String(release.versionCode);
}

async function readStoreUpdate(): Promise<string | null> {
  if (Platform.OS === "android" && IS_SELF_HOSTED_AUTH) {
    return readSelfHostedAndroidUpdate().catch(() => null);
  }
  if (Platform.OS === "android") {
    const versionCode = await t3Platform().readPlayStoreUpdate();
    return versionCode === undefined ? null : String(versionCode);
  }
  const build = t3Platform().getAppBuild();
  return fetchAppStoreUpdate({
    bundleId: build.bundleId,
    appVersion: build.version,
    osVersion: build.systemVersion,
  });
}

export async function checkForStoreUpdateNow(): Promise<string | null> {
  const next = await readStoreUpdate();
  appAtomRegistry.set(storeUpdateAtom, next);
  return next;
}

export function installStoreUpdateChecks(): () => void {
  const check = createHourlyCheck(async () => {
    appAtomRegistry.set(storeUpdateAtom, await readStoreUpdate());
  });
  // The lookup is a network call, so it stays out of cold launch, also when the app turns active
  // before launch has settled.
  const checkAfterLaunch = () => void whenLaunchSettled().then(check);
  checkAfterLaunch();
  return onAppStateChange((state) => {
    if (state === "active") checkAfterLaunch();
  });
}

export function openStorePage(): void {
  if (Platform.OS === "android" && IS_SELF_HOSTED_AUTH) {
    if (appAtomRegistry.get(storeUpdateInstallingAtom)) return;
    const release = appAtomRegistry.get(selfHostedReleaseAtom);
    const apkUrl =
      release?.apkUrl ??
      `${RELAY_URL.replace(/\/+$/u, "")}/releases/t3code-nitro-nightly-latest-arm64-release.apk`;
    appAtomRegistry.set(storeUpdateInstallingAtom, true);
    void t3Platform()
      .openURL(`t3-install-apk://${apkUrl}`)
      .catch(() => false)
      .finally(() => {
        appAtomRegistry.set(storeUpdateInstallingAtom, false);
      });
    return;
  }
  openUrl(storePageUrl(storePlatform));
}
