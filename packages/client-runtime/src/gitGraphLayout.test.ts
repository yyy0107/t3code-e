import type { GitGraphCommit, GitGraphRef, GitGraphWorktree } from "@t3tools/contracts/gitGraph";
import { describe, expect, it } from "vite-plus/test";

import {
  buildGitGraphLogRefFilterInput,
  computeGitGraphLayout,
  getGitGraphLaneColor,
  GIT_GRAPH_ALL_REFS_VALUE,
  matchThreadsToCommits,
  normalizeGitGraphRefFilterSelection,
  resolveDefaultGitGraphRef,
  resolveGitGraphRefFilterState,
} from "./gitGraphLayout.ts";

function makeCommit(
  sha: string,
  parents: readonly string[],
  refs: readonly GitGraphRef[] = [],
): GitGraphCommit {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    parents: [...parents],
    subject: `Commit ${sha.slice(0, 7)}`,
    authorName: "Alice",
    authorEmail: "alice@example.com",
    authorDate: "2026-12-26T10:00:00Z",
    refs: [...refs],
  };
}

describe("computeGitGraphLayout", () => {
  it("keeps a linear history on lane 0 and marks HEAD", () => {
    const c3 = makeCommit("3333333333333333333333333333333333333333", [
      "2222222222222222222222222222222222222222",
    ]);
    const c2 = makeCommit("2222222222222222222222222222222222222222", [
      "1111111111111111111111111111111111111111",
    ]);
    const c1 = makeCommit("1111111111111111111111111111111111111111", []);

    const layout = computeGitGraphLayout({
      commits: [c3, c2, c1],
      headSha: c3.sha,
    });

    expect(layout.maxLanes).toBe(1);
    expect(layout.rows.map((row) => row.lane)).toEqual([0, 0, 0]);
    expect(layout.rows[0]?.isHead).toBe(true);
    expect(layout.rows[1]?.isHead).toBe(false);
    expect(layout.rows[2]?.outgoingEdges).toEqual([]);
  });

  it("allocates a second lane for merge commits and converges back to base", () => {
    const base = "1111111111111111111111111111111111111111";
    const mainCommit = "2222222222222222222222222222222222222222";
    const featureCommit = "3333333333333333333333333333333333333333";
    const mergeCommit = "4444444444444444444444444444444444444444";

    const layout = computeGitGraphLayout({
      commits: [
        makeCommit(mergeCommit, [mainCommit, featureCommit]),
        makeCommit(featureCommit, [base]),
        makeCommit(mainCommit, [base]),
        makeCommit(base, []),
      ],
      headSha: mergeCommit,
    });

    expect(layout.maxLanes).toBe(2);
    expect(layout.rows[0]?.isMerge).toBe(true);
    expect(layout.rows[0]?.outgoingEdges).toHaveLength(2);
    expect(layout.rows[1]?.lane).toBe(1);
    expect(layout.rows[2]?.lane).toBe(0);
    // Base commit merges both lanes back together.
    expect(layout.rows[3]?.incomingEdges.length).toBeGreaterThanOrEqual(2);
  });

  it("prepends a working-tree row linked to HEAD when requested", () => {
    const head = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const layout = computeGitGraphLayout({
      commits: [makeCommit(head, [])],
      headSha: head,
      showWorkingTreeRow: true,
    });

    expect(layout.rows).toHaveLength(2);
    expect(layout.rows[0]?.kind).toBe("working-tree");
    expect(layout.rows[0]?.outgoingEdges).toEqual([{ fromLane: 0, toLane: 0, colorIndex: 0 }]);
    expect(layout.rows[1]?.kind).toBe("commit");
    expect(layout.rows[1]?.incomingEdges).toEqual([{ fromLane: 0, toLane: 0, colorIndex: 0 }]);
  });

  it("wraps palette colors cleanly", () => {
    expect(getGitGraphLaneColor(0)).toBe(getGitGraphLaneColor(8));
  });
});

describe("matchThreadsToCommits", () => {
  it("matches threads by worktree path first and falls back to branch name", () => {
    const shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const refs: GitGraphRef[] = [
      {
        name: "main",
        fullName: "refs/heads/main",
        kind: "local",
        commitSha: shaA,
        isCurrent: true,
        isRemote: false,
        worktreePath: "/repo",
      },
      {
        name: "feat/x",
        fullName: "refs/heads/feat/x",
        kind: "local",
        commitSha: shaB,
        isCurrent: false,
        isRemote: false,
        worktreePath: "/repo-wt-x",
      },
    ];
    const worktrees: GitGraphWorktree[] = [
      {
        path: "/repo",
        branch: "main",
        headSha: shaA,
        isMain: true,
        isBare: false,
        isDetached: false,
      },
      {
        path: "/repo-wt-x",
        branch: "feat/x",
        headSha: shaB,
        isMain: false,
        isBare: false,
        isDetached: false,
      },
    ];

    const matched = matchThreadsToCommits({
      refs,
      worktrees,
      threads: [
        { id: "t1", title: "Work on X", branch: "feat/x", worktreePath: "/repo-wt-x/" },
        { id: "t2", title: "Main chat", branch: "main", worktreePath: null },
      ],
    });

    expect(matched.get(shaB)?.map((b) => b.threadId)).toEqual(["t1"]);
    expect(matched.get(shaA)?.map((b) => b.threadId)).toEqual(["t2"]);
  });
});

describe("git graph default ref resolution", () => {
  const sha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const makeRef = (name: string, kind: GitGraphRef["kind"]): GitGraphRef => ({
    name,
    fullName:
      kind === "local"
        ? `refs/heads/${name}`
        : kind === "remote"
          ? `refs/remotes/${name}`
          : `refs/tags/${name}`,
    kind,
    commitSha: sha,
    isCurrent: false,
    isRemote: kind === "remote",
    worktreePath: null,
  });

  it("prefers local main, then local master, and ignores remote/tag refs", () => {
    expect(
      resolveDefaultGitGraphRef([
        makeRef("origin/main", "remote"),
        makeRef("main", "tag"),
        makeRef("master", "local"),
        makeRef("main", "local"),
      ]),
    ).toBe("main");

    expect(
      resolveDefaultGitGraphRef([
        makeRef("origin/main", "remote"),
        makeRef("feat/x", "local"),
        makeRef("master", "local"),
      ]),
    ).toBe("master");

    expect(
      resolveDefaultGitGraphRef([
        makeRef("origin/main", "remote"),
        makeRef("origin/master", "remote"),
        makeRef("develop", "local"),
      ]),
    ).toBeNull();
  });

  it("resolves displayed filter, custom state, and RPC input across default, all-refs, and explicit selections", () => {
    const refsWithMaster = [makeRef("feat/x", "local"), makeRef("master", "local")];

    expect(buildGitGraphLogRefFilterInput(undefined)).toEqual({ defaultToLocalMain: true });
    expect(buildGitGraphLogRefFilterInput(GIT_GRAPH_ALL_REFS_VALUE)).toEqual({});
    expect(buildGitGraphLogRefFilterInput("feat/x")).toEqual({ refFilter: "feat/x" });

    expect(
      resolveGitGraphRefFilterState({ selectedRefFilter: undefined, refs: refsWithMaster }),
    ).toEqual({
      defaultRef: "master",
      displayedRefFilter: "master",
      isCustomRefFilter: false,
    });

    expect(
      resolveGitGraphRefFilterState({
        selectedRefFilter: GIT_GRAPH_ALL_REFS_VALUE,
        refs: refsWithMaster,
      }),
    ).toEqual({
      defaultRef: "master",
      displayedRefFilter: undefined,
      isCustomRefFilter: true,
    });

    expect(
      resolveGitGraphRefFilterState({ selectedRefFilter: "feat/x", refs: refsWithMaster }),
    ).toEqual({
      defaultRef: "master",
      displayedRefFilter: "feat/x",
      isCustomRefFilter: true,
    });

    expect(normalizeGitGraphRefFilterSelection("master", "master")).toBeUndefined();
    expect(normalizeGitGraphRefFilterSelection(GIT_GRAPH_ALL_REFS_VALUE, "master")).toBe(
      GIT_GRAPH_ALL_REFS_VALUE,
    );
    expect(normalizeGitGraphRefFilterSelection(GIT_GRAPH_ALL_REFS_VALUE, null)).toBeUndefined();
    expect(normalizeGitGraphRefFilterSelection("feat/x", "master")).toBe("feat/x");
  });
});
