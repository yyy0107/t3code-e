import type { GitGraphCommit, GitGraphRef, GitGraphWorktree } from "@t3tools/contracts/gitGraph";
import { describe, expect, it } from "vite-plus/test";

import {
  computeGitGraphLayout,
  getGitGraphLaneColor,
  matchThreadsToCommits,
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
