import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestCheck, PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import {
  checkDraftChoices,
  isFailingCheck,
  matchesCheckRepository,
  resolvePullRequestDetailChecks,
  selectedChecks,
  type CheckSource,
} from "./pullRequestChecks.ts";

const detail = (overrides: Partial<PullRequestDetail> = {}): PullRequestDetail =>
  ({
    provider: SourceControlProviderKind.make("github"),
    projectId: ProjectId.make("project-1"),
    repository: "owner/repo",
    number: 42,
    url: "https://github.com/owner/repo/pull/42",
    headSha: "abc123",
    headBranch: "feat/ci",
    baseBranch: "main",
    headRepositoryNameWithOwner: "owner/repo",
    title: "Cache the title",
    state: "open",
    checks: [],
    ...overrides,
  }) as PullRequestDetail;

const source: CheckSource = {
  environmentId: EnvironmentId.make("env-1"),
  input: {
    projectId: ProjectId.make("project-1"),
    host: "github.com",
    repository: "owner/repo",
    number: 42,
  },
};

const check = (
  name: string,
  status: PullRequestCheck["status"] = "failure",
  overrides: Partial<PullRequestCheck> = {},
): PullRequestCheck => ({
  name,
  status,
  url: `https://github.com/owner/repo/actions/runs/${name}`,
  description: null,
  ...overrides,
});

describe("resolvePullRequestDetailChecks", () => {
  it("uses fresh checks for detail counts without replacing other PR fields", () => {
    const pending = (name: string): PullRequestCheck => ({
      name,
      status: "pending",
      url: null,
      description: null,
    });
    const original = detail({ checks: [pending("build"), pending("test")] });
    const checks = [pending("build"), { ...pending("test"), status: "success" as const }];
    expect(resolvePullRequestDetailChecks(original, { state: "closed", checks }, true)).toEqual({
      ...original,
      state: "closed",
      checks,
    });
    expect(resolvePullRequestDetailChecks(original, { state: "closed", checks }, false)).toBe(
      original,
    );
    expect(resolvePullRequestDetailChecks(original, null, true)).toBe(original);
    expect(resolvePullRequestDetailChecks(null, { state: "closed", checks }, true)).toBeNull();
  });

  it("keeps newer checks when an older cached detail arrives later", () => {
    const pending: PullRequestCheck = {
      name: "build",
      status: "pending",
      url: null,
      description: null,
    };
    const cached = detail({ observedAt: 1_000, checks: [pending], workflowApprovalsRequired: 1 });
    const checks = {
      state: "open" as const,
      checks: [{ ...pending, status: "success" as const }],
      observedAt: 2_000,
      workflowApprovalsRequired: 0,
    };
    const resolved = resolvePullRequestDetailChecks(cached, checks, false);
    expect(resolved?.checks).toEqual(checks.checks);
    expect(resolved?.workflowApprovalsRequired).toBe(0);
    expect(
      resolvePullRequestDetailChecks(cached, { ...checks, workflowApprovalsRequired: 2 }, false)
        ?.workflowApprovalsRequired,
    ).toBe(2);
    expect(resolved?.observedAt).toBe(1_000);
    expect(
      resolvePullRequestDetailChecks(cached, { state: checks.state, checks: checks.checks }, true)
        ?.workflowApprovalsRequired,
    ).toBe(0);
    expect(
      resolvePullRequestDetailChecks(
        cached,
        {
          state: checks.state,
          checks: [{ ...pending, status: "action-required", placeholder: true }],
        },
        true,
      )?.workflowApprovalsRequired,
    ).toBe(1);
    const refreshed = detail({ observedAt: 3_000, checks: [pending] });
    expect(resolvePullRequestDetailChecks(refreshed, checks, true)).toBe(refreshed);
  });
});

describe("CI check selection and validation", () => {
  it("classifies only non-placeholder failure and cancelled checks as failing", () => {
    expect(isFailingCheck(check("unit", "failure"))).toBe(true);
    expect(isFailingCheck(check("unit", "cancelled"))).toBe(true);
    expect(isFailingCheck(check("unit", "failure", { placeholder: true }))).toBe(false);
    expect(isFailingCheck(check("unit", "action-required"))).toBe(false);
    expect(isFailingCheck(check("unit", "pending"))).toBe(false);
    expect(isFailingCheck(check("unit", "success"))).toBe(false);
    expect(isFailingCheck(check("unit", "skipped"))).toBe(false);
    expect(isFailingCheck(check("unit", "neutral"))).toBe(false);
  });

  it("disambiguates duplicate names case-insensitively and blocks single selection on incomplete lists", () => {
    const uniqueFail = check("lint", "failure");
    const dupFail = check("Test", "failure", { url: "https://github.com/owner/repo/runs/1" });
    const dupPass = check("test", "success", { url: "https://github.com/owner/repo/runs/2" });
    const cancelled = check("e2e", "cancelled");
    const padded = check(" build ", "failure");
    const pr = detail({ checks: [uniqueFail, dupFail, dupPass, cancelled, padded] });

    const choices = checkDraftChoices(pr, source);
    expect(choices).not.toBeNull();
    expect(choices?.one(uniqueFail)?.selection).toEqual({
      kind: "one",
      check: { name: "lint", status: "failure", url: uniqueFail.url },
    });
    expect(choices?.one(cancelled)?.selection.kind).toBe("one");
    expect(choices?.one(dupFail)).toBeNull();
    expect(choices?.one(dupPass)).toBeNull();
    expect(choices?.one(padded)).toBeNull();
    expect(choices?.one(check("x".repeat(201), "failure"))).toBeNull();

    const incompletePr = detail({
      checks: [uniqueFail, check("pending-required", "pending", { placeholder: true })],
    });
    const incompleteChoices = checkDraftChoices(incompletePr, source);
    expect(incompleteChoices?.all.selection).toEqual({ kind: "all" });
    expect(incompleteChoices?.one(uniqueFail)).toBeNull();

    expect(checkDraftChoices(detail({ state: "closed", checks: [uniqueFail] }), source)).toBeNull();
    expect(
      checkDraftChoices(detail({ checks: [check("approval", "action-required")] }), source),
    ).toBeNull();
    expect(
      checkDraftChoices(
        detail({ url: "https://gitlab.com/owner/repo/-/merge_requests/42", checks: [uniqueFail] }),
        source,
      ),
    ).toBeNull();
  });

  it("rejects stale heads, closed PRs, ambiguous rechecks, and changed check metadata", () => {
    const lint = check("lint", "failure");
    const pr = detail({ checks: [lint] });
    const choices = checkDraftChoices(pr, source)!;
    const oneLint = choices.one(lint)!;

    expect(selectedChecks(oneLint, pr, source)).toEqual([lint]);
    expect(selectedChecks(oneLint, detail({ ...pr, state: "closed" }), source)).toBe("closed");
    expect(selectedChecks(oneLint, detail({ ...pr, headSha: "def456" }), source)).toBe("stale");
    expect(selectedChecks(oneLint, detail({ ...pr, headSha: undefined }), source)).toBe("stale");
    expect(selectedChecks(oneLint, detail({ ...pr, headBranch: "feat/other" }), source)).toBe(
      "stale",
    );
    expect(
      selectedChecks(
        oneLint,
        detail({
          checks: [lint, check("LINT", "success", { url: "https://github.com/owner/repo/runs/9" })],
        }),
        source,
      ),
    ).toBe("ambiguous");
    expect(
      selectedChecks(
        oneLint,
        detail({ checks: [lint, check("extra", "pending", { placeholder: true })] }),
        source,
      ),
    ).toBe("ambiguous");
    expect(
      selectedChecks(
        oneLint,
        detail({
          checks: [check("lint", "failure", { url: "https://github.com/owner/repo/runs/new" })],
        }),
        source,
      ),
    ).toBe("stale");
    expect(
      selectedChecks(choices.all, detail({ checks: [check("lint", "success")] }), source),
    ).toBe("empty");
  });

  it("matches target repository identity against check origin host, selector, and provider", () => {
    const pr = detail({ checks: [check("lint", "failure")] });
    const intent = checkDraftChoices(pr, source)!.all;
    expect(
      matchesCheckRepository(intent, {
        canonicalKey: "github.com/owner/repo",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/Owner/Repo.git",
        },
        provider: SourceControlProviderKind.make("github"),
        owner: "Owner",
        name: "Repo",
        displayName: "owner/repo",
      }),
    ).toBe(true);
    expect(
      matchesCheckRepository(intent, {
        canonicalKey: "ghe.example.com/owner/repo",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://ghe.example.com/owner/repo.git",
        },
        provider: SourceControlProviderKind.make("github"),
        owner: "owner",
        name: "repo",
        displayName: "owner/repo",
      }),
    ).toBe(false);
    expect(matchesCheckRepository(intent, null)).toBe(false);
  });
});
