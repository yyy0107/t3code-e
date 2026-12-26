import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import { definition } from "./definition.ts";
import { giteeMediaUrl, giteeRawFileUrl } from "./giteeMedia.ts";
import { giteeReferenceAutolinks } from "./referenceAutolinks.ts";

describe("gitee shared definition", () => {
  it("parses PR URLs on gitee.com and gitee enterprise hosts", () => {
    expect(
      definition.parseChangeRequestUrl(new URL("https://gitee.com/Acme/Web/pulls/42/files")),
    ).toEqual({
      host: "gitee.com",
      repository: "acme/web",
      number: 42,
      repositoryUrl: "https://gitee.com/Acme/Web",
    });
    expect(
      definition.parseChangeRequestUrl(new URL("https://gitee.corp.test:8443/team/app/pulls/7")),
    ).toEqual({
      host: "gitee.corp.test",
      repository: "team/app",
      number: 7,
      authority: "gitee.corp.test:8443",
      repositoryUrl: "https://gitee.corp.test:8443/team/app",
    });
    expect(
      definition.parseChangeRequestUrl(new URL("https://codeberg.org/acme/web/pulls/42")),
    ).toBeNull();
  });

  it("parses alphanumeric and numeric Gitee issue URLs", () => {
    expect(
      definition.parseIssueUrl?.(new URL("https://gitee.com/Acme/Web/issues/i8abcd"), false),
    ).toEqual({
      host: "gitee.com",
      scope: "acme/web",
      key: "I8ABCD",
    });
    expect(
      definition.parseIssueUrl?.(new URL("https://gitee.com/acme/web/issues/12"), false),
    ).toEqual({
      host: "gitee.com",
      scope: "acme/web",
      key: "12",
    });
    expect(
      definition.parseIssueUrl?.(new URL("https://git.corp.test/acme/web/issues/I12AB"), true),
    ).toEqual({
      host: "git.corp.test",
      scope: "acme/web",
      key: "I12AB",
    });
    expect(
      definition.parseIssueUrl?.(new URL("https://example.com/acme/web/issues/I12AB"), false),
    ).toBeNull();
  });

  it("parses commit and repository page URLs", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(
      definition.parseCommitUrl?.(new URL(`https://gitee.com/Acme/Web/commit/${sha}`), false),
    ).toEqual({
      host: "gitee.com",
      repository: "acme/web",
      sha,
    });
    expect(
      definition.repositoryUrlFromPage?.(
        new URL("https://gitee.com/Acme/Web/tree/master/src"),
        false,
      ),
    ).toBe("https://gitee.com/Acme/Web");
  });

  it("recognizes gitee.com and enterprise remotes", () => {
    expect(
      definition.recognizeRemote({
        remoteUrl: "git@gitee.com:Acme/Web.git",
        host: "gitee.com",
        hostname: "gitee.com",
      }),
    ).toEqual({
      kind: SourceControlProviderKind.make("gitee"),
      name: "Gitee",
      baseUrl: "https://gitee.com",
    });
    expect(
      definition.recognizeRemote({
        remoteUrl: "https://gitee.corp.test/team/app.git",
        host: "gitee.corp.test",
        hostname: "gitee.corp.test",
      }),
    ).toEqual({
      kind: SourceControlProviderKind.make("gitee"),
      name: "Gitee Enterprise",
      baseUrl: "https://gitee.corp.test",
    });
    expect(
      definition.recognizeRemote({
        remoteUrl: "git@github.com:acme/web.git",
        host: "github.com",
        hostname: "github.com",
      }),
    ).toBeNull();
  });

  it("autolinks PRs, alphanumeric issues, SHAs, and mentions", () => {
    const links = giteeReferenceAutolinks(
      "See !12, other/repo!34, #I8ABCD, #9, abcdef1, and @alice (ignore 1234567).",
      "https://gitee.com/acme/web",
    );
    expect(links.map((entry) => [entry.text, entry.kind, entry.url])).toEqual([
      ["!12", "reference", "https://gitee.com/acme/web/pulls/12"],
      ["other/repo!34", "reference", "https://gitee.com/other/repo/pulls/34"],
      ["#I8ABCD", "reference", "https://gitee.com/acme/web/issues/I8ABCD"],
      ["#9", "reference", "https://gitee.com/acme/web/issues/9"],
      ["abcdef1", "commit", "https://gitee.com/acme/web/commit/abcdef1"],
      ["@alice", "mention", "https://gitee.com/alice"],
    ]);
  });

  it("claims raw and blob media URLs on Gitee hosts", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(giteeMediaUrl(new URL(`https://gitee.com/acme/web/blob/${sha}/docs/shot.png`))).toEqual({
      fetchUrl: `https://gitee.com/acme/web/raw/${sha}/docs/shot.png`,
      fileName: "shot.png",
      immutable: true,
    });
    expect(
      giteeRawFileUrl({
        repositoryUrl: "https://gitee.com/acme/web",
        sha,
        path: "docs/my shot.png",
      }),
    ).toBe(`https://gitee.com/acme/web/raw/${sha}/docs/my%20shot.png`);
  });
});
