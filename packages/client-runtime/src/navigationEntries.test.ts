import { describe, expect, it } from "vite-plus/test";

import {
  resolveActiveForgeNavigationEntry,
  resolveVisibleForgeNavigationEntries,
} from "./navigationEntries.ts";

describe("forge navigation entries", () => {
  it("filters hidden and unsupported entries while preserving include", () => {
    expect(
      resolveVisibleForgeNavigationEntries({
        hiddenEntries: [],
        pullRequestsSupported: true,
        issuesSupported: true,
      }),
    ).toEqual(["pullRequests", "issues", "gitGraph"]);

    expect(
      resolveVisibleForgeNavigationEntries({
        hiddenEntries: ["issues"],
        pullRequestsSupported: false,
        issuesSupported: true,
      }),
    ).toEqual(["gitGraph"]);

    expect(
      resolveVisibleForgeNavigationEntries({
        hiddenEntries: ["issues"],
        pullRequestsSupported: true,
        issuesSupported: true,
        include: "issues",
      }),
    ).toEqual(["pullRequests", "issues", "gitGraph"]);
  });

  it("falls back to the first visible entry when the remembered entry is unavailable", () => {
    expect(resolveActiveForgeNavigationEntry("gitGraph", ["pullRequests", "gitGraph"])).toBe(
      "gitGraph",
    );
    expect(resolveActiveForgeNavigationEntry("issues", ["pullRequests", "gitGraph"])).toBe(
      "pullRequests",
    );
    expect(resolveActiveForgeNavigationEntry("pullRequests", [])).toBeNull();
  });
});
