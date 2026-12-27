import { deadlineStore } from "@t3tools/client-runtime/clock";
import { createForegroundReturnTracker } from "../../connection/appStateWakeups.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";
import { Platform } from "nitro-ui-core";

import { IS_SELF_HOSTED_AUTH } from "../../cloud/config.ts";
import { loadOrCreateDeviceId } from "../../connection/backgroundActivity.ts";
import { t3Platform } from "../../platform/native.ts";
import { cloudAccountAtom } from "../../state/cloud.ts";
import { environmentCatalog, environmentShell } from "../../state/environments.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { createAndroidLocalNotificationTracker } from "./androidLocalNotifications.ts";

const liveEnvironmentIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const live = new Set<EnvironmentId>();
  for (const environmentId of catalog.entries.keys()) {
    if (get(environmentShell.statusAtom(environmentId)) === "live") {
      live.add(environmentId);
    }
  }
  return live;
}).pipe(Atom.withLabel("nitro:android-local-notifications:live-environments"));

const projectTitlesByKeyAtom = Atom.make((get): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  for (const project of get(environmentProjects.projectsAtom)) {
    map.set(`${project.environmentId}:${project.id}`, project.title);
  }
  return map;
}).pipe(Atom.withLabel("nitro:android-local-notifications:project-titles"));

const localNotificationInputsAtom = Atom.make((get) => ({
  threads: get(environmentThreadShells.threadShellsAtom),
  projectTitlesByKey: get(projectTitlesByKeyAtom),
  liveEnvironmentIds: get(liveEnvironmentIdsAtom),
  preferences: get(preferencesAtom),
  account: get(cloudAccountAtom),
})).pipe(Atom.withLabel("nitro:android-local-notifications:inputs"));

function configureNativeDefaults(
  deviceId: string,
  accountId: string | null,
  ongoingEnabled: boolean,
): void {
  try {
    const build = t3Platform().getAppBuild();
    const scheme = build.bundleId.endsWith(".dev") ? "t3nitro-dev" : "t3nitro";
    t3Platform().configureAndroidAgentNotifications(
      deviceId,
      accountId ?? "local",
      scheme,
      ongoingEnabled,
    );
  } catch {
    // Non-fatal in headless tests.
  }
}

/**
 * Delivers Android device alerts and ongoing Live Updates from live environment streams on
 * self-hosted builds that do not ship Firebase/FCM push credentials.
 */
export function AndroidLocalNotificationCoordinator() {
  useEffect(() => {
    if (Platform.OS !== "android" || !IS_SELF_HOSTED_AUTH) return;

    const tracker = createAndroidLocalNotificationTracker();
    let configured: { deviceId: string; accountId: string | null; ongoing: boolean } | null = null;
    let deadline: number | null = null;
    let stopDeadline: (() => void) | undefined;
    const returned = createForegroundReturnTracker(currentAppState());

    const evaluate = () => {
      const { threads, projectTitlesByKey, liveEnvironmentIds, preferences, account } =
        appAtomRegistry.get(localNotificationInputsAtom);
      const ongoingEnabled = preferences.liveActivitiesEnabled !== false;
      const accountId = account?.userId ?? null;
      if (
        configured === null ||
        configured.accountId !== accountId ||
        configured.ongoing !== ongoingEnabled
      ) {
        try {
          const deviceId = loadOrCreateDeviceId();
          if (configured?.accountId !== accountId || configured.deviceId !== deviceId)
            tracker.reset();
          configureNativeDefaults(deviceId, accountId, ongoingEnabled);
          configured = { deviceId, accountId, ongoing: ongoingEnabled };
        } catch {
          return;
        }
      }

      const payloads = tracker.observe({
        threads,
        projectTitlesByKey,
        liveEnvironmentIds,
        notificationsOnlyWhenNeeded: preferences.notificationsOnlyWhenNeeded,
        liveActivitiesEnabled: ongoingEnabled,
        nowMs: Date.now(),
      });
      for (const payload of payloads) {
        try {
          t3Platform().deliverAndroidAgentNotification(JSON.stringify(payload));
        } catch {
          tracker.invalidateView();
        }
      }
      const next = tracker.nextDeadlineMs();
      if (deadline === next) return;
      stopDeadline?.();
      deadline = next;
      if (next !== null) {
        const store = deadlineStore(next);
        stopDeadline = store.subscribe(evaluate);
        if (store.getSnapshot()) evaluate();
      }
    };

    const stopAppState = onAppStateChange((state) => {
      if (returned(state)) evaluate();
    });
    const unsubscribe = appAtomRegistry.subscribe(localNotificationInputsAtom, evaluate);
    evaluate();
    return () => {
      unsubscribe();
      stopAppState();
      stopDeadline?.();
      tracker.reset();
    };
  }, []);

  return null;
}
