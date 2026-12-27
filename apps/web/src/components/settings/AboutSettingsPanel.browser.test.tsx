import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";

const upToDateNightly: DesktopUpdateState = {
  enabled: true,
  status: "up-to-date",
  channel: "nightly",
  currentVersion: "0.1.18-nightly.20261226.6805",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

// This build carries the Stable package version, as a custom frontend does.
it("reports the running Nightly app and displays update release notes", async () => {
  let emitUpdateState: ((state: DesktopUpdateState) => void) | undefined;
  using _bridge = stubGlobal("desktopBridge", {
    getAppBranding: () => null,
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    getRelayTelemetryEnabled: () => false,
    getUpdateState: async () => upToDateNightly,
    onUpdateState: (listener) => {
      emitUpdateState = listener;
      return () => {
        emitUpdateState = undefined;
      };
    },
  } satisfies Partial<DesktopBridge>);
  // The app decides whether it runs on desktop when its modules load.
  const { AboutSettingsPanel } = await import("./SettingsPanels");
  await using screen = await render(<AboutSettingsPanel />);

  await expect
    .element(screen.getByRole("combobox", { name: "Update track" }))
    .toHaveTextContent("Nightly");
  expect.soft(screen.container.textContent).toContain(upToDateNightly.currentVersion);
  expect.soft(screen.container.textContent).not.toContain("still runs Stable");

  emitUpdateState?.({
    ...upToDateNightly,
    status: "available",
    availableVersion: "0.1.19-nightly.20261227.23909",
    releaseNotes: [
      {
        version: "0.1.19-nightly.20261227.23909",
        items: ["Show release notes on desktop and mobile", "Fix reconnect stability"],
        totalItems: 2,
      },
    ],
  });

  await expect.element(screen.getByText("Show release notes on desktop and mobile")).toBeVisible();
  expect.soft(screen.container.textContent).toContain("Fix reconnect stability");

  emitUpdateState?.({
    ...upToDateNightly,
    currentReleaseNotes: [
      {
        version: upToDateNightly.currentVersion,
        items: ["Current release highlight"],
        totalItems: 1,
      },
    ],
  });

  await expect.element(screen.getByText("Current release highlight")).toBeVisible();
});
