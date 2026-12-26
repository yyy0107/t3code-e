import { describe, expect, it } from "@effect/vitest";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  GitGraphDirtyWorkingTreeError,
  type GitGraphCommit,
  type GitGraphLogResult,
  type GitGraphRef,
} from "@t3tools/contracts/gitGraph";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  buildBranchFilterOptions,
  buildGitGraphProjectOptions,
  gitGraphCommandError,
  mergeGitGraphCommits,
  pickCommitCheckoutTargets,
  resolveGitGraphProject,
  worktreeDisplayLabel,
} from "./gitGraphModel.ts";

function makeProject(
  environmentId: string,
  id: string,
  title: string,
  workspaceRoot: string,
  archivedAt: string | null = null,
): EnvironmentProject {
  return {
    environmentId: EnvironmentId.make(environmentId),
    id: ProjectId.make(id),
    title,
    workspaceRoot,
    archivedAt,
  } as unknown as EnvironmentProject;
}

function makeCommit(sha: string, subject: string): GitGraphCommit {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    parents: [],
    subject,
    authorName: "Dev",
    authorEmail: "dev@example.com",
    authorDate: "2026-01-01T00:00:00Z",
    refs: [],
  };
}

describe("gitGraphModel", () => {
  it("groups active non-archived projects by environment and resolves defaults", () => {
    const options = buildGitGraphProjectOptions({
      environments: [
        { environmentId: EnvironmentId.make("env-1"), label: "MacBook", connected: false },
        { environmentId: EnvironmentId.make("env-2"), label: "Server", connected: true },
      ],
      projects: [
        makeProject("env-1", "p-b", "Beta", "/repo/beta"),
        makeProject("env-1", "p-a", "Alpha", "/repo/alpha"),
        makeProject("env-1", "p-arch", "Archived", "/repo/arch", "2026-01-01T00:00:00Z"),
        makeProject("env-2", "p-c", "Core", "/repo/core"),
      ],
    });

    expect(options.map((o) => `${o.environmentLabel}:${o.title}`)).toEqual([
      "MacBook:Alpha",
      "MacBook:Beta",
      "Server:Core",
    ]);

    expect(
      resolveGitGraphProject({
        options,
        selectedKey: null,
        activeProject: null,
        lastProject: null,
      })?.title,
    ).toBe("Core");

    expect(
      resolveGitGraphProject({
        options,
        selectedKey: null,
        activeProject: {
          environmentId: EnvironmentId.make("env-1"),
          projectId: ProjectId.make("p-a"),
        },
        lastProject: null,
      })?.title,
    ).toBe("Alpha");
  });

  it("merges paginated commits without duplicates", () => {
    const c1 = makeCommit("1111111aaaaaaa", "first");
    const c2 = makeCommit("2222222bbbbbbb", "second");
    const c3 = makeCommit("3333333ccccccc", "third");
    const page1 = { commits: [c1, c2] } as unknown as GitGraphLogResult;
    const page2 = { commits: [c2, c3] } as unknown as GitGraphLogResult;

    expect(mergeGitGraphCommits([page1, page2]).map((c) => c.sha)).toEqual([
      c1.sha,
      c2.sha,
      c3.sha,
    ]);
  });

  it("filters checkoutable branch refs excluding the active local branch", () => {
    const refs: ReadonlyArray<GitGraphRef> = [
      {
        name: "main",
        fullName: "refs/heads/main",
        kind: "local",
        commitSha: "1111111",
        isCurrent: true,
        isRemote: false,
        worktreePath: null,
      },
      {
        name: "feat/graph",
        fullName: "refs/heads/feat/graph",
        kind: "local",
        commitSha: "1111111",
        isCurrent: false,
        isRemote: false,
        worktreePath: null,
      },
      {
        name: "origin/feat/graph",
        fullName: "refs/remotes/origin/feat/graph",
        kind: "remote",
        commitSha: "1111111",
        isCurrent: false,
        isRemote: true,
        remoteName: "origin",
        worktreePath: null,
      },
      {
        name: "v1.0.0",
        fullName: "refs/tags/v1.0.0",
        kind: "tag",
        commitSha: "1111111",
        isCurrent: false,
        isRemote: false,
        worktreePath: null,
      },
    ];

    expect(pickCommitCheckoutTargets(refs)).toEqual([
      { refName: "feat/graph", label: "feat/graph", isRemote: false },
      {
        refName: "origin/feat/graph",
        label: "origin/feat/graph",
        isRemote: true,
        remoteName: "origin",
      },
    ]);

    expect(buildBranchFilterOptions({ refs, includeRemotes: false }).map((b) => b.label)).toEqual([
      "feat/graph",
      "main",
    ]);
    expect(buildBranchFilterOptions({ refs, includeRemotes: true }).map((b) => b.label)).toEqual([
      "feat/graph",
      "main",
      "origin/feat/graph",
    ]);
  });

  it("formats dirty working tree errors distinctly", () => {
    const dirtyError = new GitGraphDirtyWorkingTreeError({ cwd: "/repo", dirtyFileCount: 3 });
    const failure = AsyncResult.failure(Cause.fail(dirtyError));
    const parsed = gitGraphCommandError(failure);
    expect(parsed?.isDirtyWorkingTree).toBe(true);
    expect(parsed?.message).toContain("3 uncommitted changes");
  });

  it("formats worktree labels cleanly", () => {
    expect(
      worktreeDisplayLabel({
        path: "/repos/app",
        branch: "main",
        headSha: "1111111",
        isMain: true,
        isBare: false,
        isDetached: false,
      }),
    ).toBe("main (main)");

    expect(
      worktreeDisplayLabel({
        path: "/repos/wt-feat",
        branch: "feat/x",
        headSha: "2222222",
        isMain: false,
        isBare: false,
        isDetached: false,
      }),
    ).toBe("feat/x · wt-feat");
  });
});
