import {
  createHourlyCheck,
  fetchAppStoreUpdate,
  storePageUrl,
} from "@t3tools/client-runtime/app-store";
import {
  isNewerSelfHostedAndroidRelease,
  parseAndroidAppVersion,
  parseSelfHostedAndroidReleaseManifest,
  type SelfHostedAndroidRelease,
} from "@t3tools/client-runtime/relay";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";

import { getActiveRelayUrl, IS_SELF_HOSTED_AUTH, RELAY_URL } from "../../cloud/config.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { openUrl, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { cloudAccountAtom, readSelfHostedAccessToken } from "../../state/cloud.ts";
import { appAtomRegistry } from "../../state/registry.ts";

export type { SelfHostedAndroidRelease };

export const storePlatform = Platform.OS === "ios" ? "ios" : "android";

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

/** The latest self-hosted Android manifest fetched from the relay, even when already installed. */
export const selfHostedLatestReleaseAtom = Atom.make<SelfHostedAndroidRelease | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:self-hosted-latest-release"),
);

async function readSelfHostedAndroidUpdate(): Promise<string | null> {
  const relayUrl = getActiveRelayUrl().replace(/\/+$/u, "");
  if (relayUrl.length === 0) {
    appAtomRegistry.set(selfHostedReleaseAtom, null);
    appAtomRegistry.set(selfHostedLatestReleaseAtom, null);
    return null;
  }
  const accessToken = await readSelfHostedAccessToken().catch(() => null);
  const cacheBust = DateTime.toEpochMillis(DateTime.nowUnsafe());
  const feedUrl = `${relayUrl}/releases/android-nightly.json?t=${cacheBust}`;
  const response = await fetch(feedUrl, {
    cache: "no-store",
    ...(accessToken
      ? {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      : {}),
  });
  if (!response.ok) return null;
  const release = parseSelfHostedAndroidReleaseManifest(await response.json());
  if (release === null) {
    return null;
  }
  appAtomRegistry.set(selfHostedLatestReleaseAtom, release);
  const localVersion = parseAndroidAppVersion(t3Platform().appVersion());
  if (
    !isNewerSelfHostedAndroidRelease(localVersion, {
      versionCode: release.versionCode,
      versionName: release.versionName,
    })
  ) {
    appAtomRegistry.set(selfHostedReleaseAtom, null);
    return null;
  }
  appAtomRegistry.set(selfHostedReleaseAtom, release);
  return release.versionName;
}

async function resolveAuthenticatedApkUrl(baseApkUrl: string, relayUrl: string): Promise<string> {
  let targetUrl: URL;
  let relayOrigin: string;
  try {
    targetUrl = new URL(baseApkUrl);
    relayOrigin = new URL(relayUrl).origin;
  } catch {
    return baseApkUrl;
  }
  if (targetUrl.origin !== relayOrigin) {
    return baseApkUrl;
  }
  const accessToken = await readSelfHostedAccessToken();
  if (!accessToken) {
    return baseApkUrl;
  }
  const fileName = decodeURIComponent(targetUrl.pathname.split("/").pop() ?? "");
  try {
    const tokenResponse = await fetch(`${relayUrl}/v1/releases/download-token`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fileName, ttlSeconds: 900 }),
    });
    if (tokenResponse.ok) {
      const payload = (await tokenResponse.json()) as { readonly token?: unknown };
      if (typeof payload.token === "string" && payload.token.length > 0) {
        targetUrl.searchParams.set("token", payload.token);
        return targetUrl.toString();
      }
    }
  } catch {
    // Fall back to direct URL if download-token minting is unavailable.
  }
  return baseApkUrl;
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
  const unsubscribeAccount =
    Platform.OS === "android" && IS_SELF_HOSTED_AUTH
      ? appAtomRegistry.subscribe(cloudAccountAtom, (account) => {
          if (account !== null) {
            void checkForStoreUpdateNow();
          }
        })
      : null;
  const unsubscribeAppState = onAppStateChange((state) => {
    if (state === "active") checkAfterLaunch();
  });
  return () => {
    unsubscribeAccount?.();
    unsubscribeAppState();
  };
}

export function openStorePage(): void {
  if (Platform.OS === "android" && IS_SELF_HOSTED_AUTH) {
    if (appAtomRegistry.get(storeUpdateInstallingAtom)) return;
    const relayUrl = getActiveRelayUrl().replace(/\/+$/u, "");
    const release = appAtomRegistry.get(selfHostedReleaseAtom);
    const apkUrl =
      release?.apkUrl ??
      `${relayUrl || RELAY_URL.replace(/\/+$/u, "")}/releases/t3code-nitro-nightly-latest-arm64-release.apk`;
    appAtomRegistry.set(storeUpdateInstallingAtom, true);
    void resolveAuthenticatedApkUrl(apkUrl, relayUrl)
      .then((authenticatedApkUrl) =>
        t3Platform().openURL(`t3-install-apk://${authenticatedApkUrl}`),
      )
      .catch(() => false)
      .finally(() => {
        appAtomRegistry.set(storeUpdateInstallingAtom, false);
      });
    return;
  }
  openUrl(storePageUrl(storePlatform));
}
