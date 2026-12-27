import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { nextNightlyCoreVersion, nextSelfHostedNightlyRelease } from "./self-hosted-version.ts";

describe("self-hosted-version", () => {
  it("advances nightly core version by +1 patch over desktop package.json like upstream", () => {
    expect(nextNightlyCoreVersion("0.1.18")).toBe("0.1.19");
    expect(nextNightlyCoreVersion("0.1.19")).toBe("0.1.20");
    expect(nextNightlyCoreVersion("0.2.0")).toBe("0.2.1");
  });

  it("upgrades legacy 0.1.18-nightly builds to 0.1.19-nightly while keeping sequence and versionCode monotonic", () => {
    expect(
      nextSelfHostedNightlyRelease({
        desktopPackageVersion: "0.1.18",
        currentVersionName: "0.1.18-nightly.20261227.23901",
        currentVersionCode: 2026122712,
        now: DateTime.makeUnsafe("2026-12-27T05:00:00Z"),
      }),
    ).toEqual({
      coreVersion: "0.1.19",
      versionName: "0.1.19-nightly.20261227.23902",
      versionCode: 2026122713,
    });
  });

  it("rolls versionCode to the new UTC date when the day advances", () => {
    expect(
      nextSelfHostedNightlyRelease({
        desktopPackageVersion: "0.1.18",
        currentVersionName: "0.1.19-nightly.20261227.23902",
        currentVersionCode: 2026122713,
        now: DateTime.makeUnsafe("2026-12-28T01:00:00Z"),
      }),
    ).toEqual({
      coreVersion: "0.1.19",
      versionName: "0.1.19-nightly.20261228.23903",
      versionCode: 2026122801,
    });
  });
});
