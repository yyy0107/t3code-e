import { describe, expect, it } from "vite-plus/test";

import {
  fetchSelfHostedReleaseVersion,
  findSelfHostedEnvironmentUpdate,
  isNewerSelfHostedAndroidRelease,
  parseAndroidAppVersion,
  parseSelfHostedAndroidReleaseManifest,
  parseSelfHostedFeedVersion,
  parseSelfHostedReleaseNotes,
  selfHostedReleaseFeedFiles,
} from "./selfHostedRelease.ts";

describe("selfHostedRelease", () => {
  it("selects exact platform feeds when platform os is known", () => {
    expect(selfHostedReleaseFeedFiles("nightly", { os: "darwin", arch: "arm64" })).toEqual([
      "nightly-mac.yml",
    ]);
    expect(selfHostedReleaseFeedFiles("latest", { os: "windows", arch: "x64" })).toEqual([
      "latest.yml",
    ]);
    expect(selfHostedReleaseFeedFiles("nightly", { os: "linux", arch: "arm64" })).toEqual([
      "nightly-linux-arm64.yml",
      "nightly-linux.yml",
    ]);
    expect(selfHostedReleaseFeedFiles("nightly")).toEqual([
      "nightly-mac.yml",
      "nightly.yml",
      "nightly-linux.yml",
      "nightly-linux-arm64.yml",
    ]);
  });

  it("parses electron-updater YAML versions and enforces channel matching", () => {
    expect(
      parseSelfHostedFeedVersion(
        "version: 0.1.19-nightly.20261227.23902\nfiles:\n  - url: test.zip\n",
        "nightly",
      ),
    ).toBe("0.1.19-nightly.20261227.23902");
    expect(parseSelfHostedFeedVersion("version: '0.1.19'\n", "stable")).toBe("0.1.19");
    expect(parseSelfHostedFeedVersion("version: 0.1.19-nightly.20261227.23902\n", "stable")).toBe(
      null,
    );
  });

  it("reads the authenticated self-hosted feed for the environment platform", async () => {
    const requests: Array<{ url: string; auth: string | null }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      requests.push({ url, auth: headers.get("Authorization") });
      return new Response("version: 0.1.19-nightly.20261227.23905\n", { status: 200 });
    }) as typeof fetch;

    const update = await findSelfHostedEnvironmentUpdate({
      relayUrl: "http://47.100.0.130",
      currentVersion: "0.1.18-nightly.20261227.23901",
      platform: { os: "darwin", arch: "arm64" },
      accessToken: "secret-token",
      fetchImpl,
    });

    expect(update).toBe("0.1.19-nightly.20261227.23905");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toMatch(
      /^http:\/\/47\.100\.0\.130\/releases\/nightly-mac\.yml\?t=\d+$/,
    );
    expect(requests[0]?.auth).toBe("Bearer secret-token");
  });

  it("returns null when already on the latest self-hosted build", async () => {
    const fetchImpl = (async () =>
      new Response("version: 0.1.18-nightly.20261227.23901\n", { status: 200 })) as typeof fetch;

    const update = await findSelfHostedEnvironmentUpdate({
      relayUrl: "http://47.100.0.130/releases/",
      currentVersion: "0.1.18-nightly.20261227.23901",
      platform: { os: "darwin", arch: "arm64" },
      fetchImpl,
    });

    expect(update).toBeNull();
  });

  it("reports auth-required errors when relay denies unauthenticated release feeds", async () => {
    const fetchImpl = (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch;

    await expect(
      fetchSelfHostedReleaseVersion({
        relayUrl: "http://47.100.0.130",
        channel: "nightly",
        platform: { os: "darwin", arch: "arm64" },
        fetchImpl,
      }),
    ).rejects.toMatchObject({
      _tag: "SelfHostedReleaseLookupError",
      authRequired: true,
      status: 401,
    });
  });

  it("picks the highest version across candidate feeds when platform is unknown", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/nightly-mac.yml")) {
        return new Response("version: 0.1.19-nightly.20261227.10\n", { status: 200 });
      }
      if (url.includes("/nightly.yml")) {
        return new Response("version: 0.1.19-nightly.20261227.12\n", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const version = await fetchSelfHostedReleaseVersion({
      relayUrl: "http://47.100.0.130",
      channel: "nightly",
      fetchImpl,
    });

    expect(version).toBe("0.1.19-nightly.20261227.12");
  });

  it("parses Android appVersion strings into versionName and versionCode", () => {
    expect(parseAndroidAppVersion("0.1.18-nightly.20261227.23902 (2026122713)")).toEqual({
      versionName: "0.1.18-nightly.20261227.23902",
      versionCode: 2026122713,
    });
    expect(parseAndroidAppVersion("0.1.19")).toEqual({
      versionName: "0.1.19",
      versionCode: 0,
    });
  });

  it("detects newer self-hosted Android releases on higher versionCode or newer semver at equal versionCode", () => {
    // Higher versionCode always updates
    expect(
      isNewerSelfHostedAndroidRelease(
        { versionName: "0.1.19-nightly.20261227.23902", versionCode: 2026122713 },
        { versionName: "0.1.19-nightly.20261227.23902", versionCode: 2026122714 },
      ),
    ).toBe(true);
    // Same versionCode with newer semver (e.g. 0.1.18 -> 0.1.19) still offers update
    expect(
      isNewerSelfHostedAndroidRelease(
        { versionName: "0.1.18-nightly.20261227.23902", versionCode: 2026122713 },
        { versionName: "0.1.19-nightly.20261227.23902", versionCode: 2026122713 },
      ),
    ).toBe(true);
    // Identical versionCode and versionName is up to date
    expect(
      isNewerSelfHostedAndroidRelease(
        { versionName: "0.1.19-nightly.20261227.23902", versionCode: 2026122713 },
        { versionName: "0.1.19-nightly.20261227.23902", versionCode: 2026122713 },
      ),
    ).toBe(false);
    // Lower versionCode must never be offered (Android rejects downgrade)
    expect(
      isNewerSelfHostedAndroidRelease(
        { versionName: "0.1.18-nightly.20261227.23902", versionCode: 2026122713 },
        { versionName: "0.1.19-nightly.20261227.23902", versionCode: 2026122712 },
      ),
    ).toBe(false);
  });

  it("parses self-hosted release notes from markdown strings and arrays", () => {
    expect(
      parseSelfHostedReleaseNotes(
        "## What's changed\n- 新增移动端更新日志\n* 修复桌面端重连\n1. 优化性能",
      ),
    ).toEqual(["新增移动端更新日志", "修复桌面端重连", "优化性能"]);
    expect(parseSelfHostedReleaseNotes(["- 项目一", "项目二", ""])).toEqual(["项目一", "项目二"]);
    expect(parseSelfHostedReleaseNotes(null)).toEqual([]);
  });

  it("parses android-nightly.json manifests including releaseNotes", () => {
    expect(
      parseSelfHostedAndroidReleaseManifest({
        versionCode: 2026122720,
        versionName: "0.1.19-nightly.20261227.23909",
        fileName: "t3code-nitro-nightly.apk",
        apkUrl: "http://47.100.0.130/releases/t3code-nitro-nightly-latest-arm64-release.apk",
        sizeBytes: 96_000_000,
        updatedAt: "2026-12-27T15:00:00Z",
        releaseNotes: "- 新增更新日志展示\n- 修复同步问题",
      }),
    ).toEqual({
      versionCode: 2026122720,
      versionName: "0.1.19-nightly.20261227.23909",
      fileName: "t3code-nitro-nightly.apk",
      apkUrl: "http://47.100.0.130/releases/t3code-nitro-nightly-latest-arm64-release.apk",
      sizeBytes: 96_000_000,
      updatedAt: "2026-12-27T15:00:00Z",
      releaseNotes: ["新增更新日志展示", "修复同步问题"],
    });
  });
});
