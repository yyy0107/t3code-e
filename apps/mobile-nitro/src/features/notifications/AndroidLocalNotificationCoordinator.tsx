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

function configureNativeDefaults(accountId: string | null, ongoingEnabled: boolean): void {
  try {
    const build = t3Platform().getAppBuild();
    const scheme = build.bundleId.endsWith(".dev") ? "t3nitro-dev" : "t3nitro";
    t3Platform().configureAndroidAgentNotifications(
      loadOrCreateDeviceId(),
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
    let lastConfiguredKey: string | null = null;

    const evaluate = () => {
      const { threads, projectTitlesByKey, liveEnvironmentIds, preferences, account } =
        appAtomRegistry.get(localNotificationInputsAtom);
      const ongoingEnabled = preferences.liveActivitiesEnabled !== false;
      const configKey = `${account?.userId ?? "local"}:${ongoingEnabled}`;
      if (configKey !== lastConfiguredKey) {
        lastConfiguredKey = configKey;
        configureNativeDefaults(account?.userId ?? null, ongoingEnabled);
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
          // Non-fatal if native notification host is unavailable.
        }
      }
    };

    const unsubscribe = appAtomRegistry.subscribe(localNotificationInputsAtom, evaluate);
    evaluate();
    return () => {
      unsubscribe();
      tracker.reset();
    };
  }, []);

  return null;
}
