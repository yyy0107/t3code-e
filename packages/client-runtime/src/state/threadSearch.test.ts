import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { OrchestrationSearchThreadsResult } from "@t3tools/contracts/threadSearch";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import { searchThreadList } from "./threadList.ts";

import {
  createThreadSearchResultsAtomFamily,
  describeThreadSearchStatus,
  makeThreadOpenLedger,
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  makeThreadSearchKey,
  mergeThreadSearchStatuses,
  nextThreadSearchRound,
  leadFor,
  nextShownOrder,
  resolveSearchResultParentContext,
  summarizeThreadSearch,
  type ShownOrder,
  type ThreadSearchStatus,
  threadSearchMatchKey,
  threadTitleMatchesQuery,
  visibleThreadSearch,
} from "./threadSearch.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

it("matches thread titles regardless of accents and case, like the server search", () => {
  expect(threadTitleMatchesQuery("Résumé draft", "resume")).toBe(true);
  expect(threadTitleMatchesQuery("Resume draft", " RÉSUMÉ ")).toBe(true);
  expect(threadTitleMatchesQuery("Cafe\u0301 menu", "café")).toBe(true);
  expect(threadTitleMatchesQuery("Anything", "")).toBe(true);
  expect(threadTitleMatchesQuery("Résumé draft", "invoice")).toBe(false);
  expect(threadTitleMatchesQuery("Fix mobile sidebar scroll", "fix scroll")).toBe(true);
  expect(threadTitleMatchesQuery("Fix mobile sidebar scroll", "sidebar  fix")).toBe(true);
  expect(threadTitleMatchesQuery("Fix mobile sidebar scroll", '"mobile  sidebar"')).toBe(true);
  expect(threadTitleMatchesQuery("Fix mobile sidebar scroll", '"fix scroll"')).toBe(false);
  expect(threadTitleMatchesQuery("Fix mobile sidebar scroll", "fix invoice")).toBe(false);
  expect(threadTitleMatchesQuery("Julius\u2019s PR", "julius's")).toBe(true);

  const toLocaleLowerCase = String.prototype.toLocaleLowerCase;
  String.prototype.toLocaleLowerCase = function () {
    return toLocaleLowerCase.call(this, "tr");
  };
  try {
    expect(threadTitleMatchesQuery("İstanbul trip", "istanbul")).toBe(true);
  } finally {
    String.prototype.toLocaleLowerCase = toLocaleLowerCase;
  }
});

it("merges successful environments, and reports a failure only when none answered", () => {
  const result: OrchestrationSearchThreadsResult = {
    matches: [
      {
        threadId: ThreadId.make("thread-a"),
        projectId: ProjectId.make("project-a"),
        source: "user",
        snippet: "needle",
        messageCreatedAt: "2026-07-30T00:00:00.000Z",
      },
    ],
  };
  const searchAtom = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: (environmentId) =>
      environmentId === envA
        ? Atom.make(AsyncResult.success(result))
        : Atom.make(
            AsyncResult.failure<OrchestrationSearchThreadsResult, Error>(
              Cause.fail(new Error("unsupported rpc")),
            ),
          ),
    labelPrefix: "test:thread-search",
  }).results;
  const registry = AtomRegistry.make();

  const state = registry.get(searchAtom(makeThreadSearchKey([envB, envA], "needle")));
  expect(state).toEqual({
    outcomes: [
      { environmentId: envA, state: "answered" },
      { environmentId: envB, state: "failed", retrying: false },
    ],
    matches: [{ ...result.matches[0], environmentId: envA }],
    isLoading: false,
    failed: false,
    rows: [],
  });
  expect(threadSearchMatchKey(state.matches[0]!)).toBe('["env-a","thread-a"]');
  // With no environment answering, an empty result must not read as "no matches".
  expect(registry.get(searchAtom(makeThreadSearchKey([envB], "needle")))).toEqual({
    outcomes: [{ environmentId: envB, state: "failed", retrying: false }],
    matches: [],
    isLoading: false,
    failed: true,
    rows: [],
  });

  registry.dispose();
});

it("asks environments that omit older settled threads for their rows, with the caller's scope", () => {
  const inputs: Array<readonly [EnvironmentId, OrchestrationV2SearchThreadsInput]> = [];
  const projectA = ProjectId.make("project-a");
  const projectB = ProjectId.make("project-b");
  const row = {
    id: ThreadId.make("thread-old"),
    projectId: projectA,
  } as OrchestrationV2ThreadShell;
  const outOfScopeRow = {
    id: ThreadId.make("thread-other-project"),
    projectId: projectB,
  } as OrchestrationV2ThreadShell;
  const search = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: (environmentId, input) => {
      inputs.push([environmentId, input]);
      return Atom.make(
        AsyncResult.success({ matches: [], snapshotSequence: 9, threads: [row, outOfScopeRow] }),
      );
    },
    olderSettledBefore: (environmentId) =>
      Atom.make(environmentId === envA ? "2026-10-01T00:00:00.000Z" : null),
    labelPrefix: "test:thread-search",
  });
  const registry = AtomRegistry.make();
  const scope = {
    projectIdsByEnvironment: { [envA]: [projectA], [envB]: [projectB] },
    environmentLabels: { [envA]: "Laptop" },
  };

  // Too short to match messages: only the environment with older rows is asked, for titles.
  const key = makeThreadSearchKey([envA, envB], "ui", scope);
  expect(registry.get(search.results(key)).rows).toEqual([
    { environmentId: envA, read: { snapshotSequence: 9, threads: [row] } },
  ]);
  expect(registry.get(search.rows(key, envA))).toEqual([{ snapshotSequence: 9, threads: [row] }]);
  expect(inputs).toEqual([
    [
      envA,
      {
        query: "ui",
        olderSettledBefore: "2026-10-01T00:00:00.000Z",
        projectIds: [projectA],
        environmentLabel: "Laptop",
        titlesOnly: true,
      },
    ],
  ]);
  inputs.length = 0;
  registry.get(search.results(makeThreadSearchKey([envB], "needle")));
  expect(inputs).toEqual([[envB, { query: "needle" }]]);
  inputs.length = 0;
  // Message hits stay in the caller's projects without an older settled cut too.
  registry.get(search.results(makeThreadSearchKey([envB], "needle", scope)));
  expect(inputs).toEqual([[envB, { query: "needle", projectIds: [projectB] }]]);

  registry.dispose();
});

describe("searchThreadList", () => {
  const searchThread = (id: string, title: string, latestUserMessageAt: string) => ({
    environmentId: envA,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: latestUserMessageAt,
    latestUserMessageAt,
    opens: null,
  });
  const threads = [
    searchThread("thread-1", "Fix workspace search", "2026-10-20T00:00:00.000Z"),
    searchThread("thread-2", "Review providers", "2026-10-22T00:00:00.000Z"),
    searchThread("thread-3", "WORKTREE cleanup", "2026-09-01T00:00:00.000Z"),
    searchThread("thread-4", "Homework notes", "2026-10-22T00:00:00.000Z"),
  ];
  const now = Date.parse("2026-10-23T00:00:00.000Z");
  const messageMatches = (...ids: ReadonlyArray<string>) =>
    new Map(
      ids.map((id) => [
        threadSearchMatchKey({ environmentId: envA, threadId: ThreadId.make(id) }),
        {},
      ]),
    );

  it("ranks word matches by recent use, then lists message matches once", () => {
    expect(searchThreadList(threads, "work", messageMatches("thread-1", "thread-2"), now)).toEqual({
      results: [threads[0], threads[2], threads[3], threads[1]],
      contentMatches: [threads[1]],
    });
  });

  it("raises the leading match without dropping it or moving it down", () => {
    const search = (query: string, projects: Record<string, string>, lead: string) =>
      searchThreadList(
        threads.filter((thread) => thread.id in projects),
        query,
        new Map([
          [
            threadSearchMatchKey({ environmentId: envA, threadId: ThreadId.make(lead) }),
            { leads: true },
          ],
        ]),
        now,
        { projectTitleOf: (thread) => projects[thread.id] },
      ).results.map((thread) => thread.id);

    expect(search("redis", { "thread-1": "redis", "thread-2": "ops" }, "thread-2")).toEqual([
      "thread-2",
      "thread-1",
    ]);
    // Its own project name is a typo away and nothing else matches.
    expect(search("redis", { "thread-2": "redist" }, "thread-2")).toEqual(["thread-2"]);
    // Already above the only thread matched by name.
    expect(search("providrs", { "thread-2": "ops", "thread-3": "providrs" }, "thread-2")).toEqual([
      "thread-2",
      "thread-3",
    ]);
  });

  it("matches project titles and environment labels when provided", () => {
    const multiEnvThreads = [
      searchThread("thread-local", "Fix auth", "2026-10-20T00:00:00.000Z"),
      {
        ...searchThread("thread-remote", "Fix auth", "2026-10-20T00:00:00.000Z"),
        environmentId: envB,
      },
    ];
    const result = searchThreadList(multiEnvThreads, "beebox auth", new Map(), now, {
      projectTitleOf: () => "t3code",
      environmentLabelOf: (thread) => (thread.environmentId === envB ? "BeeBox" : "MacBook"),
    });
    expect(result.results.map((thread) => thread.id)).toEqual(["thread-remote"]);
  });

  it("keeps message matches visible when titleLimit trims overflow title matches", () => {
    const result = searchThreadList(threads, "work", messageMatches("thread-4", "thread-2"), now, {
      titleLimit: 1,
    });
    expect(result.results.map((thread) => thread.id)).toEqual(["thread-1", "thread-4", "thread-2"]);
    expect(result.contentMatches.map((thread) => thread.id)).toEqual(["thread-4", "thread-2"]);
  });
});

it("filters out subagents, remote delegates, side chats, workflow steps, archived, and departed threads", () => {
  const listedLineage = {
    rootThreadId: ThreadId.make("root"),
    parentThreadId: null,
    relationshipToParent: null,
  } as const;
  const rows = [
    { id: "ok", archivedAt: null, lineage: listedLineage },
    { id: "archived", archivedAt: "2026-10-01T00:00:00.000Z", lineage: listedLineage },
    {
      id: "subagent",
      archivedAt: null,
      lineage: {
        rootThreadId: ThreadId.make("root"),
        parentThreadId: ThreadId.make("root"),
        relationshipToParent: "subagent" as const,
      },
    },
    {
      id: "side-chat",
      archivedAt: null,
      lineage: {
        rootThreadId: ThreadId.make("root"),
        parentThreadId: ThreadId.make("root"),
        relationshipToParent: "fork" as const,
        sideChat: true,
      },
    },
    {
      id: "workflow",
      archivedAt: null,
      lineage: { ...listedLineage, workflowStep: true },
    },
    {
      id: "remote-delegate",
      archivedAt: null,
      lineage: listedLineage,
      delegatedFrom: {
        environmentId: envB,
        threadId: ThreadId.make("parent"),
        title: "Parent",
      },
    },
    { id: "stale-copy", archivedAt: null, lineage: listedLineage },
    {
      id: "moved-here",
      archivedAt: null,
      lineage: listedLineage,
      movedFrom: { environmentId: envA, threadId: ThreadId.make("stale-copy") },
    },
    {
      id: "departed",
      archivedAt: null,
      lineage: listedLineage,
      handoff: {
        handoffId: "h-1",
        state: "departed" as const,
        environmentId: envB,
        label: "Other",
        threadId: ThreadId.make("continued"),
      },
    },
  ];
  const threads = rows.map((row) => ({
    ...row,
    id: ThreadId.make(row.id),
    environmentId: row.id === "moved-here" ? envB : envA,
  }));
  expect(filterSearchableThreads(threads).map((thread) => thread.id)).toEqual(["ok", "moved-here"]);
});

describe("child thread search and parent context", () => {
  const now = Date.parse("2026-10-23T00:00:00.000Z");
  const makeThread = (input: {
    readonly id: string;
    readonly title: string;
    readonly environmentId?: EnvironmentId;
    readonly archivedAt?: string | null;
    readonly lineage: OrchestrationV2ThreadShell["lineage"];
    readonly creationSource?: OrchestrationV2ThreadShell["creationSource"];
    readonly sourceCreationSource?: OrchestrationV2ThreadShell["creationSource"];
    readonly delegatedFrom?: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly title: string;
    };
    readonly handoff?: {
      readonly handoffId: string;
      readonly state: "departed";
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly threadId: ThreadId;
    };
    readonly movedFrom?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  }) => ({
    environmentId: input.environmentId ?? envA,
    id: ThreadId.make(input.id),
    title: input.title,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-22T00:00:00.000Z",
    latestUserMessageAt: "2026-10-22T00:00:00.000Z",
    latestUserAuthoredMessageAt: "2026-10-22T00:00:00.000Z",
    opens: null,
    archivedAt: input.archivedAt ?? null,
    lineage: input.lineage,
    ...(input.creationSource === undefined ? {} : { creationSource: input.creationSource }),
    ...(input.sourceCreationSource === undefined
      ? {}
      : { source: { creationSource: input.sourceCreationSource } }),
    ...(input.delegatedFrom === undefined ? {} : { delegatedFrom: input.delegatedFrom }),
    ...(input.handoff === undefined ? {} : { handoff: input.handoff }),
    ...(input.movedFrom === undefined ? {} : { movedFrom: input.movedFrom }),
  });

  const liveParentId = ThreadId.make("parent-live");
  const archivedParentId = ThreadId.make("parent-archived");
  const departedParentId = ThreadId.make("parent-departed");
  const workflowStepId = ThreadId.make("workflow-step");
  const remoteDelegateId = ThreadId.make("remote-delegate");
  const liveSubagentId = ThreadId.make("subagent-live");
  const archivedSubagentId = ThreadId.make("subagent-archived");

  const liveParent = makeThread({
    id: liveParentId,
    title: "Auth refactor",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: null,
      relationshipToParent: null,
    },
  });
  const archivedParent = makeThread({
    id: archivedParentId,
    title: "Archived billing migration",
    archivedAt: "2026-10-20T00:00:00.000Z",
    lineage: {
      rootThreadId: archivedParentId,
      parentThreadId: null,
      relationshipToParent: null,
    },
  });
  const departedParent = makeThread({
    id: departedParentId,
    title: "Moved elsewhere",
    lineage: {
      rootThreadId: departedParentId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    handoff: {
      handoffId: "handoff-1",
      state: "departed",
      environmentId: envB,
      label: "Remote",
      threadId: ThreadId.make("continued"),
    },
  });
  const sideChat = makeThread({
    id: "side-chat-live",
    title: "OAuth callback edge cases",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: liveParentId,
      relationshipToParent: "fork",
      sideChat: true,
    },
  });
  const appSubagent = makeThread({
    id: liveSubagentId,
    title: "Audit token storage",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: liveParentId,
      relationshipToParent: "subagent",
    },
    sourceCreationSource: "mcp",
  });
  const providerSubagent = makeThread({
    id: "provider-subagent-live",
    title: "Explore session cookies",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: liveParentId,
      relationshipToParent: "subagent",
    },
    sourceCreationSource: "provider",
  });
  const nestedSubagent = makeThread({
    id: "subagent-nested",
    title: "Inspect refresh rotation",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: liveSubagentId,
      relationshipToParent: "subagent",
    },
    creationSource: "provider",
  });
  const archivedSideChat = makeThread({
    id: "side-chat-archived",
    title: "OAuth archived side chat",
    archivedAt: "2026-10-21T00:00:00.000Z",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: liveParentId,
      relationshipToParent: "fork",
      sideChat: true,
    },
  });
  const sideChatOfArchivedParent = makeThread({
    id: "side-chat-under-archived-parent",
    title: "OAuth billing side chat",
    lineage: {
      rootThreadId: archivedParentId,
      parentThreadId: archivedParentId,
      relationshipToParent: "fork",
      sideChat: true,
    },
  });
  const subagentOfArchivedParent = makeThread({
    id: "subagent-under-archived-parent",
    title: "Audit billing tokens",
    lineage: {
      rootThreadId: archivedParentId,
      parentThreadId: archivedParentId,
      relationshipToParent: "subagent",
    },
    sourceCreationSource: "mcp",
  });
  const nestedUnderArchivedParent = makeThread({
    id: "nested-under-archived-parent",
    title: "Deep billing check",
    lineage: {
      rootThreadId: archivedParentId,
      parentThreadId: ThreadId.make("subagent-under-archived-parent"),
      relationshipToParent: "subagent",
    },
  });
  const archivedSubagent = makeThread({
    id: archivedSubagentId,
    title: "Archived intermediate subagent",
    archivedAt: "2026-10-21T00:00:00.000Z",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: liveParentId,
      relationshipToParent: "subagent",
    },
  });
  const childOfArchivedSubagent = makeThread({
    id: "child-of-archived-subagent",
    title: "Audit hidden descendant",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: archivedSubagentId,
      relationshipToParent: "subagent",
    },
  });
  const orphanSideChat = makeThread({
    id: "side-chat-orphan",
    title: "OAuth removed parent",
    lineage: {
      rootThreadId: ThreadId.make("missing-parent"),
      parentThreadId: ThreadId.make("missing-parent"),
      relationshipToParent: "fork",
      sideChat: true,
    },
  });
  const childOfDepartedParent = makeThread({
    id: "subagent-under-departed-parent",
    title: "Audit departed parent",
    lineage: {
      rootThreadId: departedParentId,
      parentThreadId: departedParentId,
      relationshipToParent: "subagent",
    },
  });
  const workflowStep = makeThread({
    id: workflowStepId,
    title: "OAuth workflow step",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: liveParentId,
      relationshipToParent: "subagent",
      workflowStep: true,
    },
  });
  const childOfWorkflowStep = makeThread({
    id: "subagent-under-workflow",
    title: "Audit workflow helper",
    lineage: {
      rootThreadId: liveParentId,
      parentThreadId: workflowStepId,
      relationshipToParent: "subagent",
    },
  });
  const remoteDelegate = makeThread({
    id: remoteDelegateId,
    title: "Audit remote task",
    lineage: {
      rootThreadId: remoteDelegateId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    delegatedFrom: {
      environmentId: envB,
      threadId: ThreadId.make("remote-parent"),
      title: "Remote parent",
    },
  });
  const childOfRemoteDelegate = makeThread({
    id: "subagent-under-remote-delegate",
    title: "Audit remote child",
    lineage: {
      rootThreadId: remoteDelegateId,
      parentThreadId: remoteDelegateId,
      relationshipToParent: "subagent",
    },
  });
  const cycleA = makeThread({
    id: "cycle-a",
    title: "Cycle A",
    lineage: {
      rootThreadId: ThreadId.make("cycle-a"),
      parentThreadId: ThreadId.make("cycle-b"),
      relationshipToParent: "subagent",
    },
  });
  const cycleB = makeThread({
    id: "cycle-b",
    title: "Cycle B",
    lineage: {
      rootThreadId: ThreadId.make("cycle-a"),
      parentThreadId: ThreadId.make("cycle-a"),
      relationshipToParent: "subagent",
    },
  });

  const allThreads = [
    liveParent,
    archivedParent,
    departedParent,
    sideChat,
    appSubagent,
    providerSubagent,
    nestedSubagent,
    archivedSideChat,
    sideChatOfArchivedParent,
    subagentOfArchivedParent,
    nestedUnderArchivedParent,
    archivedSubagent,
    childOfArchivedSubagent,
    orphanSideChat,
    childOfDepartedParent,
    workflowStep,
    childOfWorkflowStep,
    remoteDelegate,
    childOfRemoteDelegate,
    cycleA,
    cycleB,
  ];

  it("includes live side chats and subagents when includeChildThreads is true, excluding archived/invalid ancestors", () => {
    expect(filterSearchableThreads(allThreads).map((thread) => thread.id)).toEqual([liveParentId]);

    expect(
      filterSearchableThreads(allThreads, { includeChildThreads: true }).map((thread) => thread.id),
    ).toEqual([liveParentId, sideChat.id, appSubagent.id, providerSubagent.id, nestedSubagent.id]);
  });

  it("matches side-chat, subagent, and provider-subagent titles while excluding children of archived parents", () => {
    const searchable = filterSearchableThreads(allThreads, { includeChildThreads: true });

    expect(searchThreadList(searchable, "oauth", new Map(), now).results.map((t) => t.id)).toEqual([
      sideChat.id,
    ]);
    expect(searchThreadList(searchable, "audit", new Map(), now).results.map((t) => t.id)).toEqual([
      appSubagent.id,
    ]);
    expect(
      searchThreadList(searchable, "cookies", new Map(), now).results.map((t) => t.id),
    ).toEqual([providerSubagent.id]);
    expect(
      searchThreadList(searchable, "billing", new Map(), now).results.map((t) => t.id),
    ).toEqual([]);
  });

  it("resolves parent context for child threads across array and map indexes", () => {
    const expectedParentKey = scopedThreadKey(scopeThreadRef(envA, liveParentId));
    const byScopedKey = new Map(
      allThreads.map((thread) => [
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        thread,
      ]),
    );
    const byEntityKey = new Map(
      allThreads.map((thread) => [
        threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
        thread,
      ]),
    );

    for (const index of [allThreads, byScopedKey, byEntityKey] as const) {
      expect(resolveSearchResultParentContext(liveParent, index)).toBeNull();
      expect(resolveSearchResultParentContext(workflowStep, index)).toBeNull();
      expect(resolveSearchResultParentContext(sideChat, index)).toEqual({
        kind: "side-chat",
        parentKey: expectedParentKey,
        parentTitle: "Auth refactor",
      });
      expect(resolveSearchResultParentContext(appSubagent, index)).toEqual({
        kind: "subagent",
        parentKey: expectedParentKey,
        parentTitle: "Auth refactor",
      });
      expect(resolveSearchResultParentContext(providerSubagent, index)).toEqual({
        kind: "provider-subagent",
        parentKey: expectedParentKey,
        parentTitle: "Auth refactor",
      });
      expect(resolveSearchResultParentContext(nestedSubagent, index)).toEqual({
        kind: "provider-subagent",
        parentKey: expectedParentKey,
        parentTitle: "Auth refactor",
      });
      expect(resolveSearchResultParentContext(sideChatOfArchivedParent, index)).toBeNull();
      expect(resolveSearchResultParentContext(nestedUnderArchivedParent, index)).toBeNull();
      expect(resolveSearchResultParentContext(childOfArchivedSubagent, index)).toBeNull();
      expect(resolveSearchResultParentContext(orphanSideChat, index)).toBeNull();
      expect(resolveSearchResultParentContext(childOfWorkflowStep, index)).toBeNull();
      expect(resolveSearchResultParentContext(cycleA, index)).toBeNull();
    }

    // Respects environment scoping when two environments share the same thread ID.
    const envBParent = makeThread({
      id: liveParentId,
      environmentId: envB,
      title: "Remote auth refactor",
      lineage: {
        rootThreadId: liveParentId,
        parentThreadId: null,
        relationshipToParent: null,
      },
    });
    const envBSideChat = makeThread({
      id: "side-chat-env-b",
      environmentId: envB,
      title: "Remote side chat",
      lineage: {
        rootThreadId: liveParentId,
        parentThreadId: liveParentId,
        relationshipToParent: "fork",
        sideChat: true,
      },
    });
    expect(
      resolveSearchResultParentContext(envBSideChat, [liveParent, envBParent, envBSideChat]),
    ).toEqual({
      kind: "side-chat",
      parentKey: scopedThreadKey(scopeThreadRef(envB, liveParentId)),
      parentTitle: "Remote auth refactor",
    });
  });
});

it("skips environments outside projectIdsByEnvironment", () => {
  const envC = EnvironmentId.make("env-c");
  const projA = ProjectId.make("proj-a");
  const projB = ProjectId.make("proj-b");
  const inputs: Array<readonly [EnvironmentId, OrchestrationV2SearchThreadsInput]> = [];
  const search = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: (environmentId, input) => {
      inputs.push([environmentId, input]);
      return Atom.make(AsyncResult.success({ matches: [] }));
    },
    labelPrefix: "test:thread-search-scoped",
  });
  const registry = AtomRegistry.make();

  try {
    const projectIdsByEnvironment = groupProjectIdsByEnvironment([
      { environmentId: envA, projectId: projA },
      { environmentId: envA, projectId: projB },
    ]);
    registry.get(
      search.results(
        makeThreadSearchKey([envA, envB, envC], "compaction", {
          projectIdsByEnvironment,
        }),
      ),
    );
    expect(inputs).toEqual([[envA, { query: "compaction", projectIds: [projA, projB] }]]);
  } finally {
    registry.dispose();
  }
});

it("reranks freely while nextShownOrder is unlocked, then locks on settlement", () => {
  const fast = Array.from({ length: 12 }, (_, index) => `a${index}`);
  const first = nextShownOrder(null, "rust", fast, 10, { locked: false });
  expect(first.keys.slice(0, first.shown)).toEqual(fast.slice(0, 10));

  // While unlocked, slower environments can take top slots instead of being pushed past the limit.
  const slow = ["b0", "b1", "b2", "b3"];
  const unlocked = nextShownOrder(first, "rust", [...slow, ...fast], 10, { locked: false });
  expect(unlocked.keys.slice(0, unlocked.shown)).toEqual([...slow, ...fast.slice(0, 6)]);

  // Unchanged ranking reuses the previous object reference.
  expect(nextShownOrder(unlocked, "rust", [...slow, ...fast], 10, { locked: false })).toBe(
    unlocked,
  );

  // Once locked, shown rows hold their places.
  const locked = nextShownOrder(unlocked, "rust", ["c0", ...slow, ...fast], 10, { locked: true });
  expect(locked.keys.slice(0, 10)).toEqual(unlocked.keys.slice(0, 10));
  expect(locked.keys[10]).toBe("c0");
});

it("holds the leading match once locked, and never adds one above rows the user moved into", () => {
  const canLead = (key: string) => key !== "weak";
  const next = (previous: ShownOrder | null, query: string, ranked: string[], locked: boolean) =>
    nextShownOrder(previous, query, ranked, 10, { locked, canLead });

  const fast = next(null, "acme", ["weak", "a"], false);
  expect(fast.lead).toBe("a");
  expect(next(fast, "acme", ["b", "a"], false).lead).toBe("b");
  expect(next(fast, "acme", ["b", "a"], true).lead).toBe("a");
  const none = next(null, "acme", ["weak"], false);
  expect(next(none, "acme", ["b", "weak"], true).lead).toBeNull();

  // A longer query hides it at once, and results that arrive after the user moved bring none back.
  expect(leadFor(fast, "acme ")).toBe("a");
  expect(leadFor(fast, "acmel")).toBeNull();
  expect(next(fast, "acmel", ["a"], true).lead).toBeNull();
});

it("marks untouched automated threads and settled/pinned flags in subjects", () => {
  const base = {
    environmentId: envA,
    id: ThreadId.make("thread-flags"),
    title: "Automated run",
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: "2026-10-01T00:05:00.000Z",
    latestUserAuthoredMessageAt: null,
    opens: null,
    projectId: ProjectId.make("proj-active"),
    settledOverride: "settled" as const,
    pinnedAt: "2026-10-02T00:00:00.000Z",
  };
  const subject = makeThreadOpenLedger().subject(base, "App", "Laptop");
  expect(subject.untouchedAutomated).toBe(true);
  expect(subject.settled).toBe(true);
  expect(subject.pinned).toBe(true);

  // An empty brand-new thread or a human-authored thread is not marked untouched automated.
  expect(
    makeThreadOpenLedger().subject({ ...base, latestUserMessageAt: null }, "App", "Laptop")
      .untouchedAutomated,
  ).toBeUndefined();
  expect(
    makeThreadOpenLedger().subject(
      { ...base, latestUserAuthoredMessageAt: "2026-10-01T00:05:00.000Z" },
      "App",
      "Laptop",
    ).untouchedAutomated,
  ).toBeUndefined();
});

it("rebuilds only the opened thread's subject after a local open", () => {
  const ledger = makeThreadOpenLedger();
  const shell = (id: string) => ({
    environmentId: envA,
    id: ThreadId.make(id),
    title: id,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    opens: null,
    projectId: ProjectId.make("proj-active"),
  });
  const a = shell("thread-a");
  const b = shell("thread-b");
  const subjectA = ledger.subject(a, "App");
  const subjectB = ledger.subject(b, "App");

  ledger.claim(envA, b.id, 1_000);

  expect(ledger.subject(a, "App")).toBe(subjectA);
  expect(ledger.subject(b, "App")).not.toBe(subjectB);
  expect(ledger.recency(b)).not.toEqual(ledger.recency(a));
});

it("retains disconnected participants in a round and retries only the failed environment", () => {
  let countA = 0;
  let countB = 0;
  let failB = true;
  const searchAtomA = Atom.make(() => {
    countA += 1;
    return AsyncResult.success<OrchestrationSearchThreadsResult>({
      matches: [
        {
          threadId: ThreadId.make("thread-a"),
          projectId: ProjectId.make("project-a"),
          source: "user",
          snippet: "needle",
          messageCreatedAt: "2026-07-30T00:00:00.000Z",
        },
      ],
      coverage: { messages: "trigram", window: "overflow" },
    });
  });
  const searchAtomB = Atom.make(() => {
    countB += 1;
    return failB
      ? AsyncResult.failure<OrchestrationSearchThreadsResult, Error>(Cause.fail(new Error("down")))
      : AsyncResult.success<OrchestrationSearchThreadsResult>({
          matches: [],
          coverage: { messages: "trigram", window: "within" },
        });
  });
  const search = createThreadSearchResultsAtomFamily<Error>({
    getSearchAtom: (environmentId) => (environmentId === envA ? searchAtomA : searchAtomB),
    labelPrefix: "test:thread-search-retry",
  });
  const registry = AtomRegistry.make();
  try {
    const scope = { selectionKey: "all" };
    const first = search.prepare([envA, envB], "needle", scope, null);
    const firstPlan = registry.get(first.plan);
    const round = nextThreadSearchRound(null, first.selection, firstPlan.participants);
    const initial = registry.get(search.results(first.key));
    expect(initial.outcomes).toEqual([
      {
        environmentId: envA,
        state: "answered",
        coverage: { messages: "trigram", window: "overflow" },
      },
      { environmentId: envB, state: "failed", retrying: false },
    ]);
    expect(summarizeThreadSearch(initial.outcomes)).toEqual({
      planned: 2,
      pending: 0,
      answered: 1,
      missing: 1,
      failed: false,
      partial: true,
    });
    expect(countA).toBe(1);
    expect(countB).toBe(1);

    // Retrying envB refreshes only envB without re-querying envA.
    failB = false;
    search.retry(registry, first.key, firstPlan.scopeKey, envB);
    const retried = registry.get(search.results(first.key));
    expect(countA).toBe(1);
    expect(countB).toBe(2);
    expect(retried.outcomes).toEqual([
      {
        environmentId: envA,
        state: "answered",
        coverage: { messages: "trigram", window: "overflow" },
      },
      {
        environmentId: envB,
        state: "answered",
        coverage: { messages: "trigram", window: "within" },
      },
    ]);

    // If envB disconnects mid-round, it stays in the denominator as unavailable.
    const disconnected = search.prepare([envA], "needle", scope, round);
    const afterDrop = registry.get(search.results(disconnected.key));
    expect(afterDrop.outcomes).toEqual([
      {
        environmentId: envA,
        state: "answered",
        coverage: { messages: "trigram", window: "overflow" },
      },
      { environmentId: envB, state: "unavailable" },
    ]);
  } finally {
    registry.dispose();
  }
});

it("describes partial failures alongside coverage limits, respects titlesOnly, and scopes visibleThreadSearch", () => {
  const status: ThreadSearchStatus = {
    key: "k1",
    outcomes: [
      {
        environmentId: envA,
        state: "answered",
        coverage: { messages: "trigram", window: "overflow", hitCap: true },
      },
      { environmentId: envB, state: "failed", retrying: false },
    ],
    summary: summarizeThreadSearch([
      {
        environmentId: envA,
        state: "answered",
        coverage: { messages: "trigram", window: "overflow", hitCap: true },
      },
      { environmentId: envB, state: "failed", retrying: false },
    ]),
    labels: new Map([
      [envA, "MacBook"],
      [envB, "BuildBox"],
    ]),
    titlesOnly: false,
    queryLimited: false,
    retry: () => {},
  };
  const notice = describeThreadSearchStatus({ status, isPending: false });
  expect(notice).not.toBeNull();
  expect(notice?.tone).toBe("warning");
  expect(notice?.summary).toContain("1 of 2 environments");
  expect(notice?.retryableEnvironmentIds).toEqual([envB]);
  expect(notice?.details).toHaveLength(2);
  expect(notice?.details[0]?.text).toContain("Older message candidates were skipped");
  expect(notice?.details[0]?.text).toContain("Reached the message hit limit");
  expect(notice?.details[1]?.canRetry).toBe(true);

  // titlesOnly suppresses message-window warnings and missing-coverage warnings.
  const titlesOnlyStatus: ThreadSearchStatus = {
    ...status,
    outcomes: [{ environmentId: envA, state: "answered" }],
    summary: summarizeThreadSearch([{ environmentId: envA, state: "answered" }]),
    titlesOnly: true,
  };
  expect(
    describeThreadSearchStatus({ status: titlesOnlyStatus, isPending: false, titlesOnly: true }),
  ).toBeNull();

  // Merging two statuses combines their outcomes and retry routing.
  const merged = mergeThreadSearchStatuses([
    { ...titlesOnlyStatus, key: "a" },
    {
      ...titlesOnlyStatus,
      key: "b",
      outcomes: [
        {
          environmentId: envB,
          state: "answered",
          coverage: { messages: "skipped", olderTitlesLimited: true },
        },
      ],
      summary: summarizeThreadSearch([
        {
          environmentId: envB,
          state: "answered",
          coverage: { messages: "skipped", olderTitlesLimited: true },
        },
      ]),
    },
  ]);
  expect(merged?.outcomes.map((item) => item.environmentId)).toEqual([envA, envB]);
  expect(
    describeThreadSearchStatus({ status: merged, isPending: false, titlesOnly: true })?.summary,
  ).toContain("Older settled thread titles were capped");

  // visibleThreadSearch refuses to reuse results from a different scopeKey.
  const prev = { key: "k1", scopeKey: "scope-1", query: "egret", matches: [] };
  expect(visibleThreadSearch("egret nest", null, prev, "scope-1")).toBe(prev);
  expect(visibleThreadSearch("egret nest", null, prev, "scope-2")).toBeNull();
});
