import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import type { M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  presentThreadShell,
  scopeProject,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "./models.ts";
import { v2Project, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  buildProjectSiblingWorktrees,
  buildWorktreesOverview,
  makeWorktreesOverviewCheckoutKey,
  makeWorktreesOverviewProjectKey,
  normalizeCheckoutPath,
  type WorktreesOverviewDiskWorktree,
} from "./worktreesOverview.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function makeProject(
  id: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly title?: string;
    readonly workspaceRoot?: string;
    readonly archivedAt?: string | null;
  } = {},
): EnvironmentProject {
  return scopeProject(options.environmentId ?? envA, {
    ...v2Project,
    id: ProjectId.make(id),
    title: options.title ?? id,
    workspaceRoot: options.workspaceRoot ?? `/workspace/${id}`,
    ...(options.archivedAt !== undefined ? { archivedAt: options.archivedAt } : {}),
  });
}

function makeThread(
  id: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly projectId?: string;
    readonly title?: string;
    readonly branch?: string | null;
    readonly worktreePath?: string | null;
    readonly updatedAt?: string;
    readonly source?: Partial<OrchestrationV2ThreadShell>;
    readonly overrides?: Partial<EnvironmentThreadShell>;
  } = {},
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const environmentId = options.environmentId ?? envA;
  const updatedAt = options.updatedAt
    ? DateTime.makeUnsafe(options.updatedAt)
    : v2ThreadShell.updatedAt;
  const raw: OrchestrationV2ThreadShell = {
    ...v2ThreadShell,
    id: threadId,
    projectId: ProjectId.make(options.projectId ?? "proj-a"),
    title: options.title ?? id,
    branch: options.branch ?? null,
    worktreePath: options.worktreePath ?? null,
    lineage: {
      rootThreadId: threadId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    updatedAt,
    ...options.source,
  };
  return {
    ...presentThreadShell(environmentId, raw),
    ...options.overrides,
  };
}

function makeSubagent(
  id: string,
  parentId: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly projectId?: string;
    readonly rootId?: string;
    readonly title?: string;
    readonly branch?: string | null;
    readonly worktreePath?: string | null;
    readonly updatedAt?: string;
    readonly source?: Partial<OrchestrationV2ThreadShell>;
    readonly overrides?: Partial<EnvironmentThreadShell>;
  } = {},
): EnvironmentThreadShell {
  return makeThread(id, {
    ...options,
    source: {
      creationSource: "mcp",
      lineage: {
        rootThreadId: ThreadId.make(options.rootId ?? parentId),
        parentThreadId: ThreadId.make(parentId),
        relationshipToParent: "subagent",
      },
      ...options.source,
    },
  });
}

function runningSource(runId = "run-1", updatedAt?: string): Partial<OrchestrationV2ThreadShell> {
  return {
    status: "running",
    activityRunStatus: "running",
    latestRunId: RunId.make(runId),
    activeRunId: RunId.make(runId),
    ...(updatedAt ? { updatedAt: DateTime.makeUnsafe(updatedAt) } : {}),
  };
}

describe("normalizeCheckoutPath", () => {
  it("normalizes trailing slashes, duplicate separators, Windows paths, and UNC roots", () => {
    expect(normalizeCheckoutPath("/workspace/repo/")).toBe("/workspace/repo");
    expect(normalizeCheckoutPath("/workspace//repo///")).toBe("/workspace/repo");
    expect(normalizeCheckoutPath("/")).toBe("/");
    expect(normalizeCheckoutPath("C:\\Users\\Dev\\Repo\\")).toBe("c:/Users/Dev/Repo");
    expect(normalizeCheckoutPath("c:/Users/Dev/Repo")).toBe("c:/Users/Dev/Repo");
    expect(normalizeCheckoutPath("C:\\")).toBe("c:/");
    expect(normalizeCheckoutPath("C:/")).toBe("c:/");
    expect(normalizeCheckoutPath("\\\\server\\share\\repo\\")).toBe("//server/share/repo");
    // POSIX backslashes and meaningful whitespace are preserved.
    expect(normalizeCheckoutPath("/workspace/repo/feature\\api/")).toBe(
      "/workspace/repo/feature\\api",
    );
    expect(normalizeCheckoutPath("/workspace/repo/feature/api/")).not.toBe(
      normalizeCheckoutPath("/workspace/repo/feature\\api/"),
    );
    expect(normalizeCheckoutPath("/workspace/repo/ dir /")).toBe("/workspace/repo/ dir ");
  });
});

describe("buildWorktreesOverview", () => {
  it("groups Local and linked worktrees, includes idle disk worktrees, and deduplicates PRs", () => {
    const project = makeProject("proj-a", {
      title: "Alpha",
      workspaceRoot: "/workspace/alpha",
    });
    const projectKey = makeWorktreesOverviewProjectKey(envA, project.id);

    const diskWorktrees: WorktreesOverviewDiskWorktree[] = [
      {
        path: "/workspace/alpha",
        branch: "main",
        headSha: "aaa111",
        isMain: true,
        isBare: false,
        isDetached: false,
      },
      {
        path: "/workspace/alpha/.worktrees/feat-auth",
        branch: "feat/auth",
        headSha: "bbb222",
        isMain: false,
        isBare: false,
        isDetached: false,
      },
      {
        path: "/workspace/alpha/.worktrees/old-cleanup",
        branch: "chore/old",
        headSha: "ccc333",
        isMain: false,
        isBare: false,
        isDetached: false,
      },
      {
        path: "/workspace/alpha/.git/bare",
        branch: null,
        isMain: false,
        isBare: true,
        isDetached: false,
      },
    ];

    const localThread = makeThread("t-local", {
      title: "Main work",
      branch: "stale-branch",
      worktreePath: null,
      source: runningSource("run-local"),
    });
    const wtThread = makeThread("t-wt", {
      title: "Auth flow",
      branch: "feat/auth",
      worktreePath: "/workspace/alpha/.worktrees/feat-auth/",
      overrides: {
        linkedPullRequest: {
          projectId: project.id,
          repository: "acme/alpha",
          number: 42,
          url: "https://github.com/acme/alpha/pull/42",
        },
        branchPullRequest: {
          projectId: project.id,
          repository: "acme/alpha",
          number: 42,
          url: "https://github.com/acme/alpha/pull/42",
        },
      },
    });
    const missingDiskThread = makeThread("t-ghost", {
      title: "Stale checkout",
      branch: "feat/ghost",
      worktreePath: "/workspace/alpha/.worktrees/deleted-wt",
    });

    const result = buildWorktreesOverview({
      projects: [project],
      threads: [localThread, wtThread, missingDiskThread],
      diskWorktreesByProject: new Map([[projectKey, diskWorktrees]]),
    });

    expect(result.groups).toHaveLength(1);
    const group = result.groups[0]!;
    expect(group.checkouts.map((c) => c.displayName)).toEqual([
      "Local",
      "deleted-wt",
      "feat-auth",
      "old-cleanup",
    ]);

    const local = group.checkouts[0]!;
    expect(local.isMain).toBe(true);
    expect(local.branch).toBe("main");
    expect(local.headSha).toBe("aaa111");
    expect(local.existsOnDisk).toBe(true);
    expect(local.runningAgentCount).toBe(1);
    expect(local.canSafelyRemove).toBe(false);

    const featAuth = group.checkouts.find((c) => c.displayName === "feat-auth")!;
    expect(featAuth.isMain).toBe(false);
    expect(featAuth.existsOnDisk).toBe(true);
    expect(featAuth.isIdleWorktree).toBe(false);
    expect(featAuth.boundThreadCount).toBe(1);
    expect(featAuth.canSafelyRemove).toBe(false);
    expect(featAuth.linkedPullRequests).toHaveLength(1);
    expect(featAuth.linkedPullRequests[0]?.number).toBe(42);

    const idleWt = group.checkouts.find((c) => c.displayName === "old-cleanup")!;
    expect(idleWt.isMain).toBe(false);
    expect(idleWt.activeAgentCount).toBe(0);
    expect(idleWt.isIdleWorktree).toBe(true);
    expect(idleWt.canSafelyRemove).toBe(true);

    const ghostWt = group.checkouts.find((c) => c.displayName === "deleted-wt")!;
    expect(ghostWt.existsOnDisk).toBe(false);
    expect(ghostWt.branch).toBe("feat/ghost");
    expect(ghostWt.canSafelyRemove).toBe(false);

    expect(result.summary).toEqual({
      totalProjects: 1,
      visibleProjects: 1,
      totalWorktrees: 4,
      linkedWorktrees: 3,
      idleWorktrees: 1,
      runningAgents: 1,
      attentionAgents: 0,
      contentionCheckouts: 0,
    });
  });

  it("nests shared-directory subagents under their parent and places isolated-worktree subagents in their own checkout with originParent", () => {
    const projectA = makeProject("proj-a", {
      environmentId: envA,
      title: "Alpha",
      workspaceRoot: "/workspace/alpha",
    });
    const projectB = makeProject("proj-b", {
      environmentId: envB,
      title: "Remote Alpha",
      workspaceRoot: "/remote/alpha",
    });

    const parent = makeThread("parent", {
      environmentId: envA,
      projectId: "proj-a",
      title: "Coordinator",
      branch: "main",
      worktreePath: null,
      source: runningSource("run-p"),
    });
    const sharedChild = makeSubagent("shared-sub", "parent", {
      environmentId: envA,
      projectId: "proj-a",
      title: "Shared Subagent",
      worktreePath: "/workspace/alpha/",
      source: runningSource("run-s1"),
    });
    const nestedGrandchild = makeSubagent("shared-grand", "shared-sub", {
      environmentId: envA,
      projectId: "proj-a",
      rootId: "parent",
      title: "Grandchild",
      worktreePath: null,
    });
    const isolatedChild = makeSubagent("isolated-sub", "parent", {
      environmentId: envA,
      projectId: "proj-a",
      title: "Isolated Subagent",
      branch: "feat/isolated",
      worktreePath: "/workspace/alpha/.worktrees/wt-iso",
      source: runningSource("run-iso"),
    });
    const isolatedSharedChild = makeSubagent("iso-helper", "isolated-sub", {
      environmentId: envA,
      projectId: "proj-a",
      rootId: "parent",
      title: "Isolated Helper",
      worktreePath: "/workspace/alpha/.worktrees/wt-iso",
    });
    const crossEnvDelegated = makeThread("remote-sub", {
      environmentId: envB,
      projectId: "proj-b",
      title: "Remote Delegate",
      branch: "feat/remote",
      worktreePath: "/remote/alpha/.worktrees/wt-remote",
      source: {
        ...runningSource("run-remote"),
        delegatedFrom: {
          environmentId: envA,
          threadId: parent.id,
          title: "Coordinator",
        },
      },
    });
    const pureSideChat = makeThread("side-chat", {
      environmentId: envA,
      projectId: "proj-a",
      title: "Quick question",
      source: {
        lineage: {
          rootThreadId: parent.id,
          parentThreadId: parent.id,
          relationshipToParent: "fork",
          sideChat: true,
        },
      },
    });

    const result = buildWorktreesOverview({
      projects: [projectA, projectB],
      threads: [
        parent,
        sharedChild,
        nestedGrandchild,
        isolatedChild,
        isolatedSharedChild,
        crossEnvDelegated,
        pureSideChat,
      ],
    });

    const groupA = result.groups.find((g) => g.environmentId === envA)!;
    const localA = groupA.checkouts.find((c) => c.isMain)!;
    expect(localA.activeAgents).toHaveLength(1);
    expect(localA.activeAgents[0]!.thread.id).toBe(parent.id);
    expect(localA.activeAgents[0]!.originParent).toBeNull();
    expect(localA.activeAgents[0]!.sharedChildren.map((c) => c.thread.id)).toEqual([
      sharedChild.id,
    ]);
    expect(
      localA.activeAgents[0]!.sharedChildren[0]!.sharedChildren.map((c) => c.thread.id),
    ).toEqual([nestedGrandchild.id]);
    expect(localA.activeAgentCount).toBe(3);
    expect(localA.runningAgentCount).toBe(2);
    expect(localA.contentionLevel).toBe("running");

    const isoCheckout = groupA.checkouts.find((c) => c.displayName === "wt-iso")!;
    expect(isoCheckout.activeAgents).toHaveLength(1);
    expect(isoCheckout.activeAgents[0]!.thread.id).toBe(isolatedChild.id);
    expect(isoCheckout.activeAgents[0]!.originParent).toEqual({
      environmentId: envA,
      threadId: parent.id,
      title: "Coordinator",
      branch: "main",
      worktreePath: null,
    });
    expect(isoCheckout.activeAgents[0]!.sharedChildren.map((c) => c.thread.id)).toEqual([
      isolatedSharedChild.id,
    ]);
    expect(isoCheckout.runningAgentCount).toBe(1);
    expect(isoCheckout.activeAgentCount).toBe(2);
    expect(isoCheckout.contentionLevel).toBe("active");

    const groupB = result.groups.find((g) => g.environmentId === envB)!;
    expect(groupB.checkouts.map((c) => c.displayName)).toEqual(["wt-remote"]);
    const remoteCheckout = groupB.checkouts[0]!;
    expect(remoteCheckout.activeAgents[0]!.thread.id).toBe(crossEnvDelegated.id);
    expect(remoteCheckout.activeAgents[0]!.originParent).toEqual({
      environmentId: envA,
      threadId: parent.id,
      title: "Coordinator",
      branch: "main",
      worktreePath: null,
    });
  });

  it("handles subagent parent cycles safely without dropping threads", () => {
    const project = makeProject("proj-a");
    const cycleA = makeSubagent("cycle-a", "cycle-b");
    const cycleB = makeSubagent("cycle-b", "cycle-a");

    const result = buildWorktreesOverview({
      projects: [project],
      threads: [cycleA, cycleB],
    });

    const local = result.groups[0]!.checkouts[0]!;
    expect(local.activeAgentCount).toBe(2);
    expect(local.activeAgents).toHaveLength(1);
    expect(local.activeAgents[0]!.sharedChildren).toHaveLength(1);
  });

  it("computes shared-checkout contention levels (none, active, running)", () => {
    const project = makeProject("proj-a", { workspaceRoot: "/workspace/alpha" });
    const single = makeThread("t-single", {
      worktreePath: "/workspace/alpha/.worktrees/wt-none",
    });
    const active1 = makeThread("t-act-1", {
      worktreePath: "/workspace/alpha/.worktrees/wt-active",
      source: runningSource("r-act-1"),
    });
    const active2 = makeThread("t-act-2", {
      worktreePath: "/workspace/alpha/.worktrees/wt-active",
    });
    const run1 = makeThread("t-run-1", {
      worktreePath: "/workspace/alpha/.worktrees/wt-running",
      source: runningSource("r-run-1"),
    });
    const run2 = makeThread("t-run-2", {
      worktreePath: "/workspace/alpha/.worktrees/wt-running",
      source: runningSource("r-run-2"),
    });

    const result = buildWorktreesOverview({
      projects: [project],
      threads: [single, active1, active2, run1, run2],
    });

    const checkouts = result.groups[0]!.checkouts;
    const wtNone = checkouts.find((c) => c.displayName === "wt-none")!;
    const wtActive = checkouts.find((c) => c.displayName === "wt-active")!;
    const wtRunning = checkouts.find((c) => c.displayName === "wt-running")!;

    expect(wtNone.hasSharedCheckoutContention).toBe(false);
    expect(wtNone.contentionLevel).toBe("none");

    expect(wtActive.hasSharedCheckoutContention).toBe(true);
    expect(wtActive.contentionLevel).toBe("active");
    expect(wtActive.activeAgentCount).toBe(2);
    expect(wtActive.runningAgentCount).toBe(1);

    expect(wtRunning.hasSharedCheckoutContention).toBe(true);
    expect(wtRunning.contentionLevel).toBe("running");
    expect(wtRunning.activeAgentCount).toBe(2);
    expect(wtRunning.runningAgentCount).toBe(2);

    expect(result.summary.contentionCheckouts).toBe(2);
  });

  it("collapses settled threads into settledAgents, excludes archived/departed copies, and orders active agents by urgency", () => {
    const project = makeProject("proj-a", { workspaceRoot: "/workspace/alpha" });
    const projectKey = makeWorktreesOverviewProjectKey(envA, project.id);

    const idleOld = makeThread("t-idle-old", {
      updatedAt: "2026-06-20T01:00:00.000Z",
    });
    const unread = makeThread("t-unread", {
      updatedAt: "2026-06-20T02:00:00.000Z",
      source: {
        status: "completed",
        latestRunId: RunId.make("run-unread"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T02:00:00.000Z"),
        lastVisitedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      },
    });
    const running = makeThread("t-running", {
      updatedAt: "2026-06-20T01:30:00.000Z",
      source: runningSource("run-live", "2026-06-20T01:30:00.000Z"),
    });
    const approval = makeThread("t-approval", {
      updatedAt: "2026-06-20T00:30:00.000Z",
      source: {
        ...runningSource("run-app", "2026-06-20T00:30:00.000Z"),
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "command",
          createdAt: DateTime.makeUnsafe("2026-06-20T00:30:00.000Z"),
        },
      },
    });
    const settled = makeThread("t-settled", {
      updatedAt: "2026-06-20T05:00:00.000Z",
      source: {
        settledOverride: "settled",
        settledAt: DateTime.makeUnsafe("2026-06-20T05:00:00.000Z"),
      },
    });
    const settledInWt = makeThread("t-settled-wt", {
      worktreePath: "/workspace/alpha/.worktrees/wt-done",
      source: {
        settledOverride: "settled",
        settledAt: DateTime.makeUnsafe("2026-06-20T04:00:00.000Z"),
      },
    });
    const archived = makeThread("t-archived", {
      source: { archivedAt: DateTime.makeUnsafe("2026-06-20T03:00:00.000Z") },
    });
    const continuation = makeThread("t-continued", {
      updatedAt: "2026-06-20T01:05:00.000Z",
      source: {
        movedFrom: { environmentId: envA, threadId: ThreadId.make("t-departed") },
      },
    });
    const departed = makeThread("t-departed", {
      source: {
        handoff: {
          state: "departed",
          handoffId: "h-1",
          environmentId: envA,
          label: "local",
          threadId: continuation.id,
        },
      },
    });

    const result = buildWorktreesOverview({
      projects: [project],
      threads: [
        idleOld,
        unread,
        running,
        approval,
        settled,
        settledInWt,
        archived,
        continuation,
        departed,
      ],
      diskWorktreesByProject: {
        [projectKey]: [
          {
            path: "/workspace/alpha/.worktrees/wt-done",
            branch: "feat/done",
            isMain: false,
            isBare: false,
            isDetached: false,
          },
        ],
      },
    });

    const local = result.groups[0]!.checkouts.find((c) => c.isMain)!;
    expect(local.activeAgents.map((a) => [a.thread.id, a.status])).toEqual([
      [approval.id, "attention"],
      [running.id, "running"],
      [unread.id, "unread"],
      [continuation.id, "idle"],
      [idleOld.id, "idle"],
    ]);
    expect(local.settledAgents.map((a) => a.thread.id)).toEqual([settled.id]);

    const doneWt = result.groups[0]!.checkouts.find((c) => c.displayName === "wt-done")!;
    expect(doneWt.activeAgents).toHaveLength(0);
    expect(doneWt.settledAgents.map((a) => a.thread.id)).toEqual([settledInWt.id]);
    expect(doneWt.isIdleWorktree).toBe(true);
    expect(doneWt.boundThreadCount).toBe(1);
    expect(doneWt.canSafelyRemove).toBe(false);
  });

  it("applies default noise filtering, filter chips, environment filter, and search query", () => {
    const emptyProject = makeProject("proj-empty", {
      environmentId: envA,
      title: "Empty Repo",
      workspaceRoot: "/workspace/empty",
    });
    const linkedOnlyProject = makeProject("proj-linked", {
      environmentId: envA,
      title: "Linked Only",
      workspaceRoot: "/workspace/linked",
    });
    const busyProject = makeProject("proj-busy", {
      environmentId: envA,
      title: "Busy App",
      workspaceRoot: "/workspace/busy",
    });
    const remoteProject = makeProject("proj-remote", {
      environmentId: envB,
      title: "Remote Service",
      workspaceRoot: "/remote/service",
    });

    const runningThread = makeThread("t-run", {
      environmentId: envA,
      projectId: "proj-busy",
      title: "Build dashboard",
      branch: "feat/dashboard",
      source: runningSource("r-1"),
    });
    const failedThread = makeThread("t-fail", {
      environmentId: envB,
      projectId: "proj-remote",
      title: "Fix billing",
      branch: "fix/billing",
      worktreePath: "/remote/service/.worktrees/wt-billing",
      source: {
        status: "failed",
        latestRunId: RunId.make("r-fail"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T03:00:00.000Z"),
      },
    });

    const diskWorktreesByProject: Record<string, readonly WorktreesOverviewDiskWorktree[]> = {
      [makeWorktreesOverviewProjectKey(envA, linkedOnlyProject.id)]: [
        {
          path: "/workspace/linked/.worktrees/idle-feature",
          branch: "feat/idle-feature",
          isMain: false,
          isBare: false,
          isDetached: false,
        },
      ],
    };

    const baseInput = {
      projects: [emptyProject, linkedOnlyProject, busyProject, remoteProject],
      threads: [runningThread, failedThread],
      diskWorktreesByProject,
    };

    // Default noise filtering hides Empty Repo and hides empty Local inside Linked Only & Remote Service.
    const defaultView = buildWorktreesOverview(baseInput);
    expect(defaultView.groups.map((g) => g.project.id)).toEqual([
      remoteProject.id,
      busyProject.id,
      linkedOnlyProject.id,
    ]);
    expect(
      defaultView.groups
        .find((g) => g.project.id === linkedOnlyProject.id)!
        .checkouts.map((c) => c.displayName),
    ).toEqual(["idle-feature"]);
    expect(defaultView.summary.totalProjects).toBe(4);
    expect(defaultView.summary.visibleProjects).toBe(3);

    // showAllProjects reveals Empty Repo and empty Local checkouts.
    const allProjectsView = buildWorktreesOverview({
      ...baseInput,
      showAllProjects: true,
    });
    expect(allProjectsView.groups.map((g) => g.project.id)).toEqual([
      remoteProject.id,
      busyProject.id,
      linkedOnlyProject.id,
      emptyProject.id,
    ]);
    expect(
      allProjectsView.groups
        .find((g) => g.project.id === linkedOnlyProject.id)!
        .checkouts.map((c) => c.displayName),
    ).toEqual(["Local", "idle-feature"]);

    // Filter: running
    const runningView = buildWorktreesOverview({ ...baseInput, filter: "running" });
    expect(runningView.groups.map((g) => g.project.id)).toEqual([busyProject.id]);
    expect(runningView.summary.attentionAgents).toBe(1);
    expect(runningView.summary.idleWorktrees).toBe(1);

    // Filter: attention
    const attentionView = buildWorktreesOverview({ ...baseInput, filter: "attention" });
    expect(attentionView.groups.map((g) => g.project.id)).toEqual([remoteProject.id]);
    expect(attentionView.groups[0]!.checkouts[0]!.activeAgents[0]!.status).toBe("error");

    // Filter: idle_worktrees
    const idleView = buildWorktreesOverview({ ...baseInput, filter: "idle_worktrees" });
    expect(idleView.groups.map((g) => g.project.id)).toEqual([linkedOnlyProject.id]);
    expect(idleView.groups[0]!.checkouts.map((c) => c.displayName)).toEqual(["idle-feature"]);

    // Environment filter
    const envBView = buildWorktreesOverview({ ...baseInput, environmentId: envB });
    expect(envBView.groups.map((g) => g.project.id)).toEqual([remoteProject.id]);
    expect(envBView.summary.totalProjects).toBe(1);

    // Search query matching branch / agent title / project title
    const searchByAgent = buildWorktreesOverview({ ...baseInput, searchQuery: "BILLING" });
    expect(searchByAgent.groups.map((g) => g.project.id)).toEqual([remoteProject.id]);

    const searchByBranch = buildWorktreesOverview({ ...baseInput, searchQuery: "idle-feature" });
    expect(searchByBranch.groups.map((g) => g.project.id)).toEqual([linkedOnlyProject.id]);

    const searchByProject = buildWorktreesOverview({ ...baseInput, searchQuery: "busy app" });
    expect(searchByProject.groups.map((g) => g.project.id)).toEqual([busyProject.id]);

    // Search query matching originParent title on an isolated subagent
    const parentThread = makeThread("t-parent", {
      environmentId: envA,
      projectId: "proj-busy",
      title: "Umbrella Refactor",
      worktreePath: null,
    });
    const isolatedChild = makeSubagent("t-iso-child", "t-parent", {
      environmentId: envA,
      projectId: "proj-busy",
      title: "Worker Step",
      worktreePath: "/workspace/busy/.worktrees/wt-worker",
    });
    const searchByOriginParent = buildWorktreesOverview({
      projects: [busyProject],
      threads: [parentThread, isolatedChild],
      searchQuery: "umbrella",
    });
    expect(searchByOriginParent.groups[0]!.checkouts.map((c) => c.displayName)).toEqual([
      "Local",
      "wt-worker",
    ]);
  });

  it("classifies waiting, usage-limited error, and permission-denied attention statuses", () => {
    const project = makeProject("proj-a", { workspaceRoot: "/workspace/alpha" });
    const waiting = makeThread("t-wait", {
      updatedAt: "2026-06-20T01:00:00.000Z",
      source: {
        status: "completed",
        latestRunId: RunId.make("r-wait"),
        pendingBackgroundTasks: [{ taskId: "bg-1", kind: "command", awaited: true }],
      },
    });
    const limited = makeThread("t-limit", {
      updatedAt: "2026-06-20T02:00:00.000Z",
      source: {
        status: "failed",
        lastErrorClass: "usage_limit",
        latestRunId: RunId.make("r-limit"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T02:00:00.000Z"),
        lastVisitedAt: DateTime.makeUnsafe("2026-06-20T02:05:00.000Z"),
      },
    });
    const denied = makeThread("t-denied", {
      updatedAt: "2026-06-20T03:00:00.000Z",
      source: {
        status: "completed",
        latestRunId: RunId.make("r-denied"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T03:00:00.000Z"),
        latestRunPermissionDenied: true,
      },
    });

    const result = buildWorktreesOverview({
      projects: [project],
      threads: [waiting, limited, denied],
    });

    const local = result.groups[0]!.checkouts[0]!;
    expect(
      local.activeAgents.map((a) => [
        a.thread.id,
        a.status,
        a.needsAttention,
        a.isRunning,
        a.attentionReason,
      ]),
    ).toEqual([
      [denied.id, "attention", true, false, "denied"],
      [limited.id, "error", true, false, "limited"],
      [waiting.id, "waiting", false, true, null],
    ]);
    expect(local.attentionAgentCount).toBe(2);
    expect(local.runningAgentCount).toBe(1);
  });
});

describe("buildProjectSiblingWorktrees", () => {
  it("returns current checkout first with current flags and includes Local only when current or populated", () => {
    const project = makeProject("proj-a", {
      title: "Alpha",
      workspaceRoot: "/workspace/alpha",
    });

    const diskWorktrees: WorktreesOverviewDiskWorktree[] = [
      {
        path: "/workspace/alpha",
        branch: "main",
        isMain: true,
        isBare: false,
        isDetached: false,
      },
      {
        path: "/workspace/alpha/.worktrees/wt-1",
        branch: "feat/one",
        isMain: false,
        isBare: false,
        isDetached: false,
      },
      {
        path: "/workspace/alpha/.worktrees/wt-2",
        branch: "feat/two",
        isMain: false,
        isBare: false,
        isDetached: false,
      },
    ];

    const wt1Thread = makeThread("t-wt1", {
      title: "Worktree 1",
      branch: "feat/one",
      worktreePath: "/workspace/alpha/.worktrees/wt-1",
    });
    const wt2Thread = makeThread("t-wt2", {
      title: "Worktree 2",
      branch: "feat/two",
      worktreePath: "/workspace/alpha/.worktrees/wt-2",
      source: runningSource("r-wt2"),
    });

    // When viewing wt-1 and Local has no threads, Local is omitted and wt-1 sorts first.
    const onWt1 = buildProjectSiblingWorktrees({
      project,
      threads: [wt1Thread, wt2Thread],
      diskWorktrees,
      currentThreadId: wt1Thread.id,
      currentWorktreePath: "/workspace/alpha/.worktrees/wt-1/",
    });

    expect(onWt1.currentCheckoutKey).toBe(
      makeWorktreesOverviewCheckoutKey(envA, "/workspace/alpha/.worktrees/wt-1"),
    );
    expect(onWt1.checkouts.map((c) => [c.displayName, c.isCurrentCheckout])).toEqual([
      ["wt-1", true],
      ["wt-2", false],
    ]);
    expect(onWt1.checkouts[0]!.activeAgents[0]!.isCurrentThread).toBe(true);
    expect(onWt1.checkouts[1]!.activeAgents[0]!.isCurrentThread).toBe(false);

    // When viewing Local (even with 0 threads), Local is included and sorted first.
    const onLocal = buildProjectSiblingWorktrees({
      project,
      threads: [wt1Thread, wt2Thread],
      diskWorktrees,
      currentThreadId: null,
      currentWorktreePath: null,
    });

    expect(onLocal.currentCheckoutKey).toBe(
      makeWorktreesOverviewCheckoutKey(envA, "/workspace/alpha"),
    );
    expect(onLocal.checkouts.map((c) => [c.displayName, c.isCurrentCheckout])).toEqual([
      ["Local", true],
      ["wt-2", false],
      ["wt-1", false],
    ]);

    // Custom localization resolver is forwarded to sibling checkout display names.
    const localized = buildProjectSiblingWorktrees({
      project,
      threads: [wt1Thread],
      diskWorktrees,
      currentThreadId: null,
      currentWorktreePath: null,
      resolve: (() => "本地") as unknown as M,
    });
    expect(localized.checkouts[0]!.displayName).toBe("本地");
  });

  it("handles linked project roots, cross-project contention, global handoff hiding, and running children under settled parents", () => {
    const primaryProject = makeProject("proj-primary", {
      environmentId: envA,
      title: "Primary",
      workspaceRoot: "/workspace/repo",
    });
    const linkedRootProject = makeProject("proj-linked-root", {
      environmentId: envA,
      title: "Linked Root",
      workspaceRoot: "/workspace/linked",
    });
    const linkedDisk: WorktreesOverviewDiskWorktree[] = [
      {
        path: "/workspace/repo",
        branch: "main",
        isMain: true,
        isBare: false,
        isDetached: false,
      },
      {
        path: "/workspace/linked",
        branch: "feat/linked",
        isMain: false,
        isBare: false,
        isDetached: false,
      },
    ];

    const runInPrimaryTargetingLinked = makeThread("run-1", {
      environmentId: envA,
      projectId: "proj-primary",
      worktreePath: "/workspace/linked",
      branch: "feat/linked",
      source: runningSource("r1"),
    });
    const runInLinkedRoot = makeThread("run-2", {
      environmentId: envA,
      projectId: "proj-linked-root",
      worktreePath: null,
      branch: "feat/linked",
      source: runningSource("r2"),
    });
    const settledParent = makeThread("settled-parent", {
      environmentId: envA,
      projectId: "proj-primary",
      source: {
        settledOverride: "settled",
        settledAt: DateTime.makeUnsafe("2026-04-01T11:00:00.000Z"),
      },
    });
    const runningChildOfSettled = makeSubagent("running-child", "settled-parent", {
      environmentId: envA,
      projectId: "proj-primary",
      source: runningSource("r-child"),
    });
    const movedFromEnvA = makeThread("moved-old", {
      environmentId: envA,
      projectId: "proj-primary",
      title: "Old Copy",
    });
    const movedToEnvB = makeThread("moved-new", {
      environmentId: envB,
      projectId: "proj-b",
      title: "New Copy",
      source: {
        movedFrom: {
          environmentId: envA,
          threadId: movedFromEnvA.id,
        },
      },
    });

    const result = buildWorktreesOverview({
      projects: [primaryProject, linkedRootProject],
      threads: [
        runInPrimaryTargetingLinked,
        runInLinkedRoot,
        settledParent,
        runningChildOfSettled,
        movedFromEnvA,
        movedToEnvB,
      ],
      environmentId: envA,
      diskWorktreesByProject: {
        [makeWorktreesOverviewProjectKey(envA, linkedRootProject.id)]: linkedDisk,
      },
    });

    // Linked-root project marks only its own root as isMain ("Local") and protects Git's primary checkout from removal.
    const linkedGroup = result.groups.find((g) => g.project.id === linkedRootProject.id)!;
    const localCards = linkedGroup.checkouts.filter((c) => c.isMain);
    expect(localCards).toHaveLength(1);
    expect(localCards[0]!.path).toBe("/workspace/linked");
    const gitPrimaryCard = linkedGroup.checkouts.find((c) => c.path === "/workspace/repo")!;
    expect(gitPrimaryCard.isMain).toBe(false);
    expect(gitPrimaryCard.isGitPrimary).toBe(true);
    expect(gitPrimaryCard.canSafelyRemove).toBe(false);

    // Cross-project contention on /workspace/linked is detected and counted once in summary.
    expect(localCards[0]!.hasSharedCheckoutContention).toBe(true);
    expect(localCards[0]!.contentionLevel).toBe("running");
    expect(result.summary.contentionCheckouts).toBe(1);

    // Settled parent with running child stays in activeAgents, while movedFromEnvA stays hidden under envA filter.
    const primaryGroup = result.groups.find((g) => g.project.id === primaryProject.id)!;
    const primaryLocal = primaryGroup.checkouts.find((c) => c.isMain)!;
    expect(primaryLocal.activeAgents.map((a) => a.thread.id)).toEqual([settledParent.id]);
    expect(primaryLocal.activeAgents[0]!.sharedChildren.map((a) => a.thread.id)).toEqual([
      runningChildOfSettled.id,
    ]);
    expect(primaryLocal.settledAgents).toHaveLength(0);
  });
});
