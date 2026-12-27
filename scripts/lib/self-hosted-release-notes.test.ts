import { describe, expect, it } from "vite-plus/test";

import {
  extractReleaseNotesFromUpdateYaml,
  formatSelfHostedReleaseNotesMarkdown,
  injectReleaseNotesIntoUpdateYaml,
  parseSelfHostedReleaseNoteItems,
  preprocessNotesArgv,
  resolveRequiredReleaseNotes,
} from "./self-hosted-release-notes.ts";

describe("self-hosted-release-notes", () => {
  it("normalizes plain and bulleted lines into markdown bullets", () => {
    expect(formatSelfHostedReleaseNotesMarkdown("新增更新日志展示\n- 修复断线重连")).toBe(
      "- 新增更新日志展示\n- 修复断线重连",
    );
  });

  it("rejects empty release notes", () => {
    expect(() => resolveRequiredReleaseNotes({ notes: "   \n  " })).toThrow(
      /Release notes are required/,
    );
    expect(() => resolveRequiredReleaseNotes({})).toThrow(/Release notes are required/);
  });

  it("expands escaped newlines in single-line CLI --notes values", () => {
    const resolved = resolveRequiredReleaseNotes({
      notes: "移动端支持查看更新日志\\n桌面端设置页展示更新内容",
    });
    expect(resolved).toBe("- 移动端支持查看更新日志\n- 桌面端设置页展示更新内容");
    expect(parseSelfHostedReleaseNoteItems(resolved)).toEqual([
      "移动端支持查看更新日志",
      "桌面端设置页展示更新内容",
    ]);
  });

  it("rewrites --notes followed by markdown bullets so Node parseArgs accepts them", () => {
    const flags = new Set(["--notes", "--dry-run"]);
    expect(preprocessNotesArgv(["--dry-run", "--notes", "- 第一项\n- 第二项"], flags)).toEqual([
      "--dry-run",
      "--notes=- 第一项\n- 第二项",
    ]);
    expect(preprocessNotesArgv(["--notes", "--dry-run"], flags)).toEqual(["--notes", "--dry-run"]);
  });

  it("injects and replaces releaseNotes in electron-builder update YAML", () => {
    const baseYaml = [
      "version: 0.1.19-nightly.20261227.23909",
      "files:",
      "  - url: T3-Code-0.1.19-nightly.20261227.23909-arm64.zip",
      "    sha512: abc123",
      "    size: 100",
      "path: T3-Code-0.1.19-nightly.20261227.23909-arm64.zip",
      "sha512: abc123",
      "releaseDate: '2026-12-27T14:00:00.000Z'",
      "",
    ].join("\n");

    const injected = injectReleaseNotesIntoUpdateYaml(
      baseYaml,
      "- 新增更新日志展示: 桌面端与移动端均可查看\n- 修复 WebSocket 重连问题",
    );
    expect(injected).toContain("releaseNotes: |-\n  - 新增更新日志展示: 桌面端与移动端均可查看");
    expect(extractReleaseNotesFromUpdateYaml(injected)).toBe(
      "- 新增更新日志展示: 桌面端与移动端均可查看\n- 修复 WebSocket 重连问题",
    );

    const replaced = injectReleaseNotesIntoUpdateYaml(injected, "第二版变更");
    expect(replaced.match(/^releaseNotes:/gm)?.length).toBe(1);
    expect(extractReleaseNotesFromUpdateYaml(replaced)).toBe("- 第二版变更");
  });
});
