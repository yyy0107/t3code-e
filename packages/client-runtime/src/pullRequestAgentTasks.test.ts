import { EnvironmentId, IsoDateTime, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  type ComposerContextRecord,
} from "@t3tools/contracts/composerContext";
import type { PullRequestCheck, PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  appendPullRequestAgentPrompt,
  buildCheckDraft,
  checkDraftForThread,
  mergeCheckPrompt,
  prepareCheckDraft,
  pullRequestAgentPrompt,
  pullRequestAgentThread,
  pullRequestComposerContext,
  pullRequestMetadata,
} from "./pullRequestAgentTasks.ts";
import { checkDraftChoices, type CheckSource } from "./pullRequestChecks.ts";
import { sourceControlClients } from "./sourceControlClients.ts";

const GITHUB = sourceControlClients.get("github").changeRequest;

describe("PR agent tasks", () => {
  it("continues a single linked thread, but keeps an explicit new-thread choice separate", () => {
    const thread = {
      id: ThreadId.make("thread-one"),
      projectId: ProjectId.make("project-one"),
      title: "Existing work",
      archivedAt: null,
    };
    expect(pullRequestAgentThread([thread])).toBe(thread);
    expect(pullRequestAgentThread([thread], "new")).toBeUndefined();
    expect(pullRequestAgentThread([thread], "missing")).toBeUndefined();
    expect(pullRequestAgentThread([])).toBeUndefined();
    const archived = {
      ...thread,
      id: ThreadId.make("thread-two"),
      archivedAt: IsoDateTime.make("2026-10-09T10:00:00.000Z"),
    };
    expect(pullRequestAgentThread([thread, archived])).toBeUndefined();
    expect(pullRequestAgentThread([archived])).toBeUndefined();
    const settled = { ...thread, settled: true };
    expect(pullRequestAgentThread([settled])).toBeUndefined();
    expect(pullRequestAgentThread([settled], settled.id)).toBe(settled);
    expect(pullRequestAgentThread([thread, { ...settled, id: archived.id }])).toBeUndefined();
    expect(pullRequestAgentThread([thread, archived], archived.id)).toBe(archived);
  });
  it("replaces the helper's own text when switching tasks, keeping user edits", () => {
    const first = appendPullRequestAgentPrompt("My question", "explain", GITHUB);
    const next = appendPullRequestAgentPrompt(
      first,
      "feedback",
      GITHUB,
      pullRequestAgentPrompt("explain", GITHUB),
    );
    expect(next).toBe(`My question\n\n${pullRequestAgentPrompt("feedback", GITHUB)}`);
    expect(
      appendPullRequestAgentPrompt(next, "ask", GITHUB, pullRequestAgentPrompt("feedback", GITHUB)),
    ).toBe("My question");
    const edited = `${first} with my own edit`;
    expect(
      appendPullRequestAgentPrompt(
        edited,
        "ask",
        GITHUB,
        pullRequestAgentPrompt("explain", GITHUB),
      ),
    ).toBe(edited);
  });
  it("names the change request with its host's term", () => {
    expect(pullRequestAgentPrompt("conflicts", GITHUB)).toContain(
      "Resolve this pull request's conflicts with its base branch. First confirm this thread is on the PR's branch; if it isn't, prepare the PR in its own worktree.",
    );
    expect(
      pullRequestAgentPrompt("conflicts", sourceControlClients.get("gitlab").changeRequest),
    ).toContain(
      "Resolve this merge request's conflicts with its base branch. First confirm this thread is on the MR's branch; if it isn't, prepare the MR in its own worktree.",
    );
  });
});

const CHECK_SOURCE: CheckSource = {
  environmentId: EnvironmentId.make("env-1"),
  input: {
    projectId: ProjectId.make("project-1"),
    host: "github.com",
    repository: "owner/repo",
    number: 7,
  },
};

const makePr = (overrides: Partial<PullRequestDetail> = {}): PullRequestDetail =>
  ({
    provider: SourceControlProviderKind.make("github"),
    projectId: ProjectId.make("project-1"),
    repository: "owner/repo",
    number: 7,
    title: "Fix pipeline",
    url: "https://github.com/owner/repo/pull/7",
    headSha: "deadbeef",
    headBranch: "fix/ci",
    baseBranch: "main",
    headRepositoryNameWithOwner: "owner/repo",
    state: "open",
    isDraft: false,
    checks: [],
    ...overrides,
  }) as PullRequestDetail;

const makeCheck = (
  name: string,
  status: PullRequestCheck["status"] = "failure",
  overrides: Partial<PullRequestCheck> = {},
): PullRequestCheck => ({
  name,
  status,
  url: `https://github.com/owner/repo/runs/${name}`,
  description: null,
  ...overrides,
});

describe("CI fix draft builder and merging", () => {
  it("caps all-checks payloads at 5, records omitted count, and encodes untrusted characters reversibly", () => {
    const trickyName = "ci/$cmd @user /slash `tick` <tag> t3-context:1 \u202e\u2028";
    const checks = [
      makeCheck(trickyName, "failure"),
      makeCheck("unit", "cancelled"),
      makeCheck("e2e", "failure"),
      makeCheck("typecheck", "failure"),
      makeCheck("lint", "failure"),
      makeCheck("smoke", "failure"),
    ];
    const pr = makePr({ checks });
    const intent = checkDraftChoices(pr, CHECK_SOURCE)!.all;
    const draft = buildCheckDraft(intent, pr, CHECK_SOURCE);

    expect(draft.kind).toBe("ready");
    if (draft.kind !== "ready") return;
    expect(draft.omitted).toBe(1);
    expect(draft.prompt.length).toBeLessThanOrEqual(4096);
    const jsonLine = draft.prompt.split("\n").at(-1)!;
    expect(jsonLine).not.toMatch(/[$@/`<>\u202e\u2028]/u);
    expect(jsonLine).toContain("t3-context\\u003a1");
    const payload = JSON.parse(jsonLine) as {
      repository: string;
      number: number;
      observedHeadSha: string;
      scope: string;
      checks: Array<{ name: string; status: string }>;
      total: number;
      omitted: number;
    };
    expect(payload.repository).toBe("owner/repo");
    expect(payload.number).toBe(7);
    expect(payload.observedHeadSha).toBe("deadbeef");
    expect(payload.scope).toBe("all");
    expect(payload.total).toBe(6);
    expect(payload.omitted).toBe(1);
    expect(payload.checks.map((entry) => entry.name)).toEqual([
      trickyName,
      "unit",
      "e2e",
      "typecheck",
      "lint",
    ]);
  });

  it("marks missing headSha as diagnose-only and enforces name truncation rules by scope", () => {
    const longName = "a".repeat(220);
    const pr = makePr({ headSha: undefined, checks: [makeCheck(longName, "failure")] });
    const intent = checkDraftChoices(pr, CHECK_SOURCE)!.all;
    const draft = buildCheckDraft(intent, pr, CHECK_SOURCE);
    expect(draft.kind).toBe("ready");
    if (draft.kind !== "ready") return;
    expect(draft.prompt).toContain("No head was observed. Diagnose only and do not edit.");
    const payload = JSON.parse(draft.prompt.split("\n").at(-1)!) as {
      checks: Array<{ name: string; truncated?: boolean }>;
    };
    expect(payload.checks[0]?.name.length).toBe(200);
    expect(payload.checks[0]?.truncated).toBe(true);

    const directOne = {
      task: "checks" as const,
      origin: intent.origin,
      selection: {
        kind: "one" as const,
        check: { name: longName, status: "failure" as const, url: pr.checks[0]!.url },
      },
    };
    expect(buildCheckDraft(directOne, pr, CHECK_SOURCE)).toEqual({
      kind: "unavailable",
      reason: "over-limit",
    });
  });

  it("validates linked thread availability and checkout permission in checkDraftForThread", () => {
    const pr = makePr({ checks: [makeCheck("lint", "failure")] });
    const intent = checkDraftChoices(pr, CHECK_SOURCE)!.all;
    const active = {
      id: ThreadId.make("thread-1"),
      projectId: ProjectId.make("project-1"),
      title: "Active",
      archivedAt: null,
    };
    const archived = {
      ...active,
      id: ThreadId.make("thread-2"),
      archivedAt: IsoDateTime.make("2026-10-09T10:00:00.000Z"),
    };
    const current = {
      source: CHECK_SOURCE,
      pr,
      threads: [active, archived],
      canCheck: true,
      canCheckout: false,
    };

    expect(checkDraftForThread(intent, current, active).kind).toBe("ready");
    expect(checkDraftForThread(intent, current, archived)).toEqual({
      kind: "unavailable",
      reason: "stale",
    });
    expect(checkDraftForThread(intent, current, undefined)).toEqual({
      kind: "unavailable",
      reason: "stale",
    });
    expect(checkDraftForThread(intent, { ...current, canCheckout: true }, undefined).kind).toBe(
      "ready",
    );
  });

  it("preserves user text, whitespace, and attachments while deduplicating PR chips and respecting limits", () => {
    const pr = makePr({ checks: [makeCheck("lint", "failure"), makeCheck("test", "failure")] });
    const choices = checkDraftChoices(pr, CHECK_SOURCE)!;
    const draftA = buildCheckDraft(choices.one(pr.checks[0]!)!, pr, CHECK_SOURCE);
    const draftB = buildCheckDraft(choices.one(pr.checks[1]!)!, pr, CHECK_SOURCE);
    expect(draftA.kind).toBe("ready");
    expect(draftB.kind).toBe("ready");
    if (draftA.kind !== "ready" || draftB.kind !== "ready") return;

    expect(mergeCheckPrompt("Keep trailing space   ", draftA.prompt)).toBe(
      `Keep trailing space   \n\n${draftA.prompt}`,
    );
    expect(
      mergeCheckPrompt(`Keep trailing space   \n\n${draftA.prompt}`, draftA.prompt, draftA.prompt),
    ).toBe(`Keep trailing space   \n\n${draftA.prompt}`);
    expect(
      mergeCheckPrompt(
        `Keep trailing space   \n\n${draftA.prompt} edited`,
        draftB.prompt,
        draftA.prompt,
      ),
    ).toBe(`Keep trailing space   \n\n${draftA.prompt} edited\n\n${draftB.prompt}`);

    const context = pullRequestComposerContext(pullRequestMetadata(pr), "ctx-1");
    const target = ["env-1", "project-1", "thread-1"];
    const first = prepareCheckDraft({
      draft: draftA,
      target,
      text: "My note  ",
      records: [],
      context,
    });
    expect(first).not.toBeNull();
    if (!first) return;
    expect(first.addContext).toBe(true);
    expect(first.text).toBe(
      `My note  \n\n${formatComposerContextReference(context)}\n\n${draftA.prompt}`,
    );
    first.remember();

    const second = prepareCheckDraft({
      draft: draftB,
      target,
      text: first.text,
      records: first.records,
      context: pullRequestComposerContext(pullRequestMetadata(pr), "ctx-2"),
    });
    expect(second).not.toBeNull();
    if (!second) return;
    expect(second.addContext).toBe(false);
    expect(second.records).toHaveLength(1);
    expect(second.text).toBe(
      `My note  \n\n${formatComposerContextReference(context)}\n\n${draftB.prompt}`,
    );

    // Full context records succeed when the PR chip is already attached, and fail when it is not.
    const filler: ComposerContextRecord[] = Array.from(
      { length: COMPOSER_CONTEXT_MAX_RECORDS - 1 },
      (_, index) =>
        pullRequestComposerContext(
          pullRequestMetadata(
            makePr({
              number: index + 100,
              url: `https://github.com/owner/repo/pull/${index + 100}`,
            }),
          ),
          `other-${index}`,
        ),
    );
    expect(
      prepareCheckDraft({
        draft: draftA,
        target: ["env-1", "project-1", "full-with-pr"],
        text: formatComposerContextReference(context),
        records: [...filler, context],
        context: pullRequestComposerContext(pullRequestMetadata(pr), "ctx-3"),
      })?.addContext,
    ).toBe(false);
    expect(
      prepareCheckDraft({
        draft: draftA,
        target: ["env-1", "project-1", "full-without-pr"],
        text: "",
        records: [...filler, filler[0]!],
        context,
      }),
    ).toBeNull();
    expect(
      prepareCheckDraft({
        draft: draftA,
        target: ["env-1", "project-1", "too-long"],
        text: "x".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS),
        records: [],
        context,
      }),
    ).toBeNull();

    // Nitro mode keeps pending review comments out of inline draft text while counting them in limits.
    const nitro = prepareCheckDraft({
      draft: draftA,
      target: ["env-1", "nitro-thread"],
      text: "Existing note",
      records: [],
      context,
      pending: [],
      reserved: 1,
    });
    expect(nitro?.addContext).toBe(true);
    expect(nitro?.text).toBe(`Existing note\n\n${draftA.prompt}`);
  });
});
