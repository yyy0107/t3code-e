import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { mSource, type M } from "gt-i18n";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { editedThreadGroup, groupDraft, threadGroupEdits } from "../threadGroupEditor.ts";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import { threadGroupEditTargets } from "./threadGroups.ts";
import { sortActiveThreadsByOrderKey } from "./threadSort.ts";
import { resolveThreadProviderInstance } from "./threadProviderInstance.ts";
// Import through the same entry as the apps so threadList.ts initializes before threadListLayout.ts.
import {
  advanceProjectFolderVisibleLimit,
  buildThreadListItems,
  buildThreadListRowItems,
  changeThreadSwipe,
  DEFAULT_THREAD_SWIPES,
  getThreadListOrderedSection,
  moveSidebarSectionOrder,
  normalizeSidebarSectionOrder,
  partitionThreadList,
  PROJECT_FOLDER_PAGE_COUNT,
  PROJECT_FOLDER_PREVIEW_COUNT,
  projectFolderMoreCount,
  pruneCollapsedProjectFolderLimits,
  reorderSidebarSectionOrder,
  resolveSidebarLayoutMode,
  resolveThreadGroupHeadingAction,
  resolveThreadListProviderStack,
  resolveThreadSwipeButtons,
  sliceProjectFolderThreads,
  threadGroupHeadingsEqual,
  threadListRowsAreEqual,
  threadTitleActions,
  type ThreadListItem,
} from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

it("offers the matching pin action in the title menu only for eligible threads", () => {
  const thread = active!;
  expect(threadTitleActions(thread, NOW)?.pin).toBe("pinThread");
  expect(threadTitleActions({ ...thread, pinnedAt: NOW }, NOW)?.pin).toBe("unpinThread");
  expect(threadTitleActions({ ...thread, archivedAt: NOW }, NOW)).toBeNull();
});

it("keeps flat project-folder rows in send order when threads share a hidden group", () => {
  const group = { id: "group-a", name: "Alpha" };
  const at = (minute: number) => `2026-06-01T00:0${minute}:00.000Z`;
  const thread = (id: string, sentAt: string, inGroup: boolean) => ({
    ...active!,
    id: ThreadId.make(id),
    createdAt: at(0),
    latestUserAuthoredMessageAt: sentAt,
    group: inGroup ? group : null,
  });
  const { activeThreads } = partitionThreadList({
    threads: [
      thread("older-grouped", at(1), true),
      thread("latest", at(3), false),
      thread("middle-grouped", at(2), true),
    ],
    now: NOW,
    sortActiveBySend: true,
    isWorking: () => false,
  });
  expect(activeThreads.map((row) => row.id)).toEqual(["latest", "middle-grouped", "older-grouped"]);
});

it("swaps Snooze into full swipe without promoting the second button when snooze is gated", () => {
  const swipes = changeThreadSwipe(DEFAULT_THREAD_SWIPES, "full", "snooze");
  expect(swipes).toEqual({ full: "snooze", secondary: "settle" });
  const defaults = { primary: "settle", secondary: "snooze" } as const;
  expect(resolveThreadSwipeButtons(defaults, swipes, active!, true, true)).toEqual({
    primary: "snooze",
    secondary: "settle",
  });
  const copy = changeThreadSwipe(swipes, "secondary", "copy-thread");
  const gated = { primary: "settle", secondary: null } as const;
  expect(resolveThreadSwipeButtons(gated, copy, active!, true, true)).toEqual({
    primary: null,
    secondary: "copy-thread",
  });
  expect(resolveThreadSwipeButtons(gated, copy, active!, false, true)).toEqual({
    primary: null,
    secondary: null,
  });
  const wake = { primary: "unsnooze", secondary: null } as const;
  expect(resolveThreadSwipeButtons(wake, swipes, active!, true, true)).toEqual(wake);
});

describe("buildThreadListItems", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === working!.id,
      workingShelfExpanded: true,
      settledShelfExpanded: false,
      selectedThreadKey: `${settledOpen!.environmentId}:${settledOpen!.id}`,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      [pinned!.id, "card", true],
      [active!.id, "card", false],
      [working!.id, "card", false],
      [settledOpen!.id, "slim", false],
    ]);
    expect(layout).toMatchObject({
      workingCount: 1,
      workingShelfHeaderIndex: 2,
      snoozedShelfHeaderIndex: null,
      settledCount: 2,
      settledShelfHeaderIndex: 3,
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "list-thread" ? row.item.thread.id : row.type))).toEqual(
      [
        pinned!.id,
        "list-working-shelf",
        working!.id,
        active!.id,
        "list-settled-shelf",
        settledOpen!.id,
      ],
    );
  });

  it("lays out collapsible group headings and shares snooze wake labels", () => {
    const groupA = { id: "group-a", name: "Alpha" };
    const icon = { kind: "lucide", name: "bug", color: "red" } as const;
    const groupB = { id: "group-b", name: "Beta" };
    const wakeAt = "2026-06-03T09:00:00.000Z";
    const threads = [
      {
        ...settledOther!,
        id: ThreadId.make("archived"),
        archivedAt: NOW,
        group: { ...groupA, icon: { ...icon, name: "star" } },
      },
      {
        ...settledOther!,
        id: ThreadId.make("hidden"),
        environmentId: EnvironmentId.make("hidden"),
        group: { ...groupA, icon },
      },
      { ...active!, group: groupA, pullRequests: working!.pullRequests },
      {
        ...working!,
        group: groupA,
        pullRequests: [...working!.pullRequests, ...pinned!.pullRequests],
      },
      { ...pinned!, pinnedAt: null, group: null },
      {
        ...settledOther!,
        id: settledOpen!.id,
        snoozedUntil: wakeAt,
        group: groupB,
      },
      {
        ...settledOther!,
        snoozedUntil: wakeAt,
        group: groupB,
      },
    ];
    const selectedKey = `${settledOpen!.environmentId}:${settledOpen!.id}`;
    const layout = buildThreadListItems({
      threads,
      environmentId: active!.environmentId,
      searchQuery: "",
      now: NOW,
      snoozedShelfExpanded: true,
      selectedThreadKey: selectedKey,
      toggledGroupKeys: new Set([groupA.id]),
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      snoozedShelfExpanded: true,
      snoozeLabelNow: NOW,
    });

    const heading = layout.groupHeadings![0]!.heading;

    expect(heading.group.icon).toEqual(icon);
    expect(threadGroupEditTargets(threads, groupA.id).map((thread) => thread.id)).toEqual([
      "hidden",
      active!.id,
      working!.id,
    ]);
    const draft = groupDraft(groupA, threads);
    expect(editedThreadGroup({ ...draft, name: "Renamed" })?.icon).toEqual(icon);
    expect(editedThreadGroup({ ...draft, iconName: undefined })).toEqual(groupA);
    const live = { ...groupA, name: "Remote", icon: { ...icon, name: "star" } };
    const members = [{ ...active!, group: live }];
    expect(threadGroupEdits({ ...draft, name: "Local" }, members)[0]?.group).toEqual({
      ...live,
      name: "Local",
    });
    expect(threadGroupEdits({ ...draft, iconName: undefined }, members)[0]?.group).toEqual({
      id: groupA.id,
      name: live.name,
    });
    expect(threadGroupHeadingsEqual(heading, { ...heading, group: groupA })).toBe(false);
    expect(rows[0]).toMatchObject({ heading: { pullRequestCount: 2 } });
    // Active groupA is toggled collapsed (no selected thread -> 0 rows under its heading).
    // Snoozed groupB starts collapsed, keeping only the selected thread with groupEnd/groupActive.
    expect(
      rows.map((row) =>
        row.type === "list-group"
          ? `group:${row.heading.section}:${row.heading.group.id}:${row.heading.collapsed}:${row.sharedWakeLabelText !== undefined}`
          : row.type === "list-thread"
            ? `${row.item.thread.id}:end=${row.item.groupEnd === true}:active=${row.item.groupActive === true}:wake=${row.snoozeWakeLabelText !== undefined}:div=${row.showTrailingDivider}`
            : row.type,
      ),
    ).toEqual([
      "group:active:group-a:true:false",
      `${pinned!.id}:end=false:active=false:wake=false:div=false`,
      "list-snoozed-shelf",
      "group:snoozed:group-b:true:true",
      `${settledOpen!.id}:end=true:active=true:wake=false:div=false`,
    ]);
  });

  it("sorts pinned and active threads once per shell update for move order and layout", () => {
    const at = (minute: number) => `2026-06-01T${String(minute).padStart(2, "0")}:00:00.000Z`;
    // Only the section sorts read order keys here, so key reads count sort passes.
    const keyReads = { pinned: 0, active: 0 };
    const threads = Array.from({ length: 12 }, (_, index) =>
      Object.defineProperties(
        {
          ...active!,
          id: ThreadId.make(`thread-${index}`),
          createdAt: at(index),
          updatedAt: at(index),
          pinnedAt: index < 4 ? at(index) : null,
          settledOverride: index >= 9 ? ("settled" as const) : null,
        },
        {
          pinOrderKey: { get: () => (keyReads.pinned++, null) },
          activeOrderKey: { get: () => (keyReads.active++, null) },
        },
      ),
    );
    const shellUpdate = (input: typeof threads) => {
      keyReads.pinned = 0;
      keyReads.active = 0;
      const order = [
        ...getThreadListOrderedSection({ threads: input, section: "pinned", now: NOW }),
        ...getThreadListOrderedSection({ threads: input, section: "active", now: NOW }),
      ];
      const layout = buildThreadListItems({
        threads: input,
        environmentId: null,
        searchQuery: "",
        now: NOW,
      });
      return { order, layout, reads: { ...keyReads } };
    };
    shellUpdate(threads);
    const updated = threads.map((thread) =>
      thread.id === "thread-6" ? { ...thread, title: "Renamed" } : thread,
    );
    const { order, layout, reads } = shellUpdate(updated);
    keyReads.active = 0;
    sortActiveThreadsByOrderKey(updated.slice(4, 9), undefined, updated);
    expect(
      [reads.pinned, reads.active],
      "order key reads by pinned and active sorts for one shell update",
    ).toEqual([0, keyReads.active]);
    expect(layout.items.slice(0, order.length).map((item) => item.thread)).toEqual(order);
  });
});

it("runs a group heading's Pin and Snooze on the group's current threads", () => {
  const group = { id: "group-a", name: "Alpha" };
  const pinnedAt = "2026-06-01T00:00:00.000Z";
  const threads = [
    { ...pinned!, pinnedAt, group },
    { ...active!, group },
    // Pinned on a machine the list filters out: it would keep the group in Pinned.
    { ...settledOther!, environmentId: EnvironmentId.make("hidden"), pinnedAt, group },
  ];
  const headingIn = (environmentId: EnvironmentId | null, list = threads) =>
    buildThreadListItems({ threads: list, environmentId, searchQuery: "", now: NOW })
      .groupHeadings![0]!.heading;
  const ids = (plan: ReturnType<typeof resolveThreadGroupHeadingAction>) =>
    "threads" in plan ? [plan.kind, plan.threads.map((thread) => thread.id)] : [plan.kind];

  const pinnedHeading = headingIn(active!.environmentId);
  expect(pinnedHeading.section).toBe("pinned");
  expect(
    ids(
      resolveThreadGroupHeadingAction({ heading: pinnedHeading, action: "pin", threads, now: NOW }),
    ),
  ).toEqual(["unpin", [pinned!.id, settledOther!.id]]);

  const unpinned = threads.slice(0, 2).map((thread) => ({ ...thread, pinnedAt: null }));
  const activeHeading = headingIn(null, unpinned);
  expect(
    ids(
      resolveThreadGroupHeadingAction({
        heading: activeHeading,
        action: "pin",
        threads: unpinned,
        now: NOW,
      }),
    ),
  ).toEqual(["pin", activeHeading.threadKeys.map((key) => key.split(":")[1])]);
  // A thread that left the group since the heading rendered is not changed.
  expect(
    ids(
      resolveThreadGroupHeadingAction({
        heading: activeHeading,
        action: "settle",
        threads: [unpinned[0]!, { ...unpinned[1]!, group: null }],
        now: NOW,
      }),
    ),
  ).toEqual(["settle", [unpinned[0]!.id]]);
  // The first snooze has expired, but the second thread moved to Snoozed while the picker was open.
  expect(
    ids(
      resolveThreadGroupHeadingAction({
        heading: activeHeading,
        action: "snooze",
        threads: [
          { ...unpinned[0]!, snoozedUntil: NOW },
          { ...unpinned[1]!, snoozedAt: NOW, snoozedUntil: "2026-06-03T00:00:00.000Z" },
        ],
        now: NOW,
      }),
    ),
  ).toEqual(["snooze", [unpinned[0]!.id]]);
  expect(
    resolveThreadGroupHeadingAction({
      heading: activeHeading,
      action: "snooze",
      threads: [unpinned[0]!, { ...unpinned[1]!, hasPendingApprovals: true }],
      now: NOW,
    }),
  ).toMatchObject({ kind: "cannot-snooze", thread: { id: active!.id } });
  expect(
    resolveThreadGroupHeadingAction({
      heading: activeHeading,
      action: "snooze",
      threads: [unpinned[0]!, { ...unpinned[1]!, pendingGuestMessageCount: 1 }],
      now: NOW,
    }),
  ).toMatchObject({
    kind: "cannot-snooze",
    reason: "A guest sent this thread a message. Review it before snoozing the thread.",
  });
});

describe("buildThreadListRowItems time labels", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the clock and the shell's status on every build", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const ago = (clock: string) => `2026-06-01T${clock}:00.000Z`;
    const thread = {
      ...settledOther!,
      latestRun: null,
      runtime: null,
      settledAt: ago("22:30"),
      latestUserMessageAt: null,
      updatedAt: ago("23:55"),
    };
    const row = (
      shell: ThreadListItem["thread"],
      extra: Partial<ThreadListItem> = {},
    ): ThreadListItem => ({
      thread: shell,
      variant: "card",
      snoozed: false,
      pinned: false,
      wokeAt: null,
      isLast: false,
      ...extra,
    });
    const labels = (items: ReadonlyArray<ThreadListItem>, resolve: M = mSource) =>
      buildThreadListRowItems({ items, pendingTasks: [], resolve }).map((entry) =>
        entry.type === "list-thread" ? entry.timeLabel : entry.type,
      );

    expect(
      labels([
        row(thread),
        row(thread, { variant: "slim" }),
        row(thread, { variant: "slim", snoozed: true }),
        row(thread, { wokeAt: ago("23:59") }),
        row({ ...thread, updatedAt: "", createdAt: "bad" }),
      ]),
    ).toEqual(["5m", "1h", "5m", "", ""]);

    vi.setSystemTime(Date.parse(NOW) + 60_000);
    expect(labels([row(thread)])).toEqual(["6m"]);
    expect(labels([row(thread)], ((message) => `x${mSource(message)}`) as M)).toEqual(["x6m"]);
    expect(labels([row({ ...thread, hasPendingApprovals: true })])).toEqual([""]);
  });

  const tickRows = (minute: number, threads: ReadonlyArray<ThreadListItem["thread"]>) => {
    const now = `2026-06-02T00:${String(minute).padStart(2, "0")}:00.000Z`;
    vi.setSystemTime(Date.parse(now));
    const items = threads.map((thread): ThreadListItem => ({
      thread,
      variant: thread.settledAt === null ? "card" : "slim",
      snoozed: thread.snoozedUntil != null,
      pinned: false,
      wokeAt: null,
      isLast: false,
    }));
    return buildThreadListRowItems({
      items,
      pendingTasks: [],
      snoozeLabelNow: now,
    });
  };
  const invalidatedRows = (
    before: ReturnType<typeof tickRows>,
    after: ReturnType<typeof tickRows>,
  ) => after.filter((row, index) => !threadListRowsAreEqual(before[index]!, row)).length;

  it("keeps snoozable rows with unchanged labels equal across minute ticks", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const hoursAgo = (hours: number) =>
      `2026-06-01T${String(24 - hours).padStart(2, "0")}:00:00.000Z`;
    const quiet = { ...settledOther!, latestRun: null, runtime: null, latestUserMessageAt: null };
    const threads = Array.from({ length: 6 }, (_, index) => ({
      ...quiet,
      id: ThreadId.make(`quiet-${index}`),
      updatedAt: hoursAgo(2 + index),
      settledAt: index % 2 === 0 ? null : hoursAgo(3 + index),
    }));
    let previous = tickRows(0, threads);
    let invalidated = 0;
    for (let minute = 1; minute <= 10; minute += 1) {
      const next = tickRows(minute, threads);
      invalidated += invalidatedRows(previous, next);
      previous = next;
    }
    expect(invalidated, "rows invalidated by minute ticks with unchanged labels").toBe(0);
  });

  it("still invalidates rows whose time or wake label changes on a minute tick", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const quiet = { ...settledOther!, latestRun: null, runtime: null, latestUserMessageAt: null };
    const threads = [
      {
        ...quiet,
        id: ThreadId.make("recent"),
        settledAt: null,
        updatedAt: "2026-06-01T23:55:00.000Z",
      },
      {
        ...quiet,
        id: ThreadId.make("waking"),
        settledAt: null,
        updatedAt: "2026-06-01T20:00:00.000Z",
        snoozedUntil: "2026-06-02T00:05:00.000Z",
      },
    ];
    const before = tickRows(0, threads);
    const after = tickRows(1, threads);
    expect(
      after.map((row) =>
        row.type === "list-thread" ? [row.timeLabel, row.snoozeWakeLabelText] : [],
      ),
    ).toEqual([
      ["6m", undefined],
      ["", "4m"],
    ]);
    expect(
      before.map((row) => (row.type === "list-thread" ? row.snoozeWakeLabelText : "")),
    ).toEqual([undefined, "5m"]);
    expect(invalidatedRows(before, after)).toBe(2);
  });
});

describe("project folder pagination", () => {
  it("shows 5 threads initially, reveals 5 at a time, and resets on Show less or collapse", () => {
    expect(PROJECT_FOLDER_PREVIEW_COUNT).toBe(5);
    expect(PROJECT_FOLDER_PAGE_COUNT).toBe(5);
    const items = Array.from({ length: 12 }, (_, index) => `t${index}`);
    let limits: ReadonlyMap<string, number> = new Map();

    const first = sliceProjectFolderThreads({
      threads: items,
      collapsed: false,
      visibleLimit: limits.get("alpha"),
      isSelected: () => false,
    });
    expect(first.threads).toEqual(items.slice(0, 5));
    expect(first.hiddenThreads).toEqual(items.slice(5));
    expect(projectFolderMoreCount(first.hiddenThreads.length)).toBe(5);
    expect(first.canShowLess).toBe(false);

    limits = advanceProjectFolderVisibleLimit(limits, "alpha", first.nextVisibleLimit);
    const second = sliceProjectFolderThreads({
      threads: items,
      collapsed: false,
      visibleLimit: limits.get("alpha"),
      isSelected: () => false,
    });
    expect(second.threads).toEqual(items.slice(0, 10));
    expect(second.hiddenThreads).toEqual(items.slice(10));
    expect(projectFolderMoreCount(second.hiddenThreads.length)).toBe(2);
    expect(second.canShowLess).toBe(false);

    limits = advanceProjectFolderVisibleLimit(limits, "alpha", second.nextVisibleLimit);
    const third = sliceProjectFolderThreads({
      threads: items,
      collapsed: false,
      visibleLimit: limits.get("alpha"),
      isSelected: () => false,
    });
    expect(third.threads).toEqual(items);
    expect(third.hiddenThreads).toEqual([]);
    expect(third.canShowLess).toBe(true);

    // Collapsing prunes the stored limit so re-expanding starts at 5 again.
    const pruned = pruneCollapsedProjectFolderLimits(limits, new Set(["alpha"]));
    expect(pruned.has("alpha")).toBe(false);

    // Show less also resets to the initial 5 threads.
    const reset = advanceProjectFolderVisibleLimit(limits, "alpha", null);
    expect(reset.has("alpha")).toBe(false);
  });

  it("reveals 5 hidden threads even when the selected thread sits inside the next page", () => {
    const items = Array.from({ length: 11 }, (_, index) => `t${index}`);
    const isSelected = (id: string) => id === "t8";

    const first = sliceProjectFolderThreads({
      threads: items,
      collapsed: false,
      visibleLimit: undefined,
      isSelected,
    });
    expect(first.threads).toEqual(["t0", "t1", "t2", "t3", "t4", "t8"]);
    expect(first.hiddenThreads).toEqual(["t5", "t6", "t7", "t9", "t10"]);
    expect(projectFolderMoreCount(first.hiddenThreads.length)).toBe(5);

    const second = sliceProjectFolderThreads({
      threads: items,
      collapsed: false,
      visibleLimit: first.nextVisibleLimit,
      isSelected,
    });
    expect(second.threads).toEqual(items);
    expect(second.hiddenThreads).toEqual([]);
    expect(second.canShowLess).toBe(true);
  });

  it("wires paged project folder more rows through buildThreadListItems and row equality", () => {
    const threads = Array.from({ length: 12 }, (_, index) => ({
      ...active!,
      id: ThreadId.make(`folder-thread-${String(index).padStart(2, "0")}`),
      createdAt: "2026-06-01T00:00:00.000Z",
      latestUserAuthoredMessageAt: `2026-06-01T00:${String(30 - index).padStart(2, "0")}:00.000Z`,
    }));
    const groups = [
      {
        key: "proj-a",
        memberProjectRefs: [{ environmentId: active!.environmentId, projectId: active!.projectId }],
      },
    ];
    const layout1 = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: {
        groups,
        collapsedKeys: new Set(),
        visibleLimitByKey: new Map(),
      },
    });
    expect(layout1.items.map((item) => item.thread.id)).toHaveLength(5);
    expect(layout1.projectFolders?.[0]).toMatchObject({
      rowCount: 5,
      hiddenCount: 7,
      canShowLess: false,
      nextVisibleLimit: 10,
    });
    const rows1 = buildThreadListRowItems({ ...layout1, pendingTasks: [] });
    const folder1 = rows1.find((row) => row.type === "list-project-folder");
    expect(folder1).toMatchObject({ totalCount: 12, hiddenCount: 7 });
    const more1 = rows1.find((row) => row.type === "list-project-folder-more");
    expect(more1).toMatchObject({ hiddenCount: 7, nextVisibleLimit: 10 });

    const layout2 = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: {
        groups,
        collapsedKeys: new Set(),
        visibleLimitByKey: new Map([["proj-a", more1!.nextVisibleLimit]]),
      },
    });
    expect(layout2.items.map((item) => item.thread.id)).toHaveLength(10);
    const rows2 = buildThreadListRowItems({ ...layout2, pendingTasks: [] });
    const more2 = rows2.find((row) => row.type === "list-project-folder-more");
    expect(more2).toMatchObject({ hiddenCount: 2, nextVisibleLimit: 15 });
    expect(threadListRowsAreEqual(more1!, more2!)).toBe(false);
  });

  it("sorts project-folder threads by latest activity to match displayed row timestamps", () => {
    const earlierSendLaterActivity = {
      ...active!,
      id: ThreadId.make("earlier-send-newer-reply"),
      createdAt: "2026-06-01T00:00:00.000Z",
      latestUserAuthoredMessageAt: "2026-06-01T00:10:00.000Z",
      latestUserMessageAt: "2026-06-01T00:10:00.000Z",
      updatedAt: "2026-06-01T00:25:00.000Z",
      latestRun: {
        ...working!.latestRun!,
        status: "completed" as const,
        requestedAt: "2026-06-01T00:10:00.000Z",
        startedAt: "2026-06-01T00:10:01.000Z",
        completedAt: "2026-06-01T00:25:00.000Z",
        errorMessage: null,
      },
    };
    const newerSendEarlierActivity = {
      ...active!,
      id: ThreadId.make("newer-send-older-reply"),
      createdAt: "2026-06-01T00:00:00.000Z",
      latestUserAuthoredMessageAt: "2026-06-01T00:20:00.000Z",
      latestUserMessageAt: "2026-06-01T00:20:00.000Z",
      updatedAt: "2026-06-01T00:20:00.000Z",
      latestRun: null,
    };
    const layout = buildThreadListItems({
      threads: [newerSendEarlierActivity, earlierSendLaterActivity],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: {
        groups: [
          {
            key: "proj-a",
            memberProjectRefs: [
              { environmentId: active!.environmentId, projectId: active!.projectId },
            ],
          },
        ],
        collapsedKeys: new Set(),
        visibleLimitByKey: new Map(),
      },
    });
    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "earlier-send-newer-reply",
      "newer-send-older-reply",
    ]);
  });
});

describe("provider instance fallback resolution", () => {
  const threadWithInstance = (instanceId: string, history: ReadonlyArray<string> = []) => ({
    ...active!,
    runtime: null,
    modelSelection: {
      ...active!.modelSelection,
      instanceId: ProviderInstanceId.make(instanceId),
    },
    providerInstanceHistory: history.map((id) => ProviderInstanceId.make(id)),
  });

  it("infers built-in drivers when server providers have not hydrated yet or omit an instance", () => {
    expect(resolveThreadProviderInstance(undefined, threadWithInstance("antigravity"))).toEqual({
      driverKind: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      accentColor: undefined,
      showBadge: false,
    });
    expect(resolveThreadProviderInstance([], threadWithInstance("codex_work"))).toEqual({
      driverKind: ProviderDriverKind.make("codex"),
      displayName: "Codex Work",
      accentColor: undefined,
      showBadge: false,
    });
    expect(resolveThreadProviderInstance(undefined, threadWithInstance("custom-bot"))).toBeNull();
    expect(
      resolveThreadListProviderStack(
        threadWithInstance("codex_2", ["antigravity", "claudeAgent"]),
        undefined,
      ).map((entry) => entry.driver),
    ).toEqual(["antigravity", "claudeAgent", "codex"]);
  });

  it("prefers live provider snapshots over inferred fallbacks", () => {
    const providers = [
      {
        instanceId: ProviderInstanceId.make("codex_work"),
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        displayName: "Work Claude",
        accentColor: "#22c55e",
        iconUrl: undefined,
      },
    ];
    expect(resolveThreadProviderInstance(providers, threadWithInstance("codex_work"))).toEqual({
      driverKind: ProviderDriverKind.make("claudeAgent"),
      displayName: "Work Claude",
      initials: "WC",
      accentColor: "#22c55e",
      showBadge: true,
    });
  });
});

describe("sections sidebar mode", () => {
  it("resolves layout modes and normalizes/reorders custom section order", () => {
    expect(resolveSidebarLayoutMode({ sidebarLayoutMode: null, boringSidebarEnabled: false })).toBe(
      "timeline",
    );
    expect(resolveSidebarLayoutMode({ sidebarLayoutMode: null, boringSidebarEnabled: true })).toBe(
      "projects",
    );
    expect(
      resolveSidebarLayoutMode({ sidebarLayoutMode: "sections", boringSidebarEnabled: false }),
    ).toBe("sections");
    expect(normalizeSidebarSectionOrder(["recent", "unknown", "recent"])).toEqual([
      "recent",
      "pinned",
      "projects",
    ]);
    expect(
      reorderSidebarSectionOrder(["pinned", "projects", "recent"], "recent", "pinned"),
    ).toEqual(["recent", "pinned", "projects"]);
    expect(moveSidebarSectionOrder(["pinned", "projects", "recent"], "projects", "up")).toEqual([
      "projects",
      "pinned",
      "recent",
    ]);
  });

  it("places pinned, non-scratch project folders, and scratch recent threads in custom order", () => {
    const scratchProjectId = ProjectId.make("project-scratch");
    const scratchThread = {
      ...active!,
      id: ThreadId.make("scratch-recent-1"),
      projectId: scratchProjectId,
      pinnedAt: null,
    };
    const pinnedScratch = {
      ...pinned!,
      id: ThreadId.make("scratch-pinned-1"),
      projectId: scratchProjectId,
      pinnedAt: "2026-06-01T10:00:00.000Z",
    };
    const projectThread = {
      ...working!,
      id: ThreadId.make("project-active-1"),
      pinnedAt: null,
    };
    const scratchKeys = new Set([`${scratchThread.environmentId}:${scratchProjectId}`]);
    const layout = buildThreadListItems({
      threads: [projectThread, scratchThread, pinnedScratch],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: {
        groups: [
          {
            key: "proj-a",
            memberProjectRefs: [
              { environmentId: projectThread.environmentId, projectId: projectThread.projectId },
            ],
          },
        ],
        collapsedKeys: new Set(),
        visibleLimitByKey: new Map(),
      },
      sections: {
        order: ["recent", "pinned", "projects"],
        scratchProjectKeys: scratchKeys,
      },
    });
    const rows = buildThreadListRowItems({ ...layout, pendingTasks: [] });
    expect(rows.map((row) => row.key)).toEqual([
      "list-section-header:recent",
      `list-thread:${scratchThread.environmentId}:scratch-recent-1`,
      "list-section-header:pinned",
      `list-thread:${pinnedScratch.environmentId}:scratch-pinned-1`,
      "list-section-header:projects",
      "list-project-folder:proj-a",
      `list-thread:${projectThread.environmentId}:project-active-1`,
    ]);
    const recentRow = rows[1]!;
    expect(recentRow.type === "list-thread" && recentRow.item.recent).toBe(true);
    expect(rows[0]).toMatchObject({
      type: "list-section-header",
      section: "recent",
      canMoveUp: false,
      canMoveDown: true,
    });
    expect(rows[2]).toMatchObject({
      type: "list-section-header",
      section: "pinned",
      canMoveUp: true,
      canMoveDown: true,
    });
    expect(rows[4]).toMatchObject({
      type: "list-section-header",
      section: "projects",
      canMoveUp: true,
      canMoveDown: false,
    });
  });

  it("paginates Recent threads and keeps selected thread visible when a section collapses", () => {
    const scratchProjectId = ProjectId.make("project-scratch");
    const scratchThreads = Array.from({ length: 7 }, (_, index) => ({
      ...active!,
      id: ThreadId.make(`recent-${index}`),
      projectId: scratchProjectId,
      createdAt: "2026-06-01T00:00:00.000Z",
      latestUserAuthoredMessageAt: `2026-06-01T00:${String(30 - index).padStart(2, "0")}:00.000Z`,
      updatedAt: `2026-06-01T00:${String(30 - index).padStart(2, "0")}:00.000Z`,
    }));
    const scratchKeys = new Set([`${active!.environmentId}:${scratchProjectId}`]);
    const expanded = buildThreadListItems({
      threads: scratchThreads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: { groups: [], collapsedKeys: new Set(), visibleLimitByKey: new Map() },
      sections: { order: ["pinned", "projects", "recent"], scratchProjectKeys: scratchKeys },
    });
    const expandedRows = buildThreadListRowItems({ ...expanded, pendingTasks: [] });
    expect(expandedRows.filter((row) => row.type === "list-thread")).toHaveLength(5);
    expect(expandedRows.at(-1)).toMatchObject({
      type: "list-section-more",
      section: "recent",
      hiddenCount: 2,
      nextVisibleLimit: 10,
    });

    const collapsed = buildThreadListItems({
      threads: scratchThreads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      selectedThreadKey: `${active!.environmentId}:recent-6`,
      projectFolders: { groups: [], collapsedKeys: new Set(), visibleLimitByKey: new Map() },
      sections: {
        order: ["pinned", "projects", "recent"],
        scratchProjectKeys: scratchKeys,
        collapsedSections: new Set(["recent"]),
      },
    });
    expect(collapsed.items.map((item) => item.thread.id)).toEqual(["recent-6"]);
    expect(collapsed.sectionBlocks?.[0]).toMatchObject({
      section: "recent",
      collapsed: true,
      hiddenCount: 6,
    });
  });

  it("shows 3 projects by default in the Projects section and paginates the rest", () => {
    const projectIds = Array.from({ length: 6 }, (_, index) => ProjectId.make(`proj-${index}`));
    const projectThreads = projectIds.map((projectId, index) => ({
      ...active!,
      id: ThreadId.make(`proj-thread-${index}`),
      hasPendingUserInput: false,
      hasPendingApprovals: index === 3,
      projectId,
      pinnedAt: null,
    }));
    const groups = projectIds.map((projectId, index) => ({
      key: `project-${index}`,
      memberProjectRefs: [{ environmentId: active!.environmentId, projectId }],
    }));

    const firstLayout = buildThreadListItems({
      threads: projectThreads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: { groups, collapsedKeys: new Set(), visibleLimitByKey: new Map() },
      sections: { order: ["pinned", "projects", "recent"], scratchProjectKeys: new Set() },
    });
    expect(firstLayout.attentionCount).toBe(1);
    const filtered = buildThreadListItems({
      threads: projectThreads,
      environmentId: null,
      searchQuery: "",
      attentionOnly: true,
      now: NOW,
      projectFolders: {
        groups,
        collapsedKeys: new Set(["project-3"]),
        visibleLimitByKey: new Map(),
      },
      sections: { order: ["recent", "projects", "pinned"], scratchProjectKeys: new Set() },
      selectedThreadKey: `${active!.environmentId}:${projectThreads[0]!.id}`,
    });
    expect(filtered.items.map((item) => [item.thread.id, item.attentionReason])).toEqual([
      [projectThreads[3]!.id, "approval"],
    ]);
    expect(buildThreadListRowItems({ ...filtered, pendingTasks: [] })).toHaveLength(1);
    const firstRows = buildThreadListRowItems({ ...firstLayout, pendingTasks: [] });
    expect(
      firstRows.filter((row) => row.type === "list-project-folder").map((row) => row.folderKey),
    ).toEqual(["project-0", "project-1", "project-2"]);
    const moreRow = firstRows.find((row) => row.type === "list-section-more");
    expect(moreRow).toMatchObject({
      type: "list-section-more",
      section: "projects",
      hiddenCount: 3,
      nextVisibleLimit: 8,
    });

    const expandedLayout = buildThreadListItems({
      threads: projectThreads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: { groups, collapsedKeys: new Set(), visibleLimitByKey: new Map() },
      sections: {
        order: ["pinned", "projects", "recent"],
        scratchProjectKeys: new Set(),
        projectsVisibleLimit: moreRow!.nextVisibleLimit,
      },
    });
    const expandedRows = buildThreadListRowItems({ ...expandedLayout, pendingTasks: [] });
    expect(
      expandedRows.filter((row) => row.type === "list-project-folder").map((row) => row.folderKey),
    ).toEqual(["project-0", "project-1", "project-2", "project-3", "project-4", "project-5"]);
    expect(expandedRows.find((row) => row.type === "list-section-more")).toMatchObject({
      section: "projects",
      hiddenCount: 0,
    });
  });

  it("filters threads by status (attention, working, completed, draft, snoozed) and reports counts", () => {
    const base = {
      ...settledOther!,
      pinnedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedAt: null,
      snoozedUntil: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
      pendingGuestMessageCount: 0,
      runtime: null,
      latestRun: null,
      latestUserMessageAt: null,
      pendingUserInputAt: null,
    };
    const runningThread = {
      ...base,
      id: ThreadId.make("working-thread"),
      title: "Build release",
      runtime: {
        status: "running" as const,
        activeRunId: null,
        providerInstanceId: base.providerInstanceId,
        providerName: null,
        lastError: null,
        updatedAt: NOW,
      },
      latestUserAuthoredMessageAt: "2026-06-01T23:55:00.000Z",
    };
    const completedActive = {
      ...base,
      id: ThreadId.make("completed-active"),
      title: "Fix tests",
      updatedAt: "2026-06-01T23:50:00.000Z",
      lastVisitedAt: "2026-06-01T23:51:00.000Z",
      latestRun: {
        ...settledOpen!.latestRun!,
        runId: "run-1" as never,
        status: "completed" as const,
        requestedAt: "2026-06-01T23:45:00.000Z",
        startedAt: "2026-06-01T23:46:00.000Z",
        completedAt: "2026-06-01T23:50:00.000Z",
        lastError: null,
      },
    };
    const settledThread = {
      ...base,
      id: ThreadId.make("settled-thread"),
      title: "Old release",
      settledOverride: "settled" as const,
      settledAt: "2026-06-01T23:40:00.000Z",
      updatedAt: "2026-06-01T23:40:00.000Z",
    };
    const needsApproval = {
      ...base,
      id: ThreadId.make("needs-approval"),
      title: "Deploy prod",
      hasPendingApprovals: true,
    };
    const snoozedThread = {
      ...base,
      id: ThreadId.make("snoozed-thread"),
      title: "Check tomorrow",
      snoozedAt: "2026-06-01T23:00:00.000Z",
      snoozedUntil: "2026-06-03T12:00:00.000Z",
    };
    const draftThreadKeys = new Set([`${base.environmentId}:${completedActive.id}`]);
    const threads = [runningThread, completedActive, settledThread, needsApproval, snoozedThread];

    const allLayout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      statusFilter: "all",
      draftThreadKeys,
      now: NOW,
    });
    expect(allLayout.statusCounts).toEqual({
      attention: 1,
      working: 1,
      completed: 2,
      draft: 1,
      snoozed: 1,
    });

    const workingLayout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      statusFilter: "working",
      draftThreadKeys,
      now: NOW,
    });
    expect(workingLayout.items.map((item) => item.thread.id)).toEqual([runningThread.id]);

    const completedLayout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      statusFilter: "completed",
      draftThreadKeys,
      now: NOW,
    });
    expect(completedLayout.items.map((item) => [item.thread.id, item.variant])).toEqual([
      [completedActive.id, "card"],
      [settledThread.id, "slim"],
    ]);

    const draftLayout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      statusFilter: "draft",
      draftThreadKeys,
      now: NOW,
    });
    expect(draftLayout.items.map((item) => item.thread.id)).toEqual([completedActive.id]);

    const snoozedLayout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      statusFilter: "snoozed",
      draftThreadKeys,
      now: NOW,
    });
    expect(snoozedLayout.items.map((item) => [item.thread.id, item.snoozed, item.variant])).toEqual(
      [[snoozedThread.id, true, "slim"]],
    );

    const searchedCompleted = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "release",
      statusFilter: "completed",
      draftThreadKeys,
      now: NOW,
    });
    expect(searchedCompleted.items.map((item) => item.thread.id)).toEqual([settledThread.id]);
  });
});
