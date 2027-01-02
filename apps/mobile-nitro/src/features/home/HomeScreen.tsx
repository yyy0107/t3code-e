import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import { resolveMobileSideThreadPresentation } from "@t3tools/client-runtime/side-thread";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { foldSearchText } from "@t3tools/shared/path";
import { useAtomValue } from "@effect/atom-react";
import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  advanceProjectFolderVisibleLimit,
  buildThreadListItems,
  canLeadThreadList,
  buildThreadListRowItems,
  getThreadListOrderedSection,
  isDefaultSidebarSectionOrder,
  isProjectFolderSidebarMode,
  normalizeSidebarSectionOrder,
  pruneCollapsedProjectFolderLimits,
  reorderSidebarSectionOrder,
  resolveOlderSettledScopes,
  resolveSidebarLayoutMode,
  searchThreadList,
  SIDEBAR_LAYOUT_MODE_LABELS,
  sidebarLayoutModePatch,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadGroupHeadingPermissions,
  threadGroupHeadingsEqual,
  threadListInboxReturns,
  threadListLayoutTime,
  threadStatusFilter,
  type ProjectFolderDot,
  type ThreadListGroupHeading,
  type ThreadListItem,
  type ThreadListProjectFolders,
  type ThreadListSection,
  type ThreadListSectionsConfig,
  type ThreadListThreadRow,
  type ThreadStatusFilter,
} from "@t3tools/client-runtime/state/thread-list";
import {
  createThreadGroupDestinationsCache,
  toggleThreadGroupCollapse,
} from "@t3tools/client-runtime/state/thread-groups";
import { threadJumpHintLabels } from "@t3tools/client-runtime/thread-jump-hints";
import { computeThreadMoveAvailability } from "@t3tools/client-runtime/state/thread-order";
import {
  areAllVisibleThreadsSelected,
  beginThreadSelectionDelete,
  enterThreadSelection,
  exitThreadSelection,
  finishThreadSelectionDelete,
  IDLE_THREAD_SELECTION,
  pruneThreadSelection,
  resolveBulkThreadActions,
  threadSelectionKey,
  toggleSelectAllThreads,
  toggleThreadSelection,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import {
  describeThreadSearchStatus,
  filterSearchableThreads,
  isShortQueryWithoutMessageTokens,
  leadFor,
  makeThreadListSearchScope,
  nextShownOrder,
  resolveSearchResultParentContext,
  threadSearchMatchKey,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
  type ThreadSearchStatus,
} from "@t3tools/client-runtime/state/thread-search";
import {
  deriveHomeEmptyState,
  workspaceConnectionStatusPresentation,
} from "@t3tools/client-runtime/state/workspace";
import {
  buildBoringProjectFolderScopes,
  buildHomeProjectScopes,
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
  resolveHomeProjectFilterScope,
  resolveProjectFolderNewThreadProject,
  sortHomeProjectScopes,
  toProjectFolderGroups,
  type HomeProjectScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import {
  pickableProjectGroups,
  sameProjects,
} from "@t3tools/client-runtime/state/project-grouping";
import { createThreadRowProviderInstanceResolver } from "@t3tools/client-runtime/state/thread-provider-instance";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
} from "@t3tools/client-runtime/thread-row-layout";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { THREAD_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts/keybindings";
import type { SidebarSectionId } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { msg } from "gt-i18n";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform } from "nitro-ui-core";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import {
  ListDataSource,
  List,
  type ListDataSourceConfig,
  type ListItem,
  type ListRenderers,
  type ViewRef,
  View,
} from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import {
  useAtomValueWhileVisible,
  useSyncExternalStoreWhileVisible,
} from "../../lib/useAtomValueWhileVisible.ts";
import {
  markEnvironmentShellSubmitted,
  markFirstThreadRowsSubmitted,
  markLiveThreadShellSubmitted,
} from "../../platform/startupTrace.ts";
import type { DetailRoutes } from "../../routes.ts";
import { draftThreadKeysAtom } from "../../state/composerDrafts.ts";
import {
  beginNewChat,
  newChatDraftAtom,
  type PendingTask,
  pendingTasksAtom,
  selectNewChatProject,
} from "../../state/newChat.ts";
import { readNewThreadProject } from "../../state/newThreadProject.ts";
import {
  showMoreOlderSettled,
  useOlderSettledShelf,
  useOlderSettledShelfGrowth,
} from "../../state/olderSettledShelf.ts";
import type { Preferences } from "../../state/preferences.logic.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  shownEnvironmentOperateScopesAtom,
  threadGroupEnvironmentIdsAtom,
  threadShellSyncAtom,
  threadListEnvironmentsAtom,
  threadStatusFilterAtom,
  useDeadlinePassed,
  useThreadListNow,
  useThreadSearch,
  workspaceConnections,
  workspaceStateAtom,
} from "../../state/threadList.ts";
import {
  launchingChatsAtom,
  queuedThreadKeysAtom,
  withLaunchingThreads,
} from "../../state/threadOutbox.ts";
import { pendingThreadOrderAtom } from "../../state/threadOrder.ts";
import {
  environmentProjects,
  environmentThreadShells,
  openInspectorChildThread,
  quietThreadSyncAtom,
  setInspectorChildThreadKey,
  steadyNavigationThreadShellsAtom,
  staleThreadRowEnvironmentIdsAtom,
  syncingThreadsEnvironmentIdsAtom,
  threadEnvironment,
  useInspectorChildThreadKey,
  useSidebarRowThreadKey,
  useThreadListOnScreen,
  warmThread,
} from "../../state/threads.ts";
import { type ChipButton, MenuChips } from "../../ui/MenuChips.tsx";
import {
  type FilterGroup,
  filterGroup,
  NavigationBar,
  useSearchField,
} from "../../ui/NavigationBar.tsx";
import { useTouchStart } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic, isListScrolling, waitForScrollIdle } from "../../ui/uikit.ts";
import { reviewPrompt } from "../appStore/reviewPrompt.ts";
import { HostPressurePill } from "./HostPressurePill.tsx";
import * as Actions from "./threadListActions.ts";
import { ThreadListSelectionBar } from "./ThreadListSelectionBar.tsx";
import { ThreadSearchCoverageNotice } from "./ThreadSearchCoverageNotice.tsx";
import { ThreadSearchRecents } from "./ThreadSearchRecents.tsx";
import {
  openAppLink,
  openNewChatWithDraft,
  useSelectedSplitDetail,
} from "../../navigation/rootNavigation.ts";
import {
  InspectorColumnSupportedContext,
  selectSplitDetail,
  useIsSplitExpanded,
  useSplitRole,
} from "../../navigation/splitView.ts";
import {
  type HardwareKeyboardCommand,
  nextEnvironmentId,
  threadJumpHints,
  threadJumpIndex,
  useHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands.ts";
import { openPendingTask, PendingTaskRow } from "./PendingTaskRow.tsx";
import { useScreenSize } from "../thread/embedWidth.ts";
import {
  HomeEmptyState,
  ListEmptyCard,
  PinnedSectionHeader,
  ProjectFolderHeader,
  ProjectFolderMoreRow,
  SectionGroupHeader,
  SHELF_MIN_HEIGHT,
  ShelfHeader,
  ShowMoreRow,
  ThreadGroupHeader,
} from "./ThreadListParts.tsx";
import type { CardPosition } from "./threadListCard.ts";
import {
  selectThreadSearchResult,
  rememberThreadSearch,
  setActiveThreadSearch,
} from "./threadSearchHistory.ts";
import {
  NitroSidebarChildThreadRow,
  NitroSidebarChildToggleRow,
  nitroSidebarChildThreadRowsEqual,
  nitroSidebarChildToggleRowsEqual,
  type NitroSidebarChildThreadRowProps,
  type NitroSidebarChildToggleRowProps,
} from "./SidebarChildThreadRow.tsx";
import {
  ThreadListRow,
  threadRowsEqual,
  type ThreadRowContext,
  type ThreadRowData,
} from "./ThreadListRow.tsx";
import { useNitroSidebarChildThreads } from "./useNitroSidebarChildThreads.ts";
import { useBottomInset, useListBottomPadding } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";

type ShelfKind = "working" | "snoozed" | "settled";

const SELECTION_DISMISS_COMMANDS: ReadonlyArray<HardwareKeyboardCommand> = [
  "back",
  "paletteDismiss",
];
const NO_HARDWARE_COMMANDS: ReadonlyArray<HardwareKeyboardCommand> = [];

// Card and slim rows are different view trees; separate cell types let UIKit reuse a cell that
// already holds the right one, so React updates it instead of rebuilding it mid-scroll.
type Rows = {
  shelfGap: null;
  chips: { readonly groups: ReadonlyArray<FilterGroup | ChipButton> };
  pinnedHeader: { readonly count: number; readonly sidebarPane: boolean };
  sectionHeader: Parameters<typeof SectionGroupHeader>[0] & {
    readonly newThreadProjectKey?: string;
  };
  sectionMore: {
    readonly hiddenCount: number;
    readonly nextVisibleLimit: number;
    readonly onPress: () => void;
    readonly sidebarPane: boolean;
    readonly cardPosition?: CardPosition | undefined;
  };
  group: Parameters<typeof ThreadGroupHeader>[0] & {
    readonly sidebarPane: boolean;
    readonly cardPosition?: CardPosition | undefined;
    readonly cardTopGap?: boolean | undefined;
  };
  thread: ThreadRowData;
  threadGroup: ThreadRowData;
  threadSlim: ThreadRowData;
  childThread: NitroSidebarChildThreadRowProps;
  childToggle: NitroSidebarChildToggleRowProps;
  pending: {
    readonly task: PendingTask;
    readonly showDivider: boolean;
    readonly environmentLabel: string | null;
    readonly machine: EnvironmentMachineKind | undefined;
    readonly projectIconFallbacks: ReadonlyArray<EnvironmentProject> | undefined;
    readonly sidebarPane: boolean;
    readonly jumpHint: string | undefined;
    readonly cardPosition?: CardPosition | undefined;
    readonly cardTopGap?: boolean | undefined;
  };
  projectFolder: {
    readonly scope: HomeProjectScope;
    readonly collapsed: boolean;
    readonly totalCount: number;
    readonly hiddenCount: number;
    readonly dot: ProjectFolderDot | null;
    readonly newThreadProjectKey?: string;
    readonly isFilteredToProject: boolean;
    readonly canCollapseAll: boolean;
    readonly canExpandAll: boolean;
    readonly sidebarPane: boolean;
    readonly cardPosition?: CardPosition | undefined;
    readonly cardTopGap?: boolean | undefined;
    readonly onToggle: () => void;
    readonly onNewThread?: () => void;
    readonly onFilterProject: () => void;
    readonly onCollapseAll: () => void;
    readonly onExpandAll: () => void;
  };
  projectFolderMore: {
    readonly hiddenCount: number;
    readonly nextVisibleLimit: number;
    readonly onPress: () => void;
    readonly sidebarPane: boolean;
    readonly cardPosition?: CardPosition | undefined;
  };
  shelf: {
    readonly kind: ShelfKind;
    readonly count: number;
    readonly expanded: boolean;
    readonly onToggle: () => void;
    readonly sidebarPane: boolean;
    readonly cardPosition?: CardPosition | undefined;
    readonly cardTopGap?: boolean | undefined;
  };
  showMore: {
    readonly hiddenCount: number;
    readonly state: "loading" | "failed" | undefined;
    readonly onPress: () => void;
    readonly sidebarPane: boolean;
    readonly cardPosition?: CardPosition | undefined;
  };
  searchNotice: {
    readonly status: ThreadSearchStatus | null;
    readonly isPending: boolean;
    readonly query: string;
    readonly horizontalPadding: number;
  };
  empty: { readonly title: string; readonly detail: string };
};

const LIST_END_GAP = 16;

const SHELF_PREFERENCE = {
  working: "threadListWorkingShelfExpanded",
  snoozed: "threadListSnoozedShelfExpanded",
  settled: "threadListSettledShelfExpanded",
} as const;

const chatRenderers: ListRenderers<Rows> = {
  shelfGap: ({ item }) => <View layout={{ height: item.height }} />,
  chips: ({ item }) => <MenuChips groups={item.data.groups} inset={12} />,
  pinnedHeader: ({ item }) => (
    <PinnedSectionHeader count={item.data.count} sidebarPane={item.data.sidebarPane} />
  ),
  sectionHeader: ({ item }) => {
    const { newThreadProjectKey: _, ...headerProps } = item.data;
    return <SectionGroupHeader {...headerProps} />;
  },
  sectionMore: ({ item }) => <ProjectFolderMoreRow {...item.data} />,
  group: ({ item }) => <ThreadGroupHeader {...item.data} />,
  thread: ({ item }) => <ThreadListRow {...item.data} />,
  threadGroup: ({ item }) => <ThreadListRow {...item.data} />,
  threadSlim: ({ item }) => <ThreadListRow {...item.data} />,
  childThread: ({ item }) => <NitroSidebarChildThreadRow {...item.data} />,
  childToggle: ({ item }) => <NitroSidebarChildToggleRow {...item.data} />,
  pending: ({ item }) => (
    <PendingTaskRow
      task={item.data.task}
      showDivider={item.data.showDivider}
      environmentLabel={item.data.environmentLabel}
      machine={item.data.machine}
      projectIconFallbacks={item.data.projectIconFallbacks}
      sidebarPane={item.data.sidebarPane}
      jumpHint={item.data.jumpHint}
      cardPosition={item.data.cardPosition}
      cardTopGap={item.data.cardTopGap}
    />
  ),
  projectFolder: ({ item }) => {
    const { newThreadProjectKey: _, ...headerProps } = item.data;
    return <ProjectFolderHeader {...headerProps} />;
  },
  projectFolderMore: ({ item }) => <ProjectFolderMoreRow {...item.data} />,
  shelf: ({ item }) => (
    <ShelfHeader
      kind={item.data.kind}
      count={item.data.count}
      expanded={item.data.expanded}
      onToggle={item.data.onToggle}
      sidebarPane={item.data.sidebarPane}
      cardPosition={item.data.cardPosition}
      cardTopGap={item.data.cardTopGap}
    />
  ),
  showMore: ({ item }) => (
    <ShowMoreRow
      hiddenCount={item.data.hiddenCount}
      state={item.data.state}
      onPress={item.data.onPress}
      sidebarPane={item.data.sidebarPane}
      cardPosition={item.data.cardPosition}
    />
  ),
  searchNotice: ({ item }) => (
    <ThreadSearchCoverageNotice
      status={item.data.status}
      isPending={item.data.isPending}
      query={item.data.query}
      horizontalPadding={item.data.horizontalPadding}
    />
  ),
  empty: ({ item }) => <ListEmptyCard title={item.data.title} detail={item.data.detail} />,
};

// Android's list holds its first visible row in place, also at rest at its top, where a new thread
// would then go in out of sight. A row that never moves, first in the list, is held there instead.
const ANDROID_TOP_ROW_HEIGHT = 1;

// Keep every thread in its own native cell so inserts above the viewport preserve the
// visible thread. Only lists that could fit need to measure their remaining space.
function measureChatRows(
  rows: ListDataSource<Rows>,
  viewport: number,
  setGap: (height: number) => void,
) {
  const views = new Map<string, ViewRef>();
  let frame: number | undefined;
  function measure() {
    frame = undefined;
    let remaining = viewport;
    for (let i = 0; i < rows.itemCount; i++) {
      const item = rows.getItem(i);
      if (item.type === "shelfGap") continue;
      const height = views.get(item.key)?.getFrame().height;
      if (!height) {
        remaining = 0;
        break;
      }
      remaining -= height;
    }
    setGap(Math.max(0, Math.floor(remaining)));
  }
  function schedule() {
    frame ??= requestAnimationFrame(measure);
  }
  function measured<K extends keyof Rows>(type: K) {
    return ({ item, index }: { item: ListItem<Rows, K>; index: number }) => (
      <View
        ref={(view) => {
          if (view === null) return;
          views.set(item.key, view);
          schedule();
          return () => {
            if (views.get(item.key) === view) views.delete(item.key);
          };
        }}
      >
        {chatRenderers[type]({ item, index })}
      </View>
    );
  }
  const renderers: ListRenderers<Rows> = {
    ...chatRenderers,
    chips: measured("chips"),
    pinnedHeader: measured("pinnedHeader"),
    sectionHeader: measured("sectionHeader"),
    sectionMore: measured("sectionMore"),
    group: measured("group"),
    thread: measured("thread"),
    threadGroup: measured("threadGroup"),
    threadSlim: measured("threadSlim"),
    childThread: measured("childThread"),
    childToggle: measured("childToggle"),
    pending: measured("pending"),
    projectFolder: measured("projectFolder"),
    projectFolderMore: measured("projectFolderMore"),
    shelf: measured("shelf"),
    showMore: measured("showMore"),
  };
  function subscribe() {
    const unsubscribe = rows.subscribe(schedule);
    schedule();
    return () => {
      unsubscribe();
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    };
  }
  return { renderers, subscribe };
}

const sameThreadRow = (left: { data: ThreadRowData }, right: { data: ThreadRowData }) =>
  threadRowsEqual(left.data, right.data);

function threadRowCellType(
  item: ThreadListThreadRow["item"],
): "thread" | "threadGroup" | "threadSlim" {
  if (item.outline !== undefined) return "threadGroup";
  return item.variant === "slim" ? "threadSlim" : "thread";
}

const rowContent: NonNullable<ListDataSourceConfig<Rows>["isContentEqualByType"]> = {
  shelfGap: () => true,
  chips: (left, right) => left.key === right.key,
  pinnedHeader: (left, right) =>
    left.data.count === right.data.count && left.data.sidebarPane === right.data.sidebarPane,
  sectionHeader: (left, right) =>
    left.data.section === right.data.section &&
    left.data.count === right.data.count &&
    left.data.hiddenCount === right.data.hiddenCount &&
    left.data.collapsed === right.data.collapsed &&
    left.data.dot === right.data.dot &&
    left.data.canMoveUp === right.data.canMoveUp &&
    left.data.canMoveDown === right.data.canMoveDown &&
    left.data.canResetOrder === right.data.canResetOrder &&
    left.data.canCollapseProjects === right.data.canCollapseProjects &&
    left.data.canExpandProjects === right.data.canExpandProjects &&
    left.data.isFirst === right.data.isFirst &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.newThreadProjectKey === right.data.newThreadProjectKey,
  sectionMore: (left, right) =>
    left.data.hiddenCount === right.data.hiddenCount &&
    left.data.nextVisibleLimit === right.data.nextVisibleLimit &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.cardPosition === right.data.cardPosition,
  group: (left, right) =>
    threadGroupHeadingsEqual(left.data.heading, right.data.heading) &&
    left.data.sharedWakeLabelText === right.data.sharedWakeLabelText &&
    left.data.canEdit === right.data.canEdit &&
    left.data.canPin === right.data.canPin &&
    left.data.canSettle === right.data.canSettle &&
    left.data.canSnooze === right.data.canSnooze &&
    left.data.snoozePresetSettings === right.data.snoozePresetSettings &&
    left.data.newThreadDestinations === right.data.newThreadDestinations &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.cardPosition === right.data.cardPosition &&
    left.data.cardTopGap === right.data.cardTopGap,
  thread: sameThreadRow,
  threadGroup: sameThreadRow,
  threadSlim: sameThreadRow,
  childThread: (left, right) => nitroSidebarChildThreadRowsEqual(left.data, right.data),
  childToggle: (left, right) => nitroSidebarChildToggleRowsEqual(left.data, right.data),
  pending: (left, right) =>
    left.data.task === right.data.task &&
    left.data.jumpHint === right.data.jumpHint &&
    left.data.showDivider === right.data.showDivider &&
    left.data.environmentLabel === right.data.environmentLabel &&
    left.data.machine === right.data.machine &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.cardPosition === right.data.cardPosition &&
    left.data.cardTopGap === right.data.cardTopGap &&
    sameProjects(left.data.projectIconFallbacks, right.data.projectIconFallbacks),
  projectFolder: (left, right) =>
    left.data.scope.key === right.data.scope.key &&
    left.data.scope.title === right.data.scope.title &&
    left.data.scope.representative === right.data.scope.representative &&
    sameProjects(left.data.scope.projects, right.data.scope.projects) &&
    left.data.collapsed === right.data.collapsed &&
    left.data.totalCount === right.data.totalCount &&
    left.data.hiddenCount === right.data.hiddenCount &&
    left.data.dot === right.data.dot &&
    left.data.newThreadProjectKey === right.data.newThreadProjectKey &&
    left.data.isFilteredToProject === right.data.isFilteredToProject &&
    left.data.canCollapseAll === right.data.canCollapseAll &&
    left.data.canExpandAll === right.data.canExpandAll &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.cardPosition === right.data.cardPosition &&
    left.data.cardTopGap === right.data.cardTopGap,
  projectFolderMore: (left, right) =>
    left.data.hiddenCount === right.data.hiddenCount &&
    left.data.nextVisibleLimit === right.data.nextVisibleLimit &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.cardPosition === right.data.cardPosition,
  shelf: (left, right) =>
    left.data.count === right.data.count &&
    left.data.expanded === right.data.expanded &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.cardPosition === right.data.cardPosition &&
    left.data.cardTopGap === right.data.cardTopGap,
  showMore: (left, right) =>
    left.data.hiddenCount === right.data.hiddenCount &&
    left.data.state === right.data.state &&
    left.data.sidebarPane === right.data.sidebarPane &&
    left.data.cardPosition === right.data.cardPosition,
  searchNotice: (left, right) =>
    left.data.status === right.data.status &&
    left.data.isPending === right.data.isPending &&
    left.data.query === right.data.query &&
    left.data.horizontalPadding === right.data.horizontalPadding,
  empty: (left, right) =>
    left.data.title === right.data.title && left.data.detail === right.data.detail,
};

function sameListItem<Key extends keyof Rows & string>(
  previous: ListItem<Rows, Key>,
  next: ListItem<Rows, Key>,
): boolean {
  return (
    previous.type === next.type &&
    previous.key === next.key &&
    previous.width === next.width &&
    previous.height === next.height &&
    rowContent[next.type]?.(previous, next) === true
  );
}

const NO_MATCHES: ReadonlyMap<string, EnvironmentThreadSearchMatch & { readonly leads: boolean }> =
  new Map();
const NO_PROJECT_TITLES: ReadonlyMap<string, string> = new Map();
const labelCollator = new Intl.Collator();

/**
 * apps/mobile's useThreadListSearchMatches: the server's message matches by thread key, ranked as
 * the palette ranks them. Rows keep their places once the search settles, so a slow environment's
 * answer lands below them. The map keeps its identity while nothing changes: every row reads it.
 */
function useThreadListSearchMatches(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly projectRefs: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly selectionKey: string;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly query: string;
  readonly selectedThreadKey: string | null;
  readonly projectTitleByKey: ReadonlyMap<string, string>;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string> | undefined;
}) {
  const {
    threads,
    projectRefs,
    projectTitleByKey,
    environmentLabelById,
    selectionKey,
    selectedEnvironmentId,
  } = input;
  const [now] = useState(() => Date.now());
  const [shownOrder, setShownOrder] = useState<ShownOrder | null>(null);
  const scope = useMemo(
    () => ({
      ...makeThreadListSearchScope(input.environmentIds, environmentLabelById, projectRefs),
      selectionKey,
      ...(selectedEnvironmentId === null ? {} : { selectedEnvironmentId }),
    }),
    [environmentLabelById, input.environmentIds, projectRefs, selectedEnvironmentId, selectionKey],
  );
  const search = useThreadSearch(input.environmentIds, input.query, scope);
  const hasMatches = search.matches.length > 0;
  const subjectByKey = useMemo(
    () =>
      new Map(
        (hasMatches ? filterSearchableThreads(threads, { includeChildThreads: true }) : []).map(
          (thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            threadSearchSubject(
              thread,
              projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
              environmentLabelById?.get(thread.environmentId) ?? null,
            ),
          ],
        ),
      ),
    [environmentLabelById, hasMatches, projectTitleByKey, threads],
  );
  const rankedKeys = useMemo(() => {
    if (search.matches.length === 0) return [];
    return rankMessageMatches(
      search.matches,
      (match) => subjectByKey.get(threadSearchMatchKey(match)),
      foldSearchQuery(search.query),
      now,
      { picks: false },
    ).map(threadSearchMatchKey);
  }, [now, search.matches, search.query, subjectByKey]);
  const matchByKey = useMemo(
    () => new Map(search.matches.map((match) => [threadSearchMatchKey(match), match])),
    [search.matches],
  );
  const order = nextShownOrder(shownOrder, search.query, rankedKeys, Number.POSITIVE_INFINITY, {
    locked: search.isSettled,
    canLead: (key) =>
      canLeadThreadList({
        match: matchByKey.get(key),
        subject: subjectByKey.get(key),
        openThreadKey: input.selectedThreadKey,
        query: search.query,
        now,
      }),
  });
  if (order !== shownOrder) setShownOrder(order);
  const leadKey = leadFor(order, input.query);
  const searchMatches = useMemo(() => {
    if (order.keys.length === 0) return NO_MATCHES;
    return new Map(
      order.keys.flatMap((key) => {
        const match = matchByKey.get(key);
        return match ? [[key, { ...match, leads: key === leadKey }] as const] : [];
      }),
    );
  }, [leadKey, matchByKey, order]);
  return { search, searchMatches };
}

/** Takes the grace-expiry version so a memo keyed on it re-observes when a grace ends. */
function observeInbox(
  threads: Parameters<typeof threadListInboxReturns.observe>[0],
  _expiredGraceVersion: number,
) {
  return threadListInboxReturns.observe(threads);
}

const tracksInboxReturns = (preferences: Preferences) =>
  preferences.workingShelfEnabled &&
  !isProjectFolderSidebarMode(resolveSidebarLayoutMode(preferences));

/**
 * Covered Chats holds its rows, but a thread's place in the inbox is set when it is seen to stop
 * working. These keep seeing that, and read the setting live: Settings can change it meanwhile.
 */
function HiddenInboxObserver(props: { readonly searching: boolean }) {
  const tracked = useAtomValue(preferencesAtom, tracksInboxReturns);
  useLayoutEffect(() => {
    if (!tracked) threadListInboxReturns.observe(null);
  }, [tracked]);
  return tracked ? <HiddenInboxThreads searching={props.searching} /> : null;
}

function HiddenInboxThreads(props: { readonly searching: boolean }) {
  const shells = useAtomValue(
    props.searching
      ? environmentThreadShells.liveNavigationThreadShellsAtom
      : steadyNavigationThreadShellsAtom,
  );
  const launching = useAtomValue(launchingChatsAtom);
  const inboxVersion = useSyncExternalStore(
    threadListInboxReturns.subscribe,
    threadListInboxReturns.getSnapshot,
  );
  useLayoutEffect(() => {
    observeInbox(withLaunchingThreads(shells, launching), inboxVersion);
  }, [shells, launching, inboxVersion]);
  return null;
}

const STATUS_SHOW_DELAY_MS = 800;

/**
 * apps/mobile's WorkspaceConnectionStatusProvider: the connection status, once it has lasted
 * long enough since the app was opened that a brief reconnect does not flash it.
 */
function useConnectionStatus() {
  const m = useMessages();
  // The syncing set is already delayed, so it shows without the delay below.
  const syncingRows = useAtomValue(syncingThreadsEnvironmentIdsAtom).size > 0;
  const presentation = workspaceConnectionStatusPresentation(
    useAtomValue(workspaceStateAtom),
    m,
    syncingRows,
    useAtomValue(quietThreadSyncAtom),
  );
  const hasStatus = useAppForeground() && presentation !== null;
  const [since, setSince] = useState(() => (hasStatus ? Date.now() : null));
  // oxlint-disable-next-line react/purity -- reads the clock only in the render-phase adjustment that runs when the status appears
  if (hasStatus !== (since !== null)) setSince(hasStatus ? Date.now() : null);
  const effectiveSince = hasStatus ? since : null;
  const shown = useDeadlinePassed(
    effectiveSince === null ? null : effectiveSince + STATUS_SHOW_DELAY_MS,
  );
  return shown || presentation?.syncing === true ? presentation : null;
}

export function HomeScreen() {
  return (
    <>
      <ChatsContent />
      <ChatsStartupTrace />
    </>
  );
}

function ChatsStartupTrace() {
  const focused = useIsFocused();
  const threadShellSync = useAtomValueWhileVisible(threadShellSyncAtom, focused);
  // This sibling's effect runs after ChatsContent submits its rows.
  useLayoutEffect(() => {
    if (!focused) return;
    for (const { environmentId, registration } of threadShellSync.live) {
      markEnvironmentShellSubmitted(environmentId, registration);
    }
    if (threadShellSync.allLive) markLiveThreadShellSubmitted();
  }, [focused, threadShellSync]);
  return null;
}

function ChatsContent() {
  // Chats stays mounted under a thread and behind other tabs. What changes often is read only
  // while it is focused, which is also when its keyboard commands are registered.
  const focused = useIsFocused();
  const theme = useTheme();
  const m = useMessages();
  const horizontalInsets = useSafeArea("left", "right");
  const { height, width } = useScreenSize();
  const stackNavigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const splitExpanded = useIsSplitExpanded();
  const inspectorColumnSupported = useContext(InspectorColumnSupportedContext);
  const inSidebar = splitRole === "sidebar" && splitExpanded;
  // Split views keep the thread open beside the list, so nothing marks the end of reading it.
  const listAlone = focused && !inSidebar;
  // Asks the store for its rating sheet when a finished thread closes; drops the ask if covered.
  useEffect(() => (listAlone ? reviewPrompt.threadListShown() : undefined), [listAlone]);
  const selectedSplitDetail = useSelectedSplitDetail("Chats");
  const openSplitThreadKey =
    splitRole === "sidebar" &&
    selectedSplitDetail?.name === "Thread" &&
    typeof selectedSplitDetail.params.environmentId === "string" &&
    typeof selectedSplitDetail.params.threadId === "string"
      ? `${selectedSplitDetail.params.environmentId}:${selectedSplitDetail.params.threadId}`
      : null;
  const selectedThreadKey = useSidebarRowThreadKey(openSplitThreadKey);
  const inspectorThreadKey = useInspectorChildThreadKey();
  const [query, setQuery] = useState("");
  const searchQuery = query.trim();
  const searching = searchQuery !== "";
  const statusFilter = useAtomValue(threadStatusFilterAtom);
  const hasStatusFilter = statusFilter !== "all";
  const flatResults = searching || hasStatusFilter;
  const setStatusFilter = useCallback((next: ThreadStatusFilter) => {
    appAtomRegistry.set(threadStatusFilterAtom, next);
  }, []);
  const toggleAttentionOnly = useCallback(() => {
    const current = appAtomRegistry.get(threadStatusFilterAtom);
    appAtomRegistry.set(threadStatusFilterAtom, current === "attention" ? "all" : "attention");
  }, []);
  const clearStatusFilter = useCallback(() => {
    appAtomRegistry.set(threadStatusFilterAtom, "all");
  }, []);
  const draftThreadKeys = useAtomValueWhileVisible(draftThreadKeysAtom, focused);
  // Results read live rows, so the held list is off screen and catches up meanwhile.
  useThreadListOnScreen(focused && !searching);
  const shells = useAtomValueWhileVisible(
    searching
      ? environmentThreadShells.liveNavigationThreadShellsAtom
      : steadyNavigationThreadShellsAtom,
    focused,
  );
  const allShells = useAtomValueWhileVisible(
    searching
      ? environmentThreadShells.visibleThreadShellsAtom
      : environmentThreadShells.quietThreadShellsAtom,
    focused,
  );
  const delegatedUnderParent = useAtomValueWhileVisible(
    environmentThreadShells.delegatedUnderParentAtom,
    focused,
  );
  const launching = useAtomValueWhileVisible(launchingChatsAtom, focused);
  const threads = useMemo(() => withLaunchingThreads(shells, launching), [shells, launching]);
  const childThreads = useNitroSidebarChildThreads({
    threads: allShells,
    delegatedUnderParent,
    activeThreadKey: openSplitThreadKey,
    inspectorThreadKey,
  });
  // Keep the parent thread visible in collapsed shelves/groups/folders when a child is open.
  const listedSelectedThreadKey =
    (openSplitThreadKey !== null
      ? childThreads.childToParentKey.get(openSplitThreadKey)
      : undefined) ?? selectedThreadKey;
  const effectivePrimaryHighlightKey =
    openSplitThreadKey !== null &&
    selectedThreadKey !== null &&
    openSplitThreadKey !== selectedThreadKey &&
    !childThreads.childToParentKey.has(openSplitThreadKey)
      ? selectedThreadKey
      : childThreads.highlightState.primaryHighlightKey;
  const activeDraftKey = useAtomValue(newChatDraftAtom, (draft) =>
    inSidebar && selectedSplitDetail?.name === "NewChat" && draft !== null
      ? `${draft.environmentId}:${draft.threadId}`
      : undefined,
  );
  const queuedThreadKeys = useAtomValueWhileVisible(queuedThreadKeysAtom, focused);
  const allPendingTasks = useAtomValueWhileVisible(pendingTasksAtom(activeDraftKey), focused);
  const pendingOrder = useAtomValue(pendingThreadOrderAtom);
  const projects = useAtomValueWhileVisible(environmentProjects.projectsAtom, focused);
  const workspaceState = useAtomValue(workspaceStateAtom);
  const environments = useAtomValueWhileVisible(workspaceConnections.environmentsAtom, focused);
  const listEnvironments = useAtomValueWhileVisible(threadListEnvironmentsAtom, focused);
  const operateScopes = useAtomValueWhileVisible(shownEnvironmentOperateScopesAtom, focused);
  const threadGroupEnvironmentIds = useAtomValueWhileVisible(
    threadGroupEnvironmentIdsAtom,
    focused,
  );
  const preferences = useAtomValueWhileVisible(preferencesAtom, focused);
  const connectionStatus = useConnectionStatus();
  const changeQuery = useCallback((text: string) => {
    setActiveThreadSearch(text);
    setQuery(text);
  }, []);
  const searchField = useSearchField();
  const [searchOpen, setSearchOpen] = useState(false);

  // apps/mobile's list chips: one machine or all, one project group or all, saved across launches.
  const connectedEnvironments = environments.filter(
    (environment) => environment.connectionState === "connected",
  );
  const filterEnvironments = useMemo(
    () =>
      orderPinnedEnvironmentsFirst(
        environments
          .filter((environment) => environment.isEnabled)
          .toSorted((left, right) =>
            labelCollator.compare(left.environmentLabel, right.environmentLabel),
          ),
        (environment) => environment.isPinned,
      ),
    [environments],
  );
  const savedFilters = preferences.threadListFilters;
  const environmentFilter: EnvironmentId | "all" =
    savedFilters.environmentId !== null &&
    filterEnvironments.some(
      (environment) => environment.environmentId === savedFilters.environmentId,
    )
      ? savedFilters.environmentId
      : "all";
  const projectGroupingMode = preferences.projectGroupingMode;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: environmentFilter === "all" ? null : environmentFilter,
          projectGroupingMode,
        },
        m,
      ),
    [projects, environmentFilter, projectGroupingMode, m],
  );
  const projectOptions = useMemo(
    () =>
      pickableProjectGroups(
        sortHomeProjectScopes({
          scopes: projectScopes,
          threads,
          pendingTasks: [],
          projectSortOrder: "updated_at",
        }),
      ),
    [projectScopes, threads],
  );
  const projectScope = resolveHomeProjectFilterScope(projectScopes, projects, {
    selectedProjectKey: savedFilters.projectKey,
    projectGroupingMode,
  });
  const projectFilter = projectScope?.key ?? "all";
  const projectRefs = projectScope?.projectRefs ?? null;
  const saveFilters = useCallback(
    (patch: Partial<typeof savedFilters>) =>
      void savePreferences({
        threadListFilters: { ...readPreferences().threadListFilters, ...patch },
      }),
    [],
  );
  const machineByEnvironmentId = listEnvironments.machineByEnvironmentId;
  const { chipGroups, chipsKey } = useMemo(() => {
    const chipGroups = [
      filterGroup(
        m(msg({ context: "filter menu heading" })`Environment`),
        [
          { value: "all" as const, label: m(msg("All environments")) },
          ...filterEnvironments.map((environment) => ({
            value: environment.environmentId,
            label: environment.environmentLabel,
            systemImage:
              MACHINE_SYMBOLS[machineByEnvironmentId.get(environment.environmentId) ?? "server"],
          })),
        ],
        environmentFilter,
        (value) => saveFilters({ environmentId: value === "all" ? null : value }),
      ),
      filterGroup(
        m(msg({ context: "filter menu heading" })`Project`),
        [
          { value: "all", label: m(msg("All projects")) },
          ...projectOptions.map((scope) => ({
            value: scope.key,
            label: scope.title,
            subtitle: scope.offline ? m(msg({ context: "connection status" })`Offline`) : undefined,
          })),
        ],
        projectFilter,
        (value) => saveFilters({ projectKey: value === "all" ? null : value }),
      ),
    ];
    return { chipGroups, chipsKey: JSON.stringify(chipGroups.map((group) => group.items)) };
  }, [
    environmentFilter,
    filterEnvironments,
    m,
    machineByEnvironmentId,
    projectFilter,
    projectOptions,
    saveFilters,
  ]);
  const listChips: ReadonlyArray<FilterGroup | ChipButton> = chipGroups;

  const searchEnvironmentIds =
    environmentFilter === "all"
      ? connectedEnvironments.map((environment) => environment.environmentId)
      : connectedEnvironments.some((environment) => environment.environmentId === environmentFilter)
        ? [environmentFilter]
        : [];
  const labelByEnvironmentId = useMemo(
    () => new Map(environments.map((entry) => [entry.environmentId, entry.environmentLabel])),
    [environments],
  );
  const projectByKey = useMemo(
    () => new Map(projects.map((project) => [`${project.environmentId}:${project.id}`, project])),
    [projects],
  );
  const projectDisplayNameByKey = useMemo(
    () => homeProjectDisplayNamesByKey(projects, projectScopes),
    [projects, projectScopes],
  );
  const connectedEnvironmentIds = useMemo(
    () =>
      new Set(
        environments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId),
      ),
    [environments],
  );
  const [readGroupDestinations] = useState(createThreadGroupDestinationsCache);
  const groupDestinationsOf = useMemo(
    () =>
      readGroupDestinations({
        threads,
        projectLabel: ({ environmentId, projectId }) => {
          const project = projectByKey.get(`${environmentId}:${projectId}`);
          return project !== undefined &&
            project.archivedAt == null &&
            connectedEnvironmentIds.has(environmentId) &&
            operateScopes.get(environmentId)?.canOperate === true &&
            threadGroupEnvironmentIds.has(environmentId)
            ? (projectDisplayNameByKey.get(`${environmentId}:${projectId}`) ?? project.title)
            : null;
        },
        environmentLabel: (environmentId) => labelByEnvironmentId.get(environmentId) ?? null,
      }),
    [
      readGroupDestinations,
      threads,
      projectByKey,
      projectDisplayNameByKey,
      connectedEnvironmentIds,
      operateScopes,
      threadGroupEnvironmentIds,
      labelByEnvironmentId,
    ],
  );
  // A search also matches the project names rows show (scratch projects have none worth matching)
  // and, with several environments, their names. Nothing is built until a search starts.
  const searchProjectTitleByKey = useMemo(
    () =>
      searching
        ? new Map(
            projects
              .filter((project) => !project.isScratch)
              .map((project) => {
                const key = `${project.environmentId}:${project.id}`;
                return [key, projectDisplayNameByKey.get(key) ?? project.title] as const;
              }),
          )
        : NO_PROJECT_TITLES,
    [projectDisplayNameByKey, projects, searching],
  );
  const environmentCount = environments.length;
  const searchEnvironmentLabelById = environmentCount > 1 ? labelByEnvironmentId : undefined;
  const searchableThreadsWithChildren = useMemo(() => {
    if (!searching || childThreads.childrenByParent.size === 0) return threads;
    const out: EnvironmentThreadShell[] = [...threads];
    for (const thread of threads) {
      const children = childThreads.childrenByParent.get(
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      );
      if (children !== undefined && children.length > 0) {
        out.push(...children);
      }
    }
    return out;
  }, [searching, threads, childThreads.childrenByParent]);
  const { search: threadSearch, searchMatches } = useThreadListSearchMatches({
    threads: searchableThreadsWithChildren,
    environmentIds: searchEnvironmentIds,
    projectRefs,
    selectionKey: `${environmentFilter}:${projectFilter}`,
    selectedEnvironmentId: environmentFilter === "all" ? null : environmentFilter,
    query,
    selectedThreadKey: effectivePrimaryHighlightKey ?? selectedThreadKey,
    projectTitleByKey: searchProjectTitleByKey,
    environmentLabelById: searchEnvironmentLabelById,
  });
  const touchRecognizers = useTouchStart(threadSearch.holdOrder);

  const [settledVisibleCount, setSettledVisibleCount] = useState(THREAD_LIST_SETTLED_INITIAL_COUNT);
  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const settledResetKey = `${environmentFilter}:${projectFilter}:${searchQuery}:${statusFilter}`;
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  const resetSelection = lastSettledResetKey !== settledResetKey;
  if (resetSelection) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_SETTLED_INITIAL_COUNT);
  }

  const now = useThreadListNow(threads, focused);
  const layoutTime = threadListLayoutTime({ threads, now, searchQuery: query });
  const workingShelfEnabled = preferences.workingShelfEnabled;
  const sidebarLayoutMode = resolveSidebarLayoutMode(preferences);
  const boringSidebarEnabled = isProjectFolderSidebarMode(sidebarLayoutMode);
  const sectionsSidebarEnabled = sidebarLayoutMode === "sections";
  const sidebarSectionOrder = useMemo(
    () => normalizeSidebarSectionOrder(preferences.sidebarSectionOrder),
    [preferences.sidebarSectionOrder],
  );
  const isDefaultSectionOrder = isDefaultSidebarSectionOrder(preferences.sidebarSectionOrder);
  const activeReorderDisabled = workingShelfEnabled || boringSidebarEnabled;
  const [folderVisibleLimitByKey, setFolderVisibleLimitByKey] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const [projectsVisibleLimit, setProjectsVisibleLimit] = useState<number | undefined>(undefined);
  const [recentVisibleLimit, setRecentVisibleLimit] = useState<number | undefined>(undefined);
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(preferences.threadListCollapsedProjectFolders),
    [preferences.threadListCollapsedProjectFolders],
  );
  const collapsedSections = useMemo(
    () => new Set(preferences.threadListCollapsedSections as ReadonlyArray<SidebarSectionId>),
    [preferences.threadListCollapsedSections],
  );
  if (collapsedSections.has("projects") && projectsVisibleLimit !== undefined) {
    setProjectsVisibleLimit(undefined);
  }
  if (collapsedSections.has("recent") && recentVisibleLimit !== undefined) {
    setRecentVisibleLimit(undefined);
  }
  const activeFolderVisibleLimitByKey = pruneCollapsedProjectFolderLimits(
    folderVisibleLimitByKey,
    collapsedProjectFolderKeys,
  );
  if (activeFolderVisibleLimitByKey !== folderVisibleLimitByKey) {
    setFolderVisibleLimitByKey(activeFolderVisibleLimitByKey);
  }
  const scratchProjectKeys = useMemo(
    () =>
      new Set(
        projects
          .filter((project) => project.isScratch)
          .map((project) => `${project.environmentId}:${project.id}`),
      ),
    [projects],
  );
  const showEmptyRecent =
    sectionsSidebarEnabled &&
    projects.length > 0 &&
    (projectScope === null || projectScope.representative.isScratch === true);
  const sectionsConfig = useMemo((): ThreadListSectionsConfig | null => {
    if (!sectionsSidebarEnabled) return null;
    return {
      order: sidebarSectionOrder,
      scratchProjectKeys,
      showEmptyRecent,
      collapsedSections,
      projectsVisibleLimit,
      recentVisibleLimit,
    };
  }, [
    sectionsSidebarEnabled,
    sidebarSectionOrder,
    scratchProjectKeys,
    showEmptyRecent,
    collapsedSections,
    projectsVisibleLimit,
    recentVisibleLimit,
  ]);
  const { projectFolders, folderScopeByKey } = useMemo(() => {
    if (!boringSidebarEnabled) {
      return { projectFolders: null, folderScopeByKey: new Map<string, HomeProjectScope>() };
    }
    const scopes = buildBoringProjectFolderScopes({
      projectScopes,
      threads,
      filterScope: projectScope,
      excludeScratch: sectionsSidebarEnabled,
    });
    return {
      folderScopeByKey: new Map(scopes.map((scope) => [scope.key, scope] as const)),
      projectFolders: {
        groups: toProjectFolderGroups(scopes, projectScope !== null),
        collapsedKeys: collapsedProjectFolderKeys,
        visibleLimitByKey: activeFolderVisibleLimitByKey,
      } satisfies ThreadListProjectFolders,
    };
  }, [
    boringSidebarEnabled,
    sectionsSidebarEnabled,
    projectScopes,
    threads,
    projectScope,
    collapsedProjectFolderKeys,
    activeFolderVisibleLimitByKey,
  ]);
  // A thread can stop working when the threads change, or when its exit grace expires.
  const inboxVersion = useSyncExternalStoreWhileVisible(
    threadListInboxReturns.subscribe,
    threadListInboxReturns.getSnapshot,
    focused,
  );
  const inboxTracked = tracksInboxReturns(preferences);
  const inbox = useMemo(
    () => observeInbox(inboxTracked ? threads : null, inboxVersion),
    [threads, inboxTracked, inboxVersion],
  );
  const {
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
  } = listEnvironments;
  const moveAvailability = useMemo(() => {
    const sections = activeReorderDisabled
      ? (["pinned"] as const)
      : (["pinned", "active"] as const);
    return new Map(
      sections.flatMap((section) => [
        ...computeThreadMoveAvailability({
          allThreads: threads,
          section,
          reorderableEnvironmentIds:
            section === "pinned" ? pinReorderEnvironmentIds : activeReorderEnvironmentIds,
          pendingOrder,
          ordered: getThreadListOrderedSection({
            threads,
            section,
            pendingOrder,
            now: layoutTime,
            queuedThreadKeys,
          }),
        }),
      ]),
    );
  }, [
    activeReorderDisabled,
    threads,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    pendingOrder,
    layoutTime,
    queuedThreadKeys,
  ]);
  const {
    threadListWorkingShelfExpanded: workingShelfExpanded,
    threadListSnoozedShelfExpanded: snoozedShelfExpanded,
    threadListSettledShelfExpanded: settledShelfExpanded,
    threadListToggledGroups,
  } = preferences;
  const toggledGroupKeys = useMemo(
    () => new Set(threadListToggledGroups),
    [threadListToggledGroups],
  );
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledScopes = useMemo(
    () =>
      resolveOlderSettledScopes({
        environmentIds:
          environmentFilter === "all" ? [...settlementEnvironmentIds] : [environmentFilter],
        projectRefs,
      }),
    [environmentFilter, projectRefs, settlementEnvironmentIds],
  );
  const olderSettledShelf = useOlderSettledShelf({
    scopes: olderSettledScopes,
    expanded: settledShelfExpanded,
    // A search or status filter lists only matches, so the shelf would page forever; loaded pages stay.
    visibleCount: searchQuery.length === 0 && !hasStatusFilter ? settledVisibleCount : 0,
  });
  const { isListed: isListedSettled, unloadedCount: countUnloadedSettled } = olderSettledShelf;
  const unloadedSettledCount = useMemo(
    () =>
      countUnloadedSettled(
        threads.filter(
          (thread) =>
            thread.archivedAt === null &&
            olderSettledScopes.some(
              (scope) =>
                scope.environmentId === thread.environmentId &&
                (scope.projectIds === null || scope.projectIds.includes(thread.projectId)),
            ),
        ),
      ),
    [countUnloadedSettled, threads, olderSettledScopes],
  );
  const layout = useMemo(
    () =>
      buildThreadListItems({
        statusFilter,
        draftThreadKeys,
        pendingOrder,
        queuedThreadKeys,
        threads,
        environmentId: environmentFilter === "all" ? null : environmentFilter,
        projectRefs,
        searchQuery: query,
        messageMatches: searchMatches,
        projectTitleByKey: searchProjectTitleByKey,
        ...(searchEnvironmentLabelById === undefined
          ? {}
          : { environmentLabelById: searchEnvironmentLabelById }),
        settledLimit: settledVisibleCount,
        now: layoutTime,
        workingShelfEnabled,
        workingShelfExpanded,
        projectFolders,
        sections: sectionsConfig,
        inboxReturnAt: inbox.returnedAt,
        isWorking: inbox.isWorking,
        snoozedShelfExpanded,
        settledShelfExpanded,
        selectedThreadKey: listedSelectedThreadKey,
        toggledGroupKeys,
        isListedSettled,
        unloadedSettledCount,
      }),
    [
      statusFilter,
      draftThreadKeys,
      pendingOrder,
      queuedThreadKeys,
      threads,
      environmentFilter,
      projectRefs,
      query,
      searchMatches,
      searchProjectTitleByKey,
      searchEnvironmentLabelById,
      listedSelectedThreadKey,
      settledVisibleCount,
      layoutTime,
      workingShelfEnabled,
      workingShelfExpanded,
      projectFolders,
      sectionsConfig,
      inbox,
      snoozedShelfExpanded,
      settledShelfExpanded,
      toggledGroupKeys,
      isListedSettled,
      unloadedSettledCount,
    ],
  );
  // Include live child threads in search results alongside top-level threads.
  const effectiveLayout = useMemo(() => {
    if (!searching || hasStatusFilter || childThreads.childrenByParent.size === 0) return layout;
    const scopedProjectKeys =
      projectRefs === null
        ? null
        : new Set(projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`));
    const scopedCandidates: EnvironmentThreadShell[] = [];
    for (const thread of threads) {
      if (environmentFilter !== "all" && thread.environmentId !== environmentFilter) continue;
      if (
        scopedProjectKeys !== null &&
        !scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)
      ) {
        continue;
      }
      scopedCandidates.push(thread);
      const children = childThreads.childrenByParent.get(
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      );
      if (children !== undefined && children.length > 0) {
        scopedCandidates.push(...children);
      }
    }
    const searchable = filterSearchableThreads(scopedCandidates, { includeChildThreads: true });
    const { results, contentMatches } = searchThreadList(
      searchable,
      query,
      searchMatches,
      Date.parse(layoutTime),
      {
        projectTitleOf: (thread) =>
          searchProjectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`),
        environmentLabelOf: (thread) => searchEnvironmentLabelById?.get(thread.environmentId),
      },
    );
    const existingByKey = new Map<string, ThreadListItem>();
    for (const item of layout.items) {
      existingByKey.set(
        scopedThreadKey(scopeThreadRef(item.thread.environmentId, item.thread.id)),
        item,
      );
    }
    const nextItems: ThreadListItem[] = results.map((thread, index) => {
      const existing = existingByKey.get(
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      );
      const isLast = index === results.length - 1;
      if (existing !== undefined) {
        return existing.isLast === isLast ? existing : { ...existing, isLast };
      }
      return {
        thread,
        variant: "card",
        snoozed: false,
        pinned: false,
        wokeAt: null,
        isLast,
      };
    });
    return {
      ...layout,
      items: nextItems,
      contentOnlyThreadKeys: new Set(
        contentMatches.map((thread) =>
          threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
        ),
      ),
    };
  }, [
    searching,
    hasStatusFilter,
    childThreads.childrenByParent,
    layout,
    projectRefs,
    threads,
    environmentFilter,
    query,
    searchMatches,
    layoutTime,
    searchProjectTitleByKey,
    searchEnvironmentLabelById,
  ]);
  const allShellsByKey = useMemo(() => {
    if (!searching) return null;
    const index = new Map<string, EnvironmentThreadShell>();
    for (const shell of allShells) {
      index.set(scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)), shell);
    }
    return index;
  }, [searching, allShells]);
  const olderSettledFailed = useOlderSettledShelfGrowth(
    olderSettledShelf,
    effectiveLayout.listedSettledThreads,
  );
  const scopedPendingTasks = useMemo(() => {
    const scopedProjectKeys =
      projectRefs === null
        ? null
        : new Set(projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`));
    return allPendingTasks.filter(
      (task) =>
        (environmentFilter === "all" || task.environmentId === environmentFilter) &&
        (scopedProjectKeys === null ||
          scopedProjectKeys.has(`${task.environmentId}:${task.projectId}`)),
    );
  }, [allPendingTasks, environmentFilter, projectRefs]);
  const pendingTasks = useMemo(() => {
    if (statusFilter !== "all" && statusFilter !== "draft") return [];
    const foldedQuery = foldSearchText(searchQuery);
    if (foldedQuery === "") return scopedPendingTasks;
    return scopedPendingTasks.filter((task) => foldSearchText(task.title).includes(foldedQuery));
  }, [statusFilter, scopedPendingTasks, searchQuery]);
  const snoozeLabelNow = `${now.slice(0, 16)}:00.000Z`;
  const items = useMemo(
    () =>
      buildThreadListRowItems({
        items: effectiveLayout.items,
        queuedThreadKeys,
        pendingTasks,
        projectFolders: effectiveLayout.projectFolders,
        sectionBlocks: effectiveLayout.sectionBlocks,
        workingCount: effectiveLayout.workingCount,
        workingShelfExpanded,
        workingShelfHeaderIndex: effectiveLayout.workingShelfHeaderIndex,
        snoozedCount: effectiveLayout.snoozedCount,
        snoozedShelfExpanded,
        snoozedShelfHeaderIndex: effectiveLayout.snoozedShelfHeaderIndex,
        settledCount: effectiveLayout.settledCount,
        settledShelfExpanded,
        settledShelfHeaderIndex: effectiveLayout.settledShelfHeaderIndex,
        snoozeLabelNow,
        moveAvailability: hasStatusFilter ? undefined : moveAvailability,
        groupHeadings: effectiveLayout.groupHeadings,
        resolve: m,
      }),
    [
      hasStatusFilter,
      effectiveLayout,
      queuedThreadKeys,
      pendingTasks,
      workingShelfExpanded,
      snoozedShelfExpanded,
      settledShelfExpanded,
      snoozeLabelNow,
      moveAvailability,
      m,
    ],
  );
  const jumpRows = useMemo(
    () => items.filter((entry) => entry.type === "list-thread" || entry.type === "list-pending"),
    [items],
  );
  // A new hold can freeze a different order while scrolling delays the native row update.
  const submittedJumpOrder = useRef<ReadonlyArray<string> | null>(null);
  const jumpHintsVisible = useSyncExternalStore(
    threadJumpHints.subscribe,
    threadJumpHints.getSnapshot,
    threadJumpHints.getSnapshot,
  );
  // Chats and Settings each keep a list mounted; only the one on screen may fix the numbering.
  const jumpHintByKey = useMemo(
    () =>
      jumpHintsVisible && focused
        ? threadJumpHintLabels(
            threadJumpHints.order(jumpRows.map((entry) => entry.key)),
            Platform.OS === "ios" ? "ios" : "android",
          )
        : null,
    [jumpHintsVisible, focused, jumpRows],
  );

  const visibleThreads = useMemo(
    () => items.flatMap((item) => (item.type === "list-thread" ? [item.item.thread] : [])),
    [items],
  );
  const visibleKeys = useMemo(() => visibleThreads.map(threadSelectionKey), [visibleThreads]);
  const visibleKeySet = useMemo(() => new Set(visibleKeys), [visibleKeys]);
  const visibleKeySetRef = useRef<ReadonlySet<string>>(visibleKeySet);
  useLayoutEffect(() => {
    visibleKeySetRef.current = visibleKeySet;
  }, [visibleKeySet]);
  const cancelSelectionForRender = resetSelection || !focused;
  const effectiveSelection = useMemo(
    () =>
      cancelSelectionForRender
        ? selection.active
          ? exitThreadSelection()
          : selection
        : pruneThreadSelection(selection, visibleKeySet),
    [cancelSelectionForRender, selection, visibleKeySet],
  );
  if (effectiveSelection !== selection) {
    setSelection(effectiveSelection);
  }
  const selectionMode = effectiveSelection.active;
  const deletingSelection = effectiveSelection.active && effectiveSelection.phase === "deleting";
  const selectedThreadKeys = effectiveSelection.active ? effectiveSelection.selectedKeys : null;
  const selectedThreads = useMemo(
    () =>
      selectedThreadKeys === null
        ? []
        : visibleThreads.filter((thread) => selectedThreadKeys.has(threadSelectionKey(thread))),
    [selectedThreadKeys, visibleThreads],
  );
  const allVisibleSelected = areAllVisibleThreadsSelected(effectiveSelection, visibleKeys);
  const bulkPlan = useMemo(
    () =>
      resolveBulkThreadActions({
        threads: selectedThreads,
        queuedThreadKeys,
        now,
        settlementEnvironmentIds,
        snoozeEnvironmentIds,
        pinningEnvironmentIds: listEnvironments.pinningEnvironmentIds,
        titleRegenerationEnvironmentIds: listEnvironments.titleRegenerationEnvironmentIds,
        canOperateEnvironment: (environmentId) =>
          operateScopes.get(environmentId)?.canOperate ?? false,
        isTriageAllowed: (environmentId) => {
          const scope = operateScopes.get(environmentId);
          return scope === undefined ? true : !scope.denied;
        },
      }),
    [
      queuedThreadKeys,
      selectedThreads,
      now,
      settlementEnvironmentIds,
      snoozeEnvironmentIds,
      listEnvironments.pinningEnvironmentIds,
      listEnvironments.titleRegenerationEnvironmentIds,
      operateScopes,
    ],
  );
  const latestBulkStateRef = useRef({ selectionMode, deletingSelection, bulkPlan });
  useLayoutEffect(() => {
    latestBulkStateRef.current = { selectionMode, deletingSelection, bulkPlan };
  }, [selectionMode, deletingSelection, bulkPlan]);

  const startMultiSelect = useCallback(
    (thread?: EnvironmentThreadShell) => {
      if (deletingSelection || hasStatusFilter) return;
      impactHaptic();
      setSelection((current) =>
        current.active && current.phase === "deleting"
          ? current
          : enterThreadSelection(thread === undefined ? undefined : threadSelectionKey(thread)),
      );
    },
    [hasStatusFilter, deletingSelection],
  );
  const toggleMultiSelect = useCallback((thread: EnvironmentThreadShell) => {
    const currentBulk = latestBulkStateRef.current;
    if (!currentBulk.selectionMode || currentBulk.deletingSelection) return;
    impactHaptic();
    setSelection((current) =>
      !current.active || current.phase === "deleting"
        ? current
        : toggleThreadSelection(
            pruneThreadSelection(current, visibleKeySetRef.current),
            threadSelectionKey(thread),
          ),
    );
  }, []);
  const cancelSelection = useCallback(() => {
    if (deletingSelection) return;
    setSelection((current) =>
      current.active && current.phase === "deleting" ? current : exitThreadSelection(),
    );
  }, [deletingSelection]);
  const toggleSelectAll = useCallback(() => {
    const currentBulk = latestBulkStateRef.current;
    if (!currentBulk.selectionMode || currentBulk.deletingSelection) return;
    impactHaptic();
    setSelection((current) =>
      !current.active || current.phase === "deleting"
        ? current
        : toggleSelectAllThreads(current, visibleKeys),
    );
  }, [visibleKeys]);

  const hasVisibleThreads = visibleThreads.length > 0;
  const hasActiveFilters =
    environmentFilter !== "all" || projectFilter !== "all" || hasStatusFilter;
  const showEnvironmentLabel = environmentCount > 1 && environmentFilter === "all";
  const resetFilters = useCallback(() => {
    clearStatusFilter();
    saveFilters({ environmentId: null, projectKey: null });
  }, [clearStatusFilter, saveFilters]);
  const attentionCount = layout.attentionCount;
  const draftCount = scopedPendingTasks.length + layout.statusCounts.draft;
  const attentionMenuLabel = m(threadStatusFilter.optionLabel("attention", attentionCount));
  const { rowChips, rowChipsKey } = useMemo(() => {
    const statusGroup = filterGroup<ThreadStatusFilter>(
      m(threadStatusFilter.heading),
      [
        {
          value: "all",
          label: m(threadStatusFilter.all),
        },
        {
          value: "attention",
          label: m(threadStatusFilter.optionLabel("attention", layout.statusCounts.attention)),
          systemImage: "tray",
        },
        {
          value: "working",
          label: m(threadStatusFilter.optionLabel("working", layout.statusCounts.working)),
          systemImage: "circle.dashed",
        },
        {
          value: "completed",
          label: m(threadStatusFilter.optionLabel("completed", layout.statusCounts.completed)),
          systemImage: "checkmark.circle",
        },
        {
          value: "draft",
          label: m(threadStatusFilter.optionLabel("draft", draftCount)),
          systemImage: "square.and.pencil",
        },
        {
          value: "snoozed",
          label: m(threadStatusFilter.optionLabel("snoozed", layout.statusCounts.snoozed)),
          systemImage: "alarm",
        },
      ],
      statusFilter,
      setStatusFilter,
    );
    const baseChips: ReadonlyArray<FilterGroup | ChipButton> = [statusGroup, ...listChips];
    const groups: ReadonlyArray<FilterGroup | ChipButton> = hasActiveFilters
      ? [
          ...baseChips,
          {
            id: "reset-filters",
            label: m(msg({ context: "verb, clears active thread list filters" })`Reset`),
            dismisses: true,
            onPress: resetFilters,
          },
        ]
      : baseChips;
    return {
      rowChips: groups,
      rowChipsKey: `status=${JSON.stringify(statusGroup.items)}:${chipsKey}:reset=${hasActiveFilters ? "on" : "off"}`,
    };
  }, [
    layout.statusCounts.attention,
    layout.statusCounts.working,
    layout.statusCounts.completed,
    layout.statusCounts.snoozed,
    draftCount,
    statusFilter,
    setStatusFilter,
    listChips,
    chipsKey,
    hasActiveFilters,
    m,
    resetFilters,
  ]);

  const projectIconFallbacksByKey = useMemo(
    () => homeProjectIconFallbacksByKey(projectScopes),
    [projectScopes],
  );
  const rowSearchQuery = threadSearch.query;
  const providersByEnvironmentId = listEnvironments.providersByEnvironmentId;
  // One resolver per provider list, so rows keep equal contexts until the providers change.
  const resolveProviderInstance = useMemo(
    () => createThreadRowProviderInstanceResolver(providersByEnvironmentId),
    [providersByEnvironmentId],
  );
  const threadRowLayout = useMemo(
    () =>
      withoutSidebarRowItem(
        resolveSidebarRowLayout(preferences.threadRowLayout, MOBILE_DEFAULT_STORED_LAYOUT),
        "terminals",
      ),
    [preferences.threadRowLayout],
  );
  const syncingEnvironmentIds = useAtomValueWhileVisible(staleThreadRowEnvironmentIdsAtom, focused);
  const contextFor = useCallback(
    (item: ThreadListThreadRow): ThreadRowContext => {
      const { thread, pinned } = item.item;
      const environmentId = thread.environmentId;
      const matchKey = threadSearchMatchKey({ environmentId, threadId: thread.id });
      // Only rows listed for their messages show one.
      const searchMatch = effectiveLayout.contentOnlyThreadKeys.has(matchKey)
        ? searchMatches.get(matchKey)
        : undefined;
      const operate = operateScopes.get(environmentId);
      const projectKey = `${environmentId}:${thread.projectId}`;
      return {
        project: projectByKey.get(projectKey) ?? null,
        projectDisplayName: projectDisplayNameByKey.get(projectKey) ?? null,
        projectIconFallbacks: projectIconFallbacksByKey.get(projectKey),
        canOperate: operate?.canOperate ?? false,
        operateDenied: operate?.denied ?? false,
        // Only rows from several environments name theirs, and not when narrowed to one host.
        environmentLabel: showEnvironmentLabel
          ? (labelByEnvironmentId.get(environmentId) ?? null)
          : null,
        machine: listEnvironments.machineByEnvironmentId.get(environmentId),
        providers: listEnvironments.providersByEnvironmentId.get(environmentId),
        providerInstance: resolveProviderInstance(thread),
        settlementSupported: settlementEnvironmentIds.has(environmentId),
        snoozeSupported: snoozeEnvironmentIds.has(environmentId),
        snoozePresets: listEnvironments.snoozePresetsByEnvironmentId.get(environmentId),
        pinningSupported: listEnvironments.pinningEnvironmentIds.has(environmentId),
        autoSettleOptOutSupported:
          listEnvironments.autoSettleOptOutEnvironmentIds.has(environmentId),
        titleRegenerationSupported:
          listEnvironments.titleRegenerationEnvironmentIds.has(environmentId),
        reorderSupported: hasStatusFilter
          ? false
          : pinned
            ? pinReorderEnvironmentIds.has(environmentId)
            : !activeReorderDisabled && activeReorderEnvironmentIds.has(environmentId),
        searchMatch,
        // Only rows that show the query get it, so a new one does not render the others.
        searchQuery: searchMatch ? rowSearchQuery : "",
        threadSwipes: preferences.threadSwipes,
        titleQuery: searchQuery,
        rowLayout: threadRowLayout,
        selected: effectivePrimaryHighlightKey === `${environmentId}:${thread.id}`,
        selectionMode,
        multiSelected: selectedThreadKeys?.has(`${environmentId}:${thread.id}`) ?? false,
        onStartMultiSelect: startMultiSelect,
        onToggleMultiSelect: toggleMultiSelect,
        sidebarPane: inSidebar,
        syncing: syncingEnvironmentIds.has(environmentId),
      };
    },
    [
      projectByKey,
      projectDisplayNameByKey,
      projectIconFallbacksByKey,
      operateScopes,
      showEnvironmentLabel,
      labelByEnvironmentId,
      listEnvironments,
      resolveProviderInstance,
      settlementEnvironmentIds,
      snoozeEnvironmentIds,
      pinReorderEnvironmentIds,
      activeReorderDisabled,
      activeReorderEnvironmentIds,
      hasStatusFilter,
      effectiveLayout.contentOnlyThreadKeys,
      searchMatches,
      rowSearchQuery,
      searchQuery,
      threadRowLayout,
      preferences.threadSwipes,
      effectivePrimaryHighlightKey,
      selectionMode,
      selectedThreadKeys,
      startMultiSelect,
      toggleMultiSelect,
      inSidebar,
      syncingEnvironmentIds,
    ],
  );
  const projectByKeyRef = useRef(projectByKey);
  useLayoutEffect(() => {
    projectByKeyRef.current = projectByKey;
  }, [projectByKey]);
  const messagesRef = useRef(m);
  useLayoutEffect(() => {
    messagesRef.current = m;
  }, [m]);
  const handleOpenChildThreadMain = useCallback(
    (thread: EnvironmentThreadShell) => {
      setInspectorChildThreadKey(null);
      const release = warmThread({ environmentId: thread.environmentId, threadId: thread.id });
      const project = projectByKeyRef.current.get(`${thread.environmentId}:${thread.projectId}`);
      selectSplitDetail<DetailRoutes, "Thread">(stackNavigation, splitRole, "Thread", {
        environmentId: thread.environmentId,
        threadId: thread.id,
        title: thread.title,
        subtitle: project?.title ?? "",
      });
      setTimeout(release, 1000);
    },
    [splitRole, stackNavigation],
  );
  const handleOpenChildThread = useCallback(
    (thread: EnvironmentThreadShell) => {
      const presentation = resolveMobileSideThreadPresentation({
        inspectorAvailable: inspectorColumnSupported,
      });
      if (
        presentation === "inspector" &&
        openInspectorChildThread({
          environmentId: thread.environmentId,
          threadId: thread.id,
          title: thread.title,
        })
      ) {
        return;
      }
      handleOpenChildThreadMain(thread);
    },
    [handleOpenChildThreadMain, inspectorColumnSupported],
  );
  const handleRenameChildThread = useCallback((thread: EnvironmentThreadShell) => {
    void Actions.renameThread(thread);
  }, []);
  const handleStopChildThread = useCallback((thread: EnvironmentThreadShell) => {
    impactHaptic();
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.interruptTurn,
      { environmentId: thread.environmentId, input: { threadId: thread.id } },
      { reportFailure: false },
    ).then((result) => {
      if (result._tag !== "Failure") return;
      const error = Cause.squash(result.cause);
      alert(
        messagesRef.current(msg("Could not stop thread")),
        error instanceof Error
          ? (errorDisplayMessage(error, messagesRef.current) ?? error.message)
          : messagesRef.current(msg("The thread could not be stopped.")),
      );
    });
  }, []);
  const handleArchiveChildThread = useCallback((thread: EnvironmentThreadShell) => {
    void Actions.archiveThread(thread);
  }, []);
  const { toggleOverflow: toggleChildOverflow, toggleCompleted: toggleChildCompleted } =
    childThreads;
  const childToggleHandlersRef = useRef(new Map<string, () => void>());
  const getChildToggleHandler = useCallback(
    (kind: "overflow" | "completed", parentKey: string): (() => void) => {
      const cacheKey = `${kind}:${parentKey}`;
      let handler = childToggleHandlersRef.current.get(cacheKey);
      if (handler === undefined) {
        handler = () => {
          if (kind === "overflow") toggleChildOverflow(parentKey);
          else toggleChildCompleted(parentKey);
        };
        childToggleHandlersRef.current.set(cacheKey, handler);
      }
      return handler;
    },
    [toggleChildOverflow, toggleChildCompleted],
  );
  const toggleShelf = useCallback((kind: ShelfKind) => {
    const key = SHELF_PREFERENCE[kind];
    void savePreferences({ [key]: !readPreferences()[key] });
  }, []);
  const toggleProjectFolder = useCallback((folderKey: string) => {
    const next = new Set(readPreferences().threadListCollapsedProjectFolders);
    const collapsed = !next.delete(folderKey);
    if (collapsed) {
      next.add(folderKey);
      setFolderVisibleLimitByKey((current) =>
        advanceProjectFolderVisibleLimit(current, folderKey, null),
      );
    }
    void savePreferences({ threadListCollapsedProjectFolders: [...next] });
  }, []);
  const allFolderKeys = useMemo(
    () => (layout.projectFolders ?? []).map((folder) => folder.key),
    [layout.projectFolders],
  );
  const canCollapseAllFolders = useMemo(
    () => allFolderKeys.some((key) => !collapsedProjectFolderKeys.has(key)),
    [allFolderKeys, collapsedProjectFolderKeys],
  );
  const canExpandAllFolders = useMemo(
    () => allFolderKeys.some((key) => collapsedProjectFolderKeys.has(key)),
    [allFolderKeys, collapsedProjectFolderKeys],
  );
  const collapseAllProjectFolders = useCallback(() => {
    if (allFolderKeys.length === 0) return;
    const next = new Set(readPreferences().threadListCollapsedProjectFolders);
    for (const key of allFolderKeys) next.add(key);
    setFolderVisibleLimitByKey(new Map());
    void savePreferences({ threadListCollapsedProjectFolders: [...next] });
  }, [allFolderKeys]);
  const expandAllProjectFolders = useCallback(() => {
    if (allFolderKeys.length === 0) return;
    const expandedSet = new Set(allFolderKeys);
    const next = readPreferences().threadListCollapsedProjectFolders.filter(
      (key) => !expandedSet.has(key),
    );
    void savePreferences({ threadListCollapsedProjectFolders: next });
  }, [allFolderKeys]);
  const toggleFilterProjectFolder = useCallback(
    (folderKey: string) => {
      saveFilters({ projectKey: projectFilter === folderKey ? null : folderKey });
    },
    [projectFilter, saveFilters],
  );
  const toggleThreadGroup = useCallback((heading: ThreadListGroupHeading) => {
    void savePreferences({
      threadListToggledGroups: toggleThreadGroupCollapse(
        readPreferences().threadListToggledGroups,
        heading.section,
        heading.group.id,
      ),
    });
  }, []);
  const setProjectFolderVisibleLimit = useCallback(
    (folderKey: string, nextVisibleLimit: number | null) => {
      setFolderVisibleLimitByKey((current) =>
        advanceProjectFolderVisibleLimit(current, folderKey, nextVisibleLimit),
      );
    },
    [],
  );
  const toggleSection = useCallback((section: SidebarSectionId) => {
    const next = new Set(readPreferences().threadListCollapsedSections);
    if (!next.delete(section)) {
      next.add(section);
      if (section === "projects") setProjectsVisibleLimit(undefined);
      if (section === "recent") setRecentVisibleLimit(undefined);
    }
    void savePreferences({ threadListCollapsedSections: [...next] });
  }, []);
  const moveSection = useCallback(
    (section: SidebarSectionId, direction: "up" | "down") => {
      const visibleIds = (layout.sectionBlocks ?? []).map((block) => block.section);
      const index = visibleIds.indexOf(section);
      const target = visibleIds[index + (direction === "up" ? -1 : 1)];
      if (target === undefined) return;
      const current = normalizeSidebarSectionOrder(readPreferences().sidebarSectionOrder);
      void savePreferences({
        sidebarSectionOrder: [...reorderSidebarSectionOrder(current, section, target)],
      });
    },
    [layout.sectionBlocks],
  );
  const resetSectionOrder = useCallback(() => {
    void savePreferences({ sidebarSectionOrder: [] });
  }, []);
  const scratchNewThreadProject = useMemo(
    () =>
      projects.find(
        (project) =>
          project.isScratch === true &&
          project.archivedAt == null &&
          (environmentFilter === "all" || project.environmentId === environmentFilter) &&
          operateScopes.get(project.environmentId)?.canOperate === true,
      ),
    [projects, environmentFilter, operateScopes],
  );
  const startNewThreadInProject = useCallback((picked: HomeProjectScope["representative"]) => {
    const project = readNewThreadProject(picked);
    beginNewChat();
    selectNewChatProject(project.environmentId, project.id);
    openNewChatWithDraft();
  }, []);
  const olderSettledState = olderSettledShelf.loading
    ? "loading"
    : olderSettledFailed
      ? "failed"
      : undefined;
  const retryOlderSettled = olderSettledShelf.retry;
  const showMoreSettled = useCallback(
    () =>
      showMoreOlderSettled({ retry: retryOlderSettled }, olderSettledFailed, () =>
        setSettledVisibleCount((count) => count + THREAD_LIST_SETTLED_PAGE_COUNT),
      ),
    [retryOlderSettled, olderSettledFailed],
  );

  const hasDisconnectedEnvironment = filterEnvironments.some(
    (environment) => environment.connectionState !== "connected",
  );
  const selectedEnvironmentLabel =
    environmentFilter === "all" ? null : (labelByEnvironmentId.get(environmentFilter) ?? null);
  const listEmpty =
    searchQuery !== "" && threadSearch.isPending
      ? {
          title: m(msg("Searching thread messages…")),
          detail: m(msg`Looking for "${{ query: searchQuery }}" in messages.`),
        }
      : searchQuery !== "" && threadSearch.failed
        ? {
            title: m(msg("Search failed")),
            detail: m(
              msg`Couldn't search messages for "${{ query: searchQuery }}". Change the search to try again.`,
            ),
          }
        : statusFilter !== "all" && searchQuery !== ""
          ? {
              title: m(threadStatusFilter.noMatch),
              detail: m(msg`No threads matching "${{ query: searchQuery }}".`),
            }
          : statusFilter !== "all"
            ? {
                title: m(threadStatusFilter.empty(statusFilter)),
                detail:
                  statusFilter === "attention" && hasDisconnectedEnvironment
                    ? m(threadStatusFilter.stale)
                    : "",
              }
            : searchQuery !== ""
              ? {
                  title: m(msg("No results")),
                  detail: m(msg`No threads matching "${{ query: searchQuery }}".`),
                }
              : projectScope !== null
                ? {
                    title: m(msg`No threads in ${{ name: projectScope.title }}`),
                    detail: m(msg("Choose another project or create a new task.")),
                  }
                : environmentFilter !== "all"
                  ? {
                      title:
                        selectedEnvironmentLabel === null
                          ? m(msg("No threads in this environment"))
                          : m(msg`No threads in ${{ name: selectedEnvironmentLabel }}`),
                      detail: m(msg("Choose another environment or create a new task.")),
                    }
                  : {
                      title: m(msg("No threads yet")),
                      detail: m(msg("Create a task to start a new coding session.")),
                    };

  const [rows] = useState(() => new ListDataSource<Rows>({ isContentEqualByType: rowContent }));
  const [noticeClearance, setNoticeClearance] = useState(0);
  // Only subscribe to the top safe area on iOS when rows could fit in one screen (shelf gap),
  // avoiding re-renders at cold launch and on every navigation-bar collapse frame while scrolling.
  const mightFitShelves =
    items.length * SHELF_MIN_HEIGHT < height &&
    (layout.workingCount > 0 || layout.snoozedCount > 0 || layout.settledCount > 0);
  const topInset = useSafeArea(
    ...(Platform.OS === "ios" && mightFitShelves ? ["top" as const] : []),
  ).top;
  const bottomInset = useBottomInset();
  const listBottomPadding = useListBottomPadding(LIST_END_GAP, noticeClearance);
  const listHeight =
    height -
    listBottomPadding -
    (Platform.OS === "ios" ? topInset + bottomInset : ANDROID_TOP_ROW_HEIGHT);
  const [shelfGap, setShelfGap] = useState(0);
  const canFit = mightFitShelves && items.length * SHELF_MIN_HEIGHT < listHeight;
  if (!canFit && shelfGap > 0) setShelfGap(0);
  const spacing = useMemo(
    () => (canFit && width > 0 ? measureChatRows(rows, listHeight, setShelfGap) : null),
    [canFit, rows, listHeight, width],
  );
  useLayoutEffect(() => spacing?.subscribe(), [spacing]);
  const gap = spacing === null ? 0 : shelfGap;
  const renderers = spacing?.renderers ?? chatRenderers;
  const chatsList = useMemo(
    () => (
      <List
        dataSource={rows}
        renderers={renderers}
        estimatedItemSize={72}
        contentPadding={{
          left: horizontalInsets.left,
          right: horizontalInsets.right,
          top: 0,
          bottom: listBottomPadding,
        }}
        layout={{ flex: 1 }}
      />
    ),
    [rows, renderers, horizontalInsets.left, horizontalInsets.right, listBottomPadding],
  );

  const hasAnyThreads =
    threads.some((thread) => thread.archivedAt === null) ||
    allPendingTasks.length > 0 ||
    layout.settledCount > 0 ||
    (boringSidebarEnabled &&
      (projects.some((project) => project.pinnedAt != null && project.archivedAt == null) ||
        projectScope !== null ||
        showEmptyRecent ||
        (layout.projectFolders?.length ?? 0) > 0 ||
        (layout.sectionBlocks?.length ?? 0) > 0));
  const preferredFolderProjectRef = useMemo(() => {
    if (listedSelectedThreadKey === null) return null;
    const thread = threads.find(
      (entry) => `${entry.environmentId}:${entry.id}` === listedSelectedThreadKey,
    );
    return thread ? { environmentId: thread.environmentId, projectId: thread.projectId } : null;
  }, [listedSelectedThreadKey, threads]);

  const { title: emptyTitle, detail: emptyDetail } = listEmpty;
  const hiddenSettledCount = layout.hiddenSettledCount;

  // Track which threads belong to Pinned, Working, or Settled shelves for exact grouped card boundaries.
  const { pinnedThreadSet, workingThreadSet, settledThreadSet } = useMemo(() => {
    const snoozedStart =
      layout.snoozedShelfHeaderIndex ?? layout.settledShelfHeaderIndex ?? layout.items.length;
    const workingStart = layout.workingShelfHeaderIndex;
    const settledStart = layout.settledShelfHeaderIndex;
    const activeEnd = workingStart ?? snoozedStart;
    const pinnedBlock = layout.sectionBlocks?.find((block) => block.section === "pinned");
    const pinnedThreads =
      layout.sectionBlocks != null
        ? pinnedBlock === undefined
          ? []
          : layout.items
              .slice(pinnedBlock.startIndex, pinnedBlock.startIndex + pinnedBlock.rowCount)
              .map((entry) => entry.thread)
        : (() => {
            let pinnedEnd = 0;
            while (pinnedEnd < activeEnd && layout.items[pinnedEnd]?.pinned) {
              pinnedEnd += 1;
            }
            return layout.items.slice(0, pinnedEnd).map((entry) => entry.thread);
          })();
    return {
      pinnedThreadSet: new Set(pinnedThreads),
      workingThreadSet:
        workingStart === null
          ? new Set<EnvironmentThreadShell>()
          : new Set(layout.items.slice(workingStart, snoozedStart).map((entry) => entry.thread)),
      settledThreadSet:
        settledStart === null
          ? new Set<EnvironmentThreadShell>()
          : new Set(layout.items.slice(settledStart).map((entry) => entry.thread)),
    };
  }, [
    layout.items,
    layout.sectionBlocks,
    layout.workingShelfHeaderIndex,
    layout.snoozedShelfHeaderIndex,
    layout.settledShelfHeaderIndex,
  ]);

  // Chats stays mounted under a thread. Submit rows only when Chats is visible. A layout effect
  // hands rows known at mount to the list in the commit that mounts it; the list applies them in
  // a microtask, so they draw in the same frame instead of a scheduler turn later.
  useLayoutEffect(() => {
    if (!focused || !hasAnyThreads) return;
    const shownChips = rowChips;
    const chips =
      environmentCount > 0 && shownChips.length > 0
        ? [
            {
              type: "chips" as const,
              key: `chips:${rowChipsKey}`,
              data: { groups: shownChips },
            },
          ]
        : [];
    const groupedEntries: Array<{
      readonly sectionId: string | null;
      readonly row: ListItem<Rows>;
    }> = [];
    let includesThread = false;
    let currentFolderSection: string | null = null;
    let pinnedHeaderInserted = false;
    let seenSectionHeader = false;
    const hasSectionBlocks = layout.sectionBlocks != null;
    const pinnedCount = flatResults || hasSectionBlocks ? 0 : pinnedThreadSet.size;
    const pushGrouped = (sectionId: string | null, row: ListItem<Rows>) => {
      groupedEntries.push({ sectionId: inSidebar ? null : sectionId, row });
    };
    const ensurePinnedHeader = () => {
      if (pinnedHeaderInserted || pinnedCount === 0 || flatResults) return;
      pinnedHeaderInserted = true;
      pushGrouped(null, {
        type: "pinnedHeader",
        key: "pinned-header",
        data: { count: pinnedCount, sidebarPane: inSidebar },
      });
    };
    for (const entry of items) {
      if (entry.type === "list-thread") {
        includesThread = true;
        const isPinnedRow = !flatResults && pinnedThreadSet.has(entry.item.thread);
        if (isPinnedRow) ensurePinnedHeader();
        const sectionId = flatResults
          ? "search"
          : isPinnedRow
            ? "pinned"
            : entry.item.recent === true
              ? "section:recent"
              : entry.item.variant === "folder"
                ? (currentFolderSection ?? "active")
                : workingThreadSet.has(entry.item.thread)
                  ? "shelf:working"
                  : entry.item.snoozed
                    ? "shelf:snoozed"
                    : settledThreadSet.has(entry.item.thread) || entry.item.variant === "slim"
                      ? "shelf:settled"
                      : "active";
        const parentSection: ThreadListSection = isPinnedRow
          ? "pinned"
          : workingThreadSet.has(entry.item.thread)
            ? "working"
            : entry.item.snoozed
              ? "snoozed"
              : settledThreadSet.has(entry.item.thread) || entry.item.variant === "slim"
                ? "settled"
                : "active";
        const parentKey = scopedThreadKey(
          scopeThreadRef(entry.item.thread.environmentId, entry.item.thread.id),
        );
        const childGroup = flatResults
          ? null
          : childThreads.getParentChildRows(parentSection, parentKey);
        const childThreadToggle =
          childGroup !== null && childGroup.parentMeta.hasChildren
            ? {
                hasChildren: true,
                collapsed: childGroup.parentMeta.isParentCollapsed,
                childCount: childGroup.parentMeta.childCount,
                onToggle: () => childThreads.toggleParentCollapsed(parentSection, parentKey),
              }
            : undefined;
        const searchParentContext =
          searching && allShellsByKey !== null
            ? resolveSearchResultParentContext(entry.item.thread, allShellsByKey)
            : null;
        const childSearchHint =
          searchParentContext === null
            ? undefined
            : {
                kind: searchParentContext.kind,
                parentTitle: searchParentContext.parentTitle,
              };
        pushGrouped(sectionId, {
          type: threadRowCellType(entry.item),
          key: entry.key,
          data: {
            item: entry,
            context: contextFor(entry),
            jumpHint: jumpHintByKey?.get(entry.key),
            childThreadToggle,
            hideSubagentsBadge: childGroup?.parentMeta.hideSubagentsBadge === true,
            childSearchHint,
          },
        });
        if (childGroup !== null && childGroup.items.length > 0) {
          for (const childRow of childGroup.items) {
            if (childRow.kind === "child-thread") {
              const childCanOperate =
                operateScopes.get(childRow.entry.thread.environmentId)?.canOperate ?? false;
              pushGrouped(sectionId, {
                type: "childThread",
                key: childRow.key,
                data: {
                  item: childRow,
                  onPress: handleOpenChildThread,
                  onOpenMain: inspectorColumnSupported ? handleOpenChildThreadMain : undefined,
                  onRename: handleRenameChildThread,
                  onStop: handleStopChildThread,
                  onArchive: handleArchiveChildThread,
                  canOperate: childCanOperate,
                  sidebarPane: inSidebar,
                },
              });
            } else {
              pushGrouped(sectionId, {
                type: "childToggle",
                key: childRow.key,
                data: {
                  item: childRow,
                  onPress: getChildToggleHandler(
                    childRow.kind === "child-overflow-toggle" ? "overflow" : "completed",
                    parentKey,
                  ),
                  sidebarPane: inSidebar,
                },
              });
            }
          }
        }
      } else if (entry.type === "list-group") {
        if (entry.heading.section === "pinned") ensurePinnedHeader();
        const sectionId = flatResults
          ? "search"
          : entry.heading.section === "pinned"
            ? "pinned"
            : entry.heading.section === "working"
              ? "shelf:working"
              : entry.heading.section === "snoozed"
                ? "shelf:snoozed"
                : entry.heading.section === "settled"
                  ? "shelf:settled"
                  : "active";
        pushGrouped(sectionId, {
          type: "group",
          key: entry.key,
          data: {
            heading: entry.heading,
            sharedWakeLabelText: entry.sharedWakeLabelText,
            ...threadGroupHeadingPermissions({
              heading: entry.heading,
              canOperate: (id) => operateScopes.get(id)?.canOperate === true,
              canTriage: (id) => operateScopes.get(id)?.denied !== true,
              pinningEnvironmentIds: listEnvironments.pinningEnvironmentIds,
              settlementEnvironmentIds,
              snoozeEnvironmentIds,
            }),
            snoozePresetSettings: listEnvironments.snoozePresetsByEnvironmentId.get(
              entry.heading.environmentIds[0]!,
            ),
            newThreadDestinations: groupDestinationsOf(entry.heading.group.id),
            sidebarPane: inSidebar,
            onToggle: () => toggleThreadGroup(entry.heading),
          },
        });
      } else if (entry.type === "list-pending") {
        const environmentId = entry.pendingTask.environmentId;
        pushGrouped("pending", {
          type: "pending",
          key: entry.key,
          data: {
            task: entry.pendingTask,
            showDivider: entry.showPendingDivider,
            environmentLabel: showEnvironmentLabel
              ? (labelByEnvironmentId.get(environmentId) ?? null)
              : null,
            machine: machineByEnvironmentId.get(environmentId),
            sidebarPane: inSidebar,
            projectIconFallbacks: projectIconFallbacksByKey.get(
              `${environmentId}:${entry.pendingTask.projectId}`,
            ),
            jumpHint: jumpHintByKey?.get(entry.key),
          },
        });
      } else if (entry.type === "list-project-folder") {
        const scope = folderScopeByKey.get(entry.folderKey);
        if (scope === undefined) continue;
        currentFolderSection = `folder:${entry.folderKey}`;
        const targetProject = resolveProjectFolderNewThreadProject({
          scope,
          preferredProjectRef: preferredFolderProjectRef,
          canOperate: (environmentId) => operateScopes.get(environmentId)?.canOperate ?? false,
        });
        pushGrouped(currentFolderSection, {
          type: "projectFolder",
          key: entry.key,
          data: {
            scope,
            collapsed: entry.collapsed,
            totalCount: entry.totalCount,
            hiddenCount: entry.hiddenCount,
            dot: entry.dot,
            isFilteredToProject: projectFilter === entry.folderKey,
            canCollapseAll: canCollapseAllFolders,
            canExpandAll: canExpandAllFolders,
            sidebarPane: inSidebar,
            onToggle: () => toggleProjectFolder(entry.folderKey),
            onFilterProject: () => toggleFilterProjectFolder(entry.folderKey),
            onCollapseAll: collapseAllProjectFolders,
            onExpandAll: expandAllProjectFolders,
            ...(targetProject
              ? {
                  newThreadProjectKey: `${targetProject.environmentId}:${targetProject.id}`,
                  onNewThread: () => startNewThreadInProject(targetProject),
                }
              : {}),
          },
        });
      } else if (entry.type === "list-section-header") {
        const isFirst = !seenSectionHeader;
        seenSectionHeader = true;
        if (entry.section === "projects") currentFolderSection = null;
        const recentTarget = entry.section === "recent" ? scratchNewThreadProject : undefined;
        pushGrouped(null, {
          type: "sectionHeader",
          key: entry.key,
          data: {
            section: entry.section,
            count: entry.count,
            hiddenCount: entry.hiddenCount,
            collapsed: entry.collapsed,
            dot: entry.dot,
            canMoveUp: entry.canMoveUp,
            canMoveDown: entry.canMoveDown,
            canResetOrder: !isDefaultSectionOrder,
            canCollapseProjects: entry.section === "projects" && canCollapseAllFolders,
            canExpandProjects: entry.section === "projects" && canExpandAllFolders,
            isFirst,
            sidebarPane: inSidebar,
            onToggle: () => toggleSection(entry.section),
            onMoveUp: () => moveSection(entry.section, "up"),
            onMoveDown: () => moveSection(entry.section, "down"),
            onResetOrder: resetSectionOrder,
            ...(entry.section === "projects"
              ? {
                  onCollapseProjects: collapseAllProjectFolders,
                  onExpandProjects: expandAllProjectFolders,
                }
              : {}),
            ...(recentTarget
              ? {
                  newThreadProjectKey: `${recentTarget.environmentId}:${recentTarget.id}`,
                  onNewThread: () => startNewThreadInProject(recentTarget),
                }
              : {}),
          },
        });
      } else if (entry.type === "list-section-more") {
        pushGrouped(`section:${entry.section}`, {
          type: "sectionMore",
          key: entry.key,
          data: {
            hiddenCount: entry.hiddenCount,
            nextVisibleLimit: entry.nextVisibleLimit,
            sidebarPane: inSidebar,
            onPress: () => {
              const nextLimit = entry.hiddenCount > 0 ? entry.nextVisibleLimit : undefined;
              if (entry.section === "projects") setProjectsVisibleLimit(nextLimit);
              else setRecentVisibleLimit(nextLimit);
            },
          },
        });
      } else if (entry.type === "list-project-folder-more") {
        pushGrouped(`folder:${entry.folderKey}`, {
          type: "projectFolderMore",
          key: entry.key,
          data: {
            hiddenCount: entry.hiddenCount,
            nextVisibleLimit: entry.nextVisibleLimit,
            sidebarPane: inSidebar,
            onPress: () =>
              setProjectFolderVisibleLimit(
                entry.folderKey,
                entry.hiddenCount > 0 ? entry.nextVisibleLimit : null,
              ),
          },
        });
      } else {
        const kind: ShelfKind =
          entry.type === "list-working-shelf"
            ? "working"
            : entry.type === "list-snoozed-shelf"
              ? "snoozed"
              : "settled";
        pushGrouped(`shelf:${kind}`, {
          type: "shelf",
          key: entry.key,
          data: {
            kind,
            count: entry.count,
            expanded: entry.expanded,
            onToggle: () => toggleShelf(kind),
            sidebarPane: inSidebar,
          },
        });
      }
    }
    if (groupedEntries.length === 0) {
      pushGrouped(null, {
        type: "empty",
        key: "empty",
        data: { title: emptyTitle, detail: emptyDetail },
      });
    }
    if (
      searching &&
      describeThreadSearchStatus(
        {
          status: threadSearch.status,
          isPending: threadSearch.isPending,
          messagesSkippedForShortQuery: isShortQueryWithoutMessageTokens(searchQuery),
        },
        m,
      ) !== null
    ) {
      pushGrouped(null, {
        type: "searchNotice",
        key: "search-notice",
        data: {
          status: threadSearch.status,
          isPending: threadSearch.isPending,
          query: searchQuery,
          horizontalPadding: inSidebar ? 12 : 16,
        },
      });
    }
    if (settledShelfExpanded && hiddenSettledCount > 0) {
      pushGrouped("shelf:settled", {
        type: "showMore",
        key: "show-more",
        data: {
          hiddenCount: hiddenSettledCount,
          state: olderSettledState,
          onPress: showMoreSettled,
          sidebarPane: inSidebar,
        },
      });
    }
    let seenCardSection = false;
    const listRows: ListItem<Rows>[] = groupedEntries.map((entry, index) => {
      const { sectionId, row } = entry;
      if (sectionId === null) return row;
      const prevSame = index > 0 && groupedEntries[index - 1]?.sectionId === sectionId;
      const nextSame =
        index + 1 < groupedEntries.length && groupedEntries[index + 1]?.sectionId === sectionId;
      const cardPosition: CardPosition =
        !prevSame && !nextSame ? "single" : !prevSame ? "first" : !nextSame ? "last" : "middle";
      const prevRow = index > 0 ? groupedEntries[index - 1]?.row : undefined;
      const cardTopGap =
        !prevSame &&
        seenCardSection &&
        prevRow?.type !== "pinnedHeader" &&
        prevRow?.type !== "sectionHeader";
      if (!prevSame) seenCardSection = true;
      switch (row.type) {
        case "thread":
        case "threadGroup":
        case "threadSlim":
          return { ...row, data: { ...row.data, cardPosition, cardTopGap } };
        case "childThread":
          return { ...row, data: { ...row.data, cardPosition } };
        case "childToggle":
          return { ...row, data: { ...row.data, cardPosition } };
        case "group":
          return { ...row, data: { ...row.data, cardPosition, cardTopGap } };
        case "pending":
          return { ...row, data: { ...row.data, cardPosition, cardTopGap } };
        case "projectFolder":
          return { ...row, data: { ...row.data, cardPosition, cardTopGap } };
        case "projectFolderMore":
          return { ...row, data: { ...row.data, cardPosition } };
        case "sectionMore":
          return { ...row, data: { ...row.data, cardPosition } };
        case "shelf":
          return { ...row, data: { ...row.data, cardPosition, cardTopGap } };
        case "showMore":
          return { ...row, data: { ...row.data, cardPosition } };
        default:
          return row;
      }
    });
    const next: ListItem<Rows>[] = [...chips, ...listRows];
    if (gap > 0) {
      const firstShelf = next.findIndex((row) => row.type === "shelf");
      if (firstShelf >= 0) {
        next.splice(firstShelf, 0, { type: "shelfGap", key: "shelf-gap", height: gap, data: null });
      }
    }
    if (Platform.OS === "android") {
      next.unshift({ type: "shelfGap", key: "top", height: ANDROID_TOP_ROW_HEIGHT, data: null });
    }
    // Retained row versions still incur a native snapshot apply when the source publishes.
    const changed =
      rows.itemCount !== next.length ||
      next.some((item, index) => !sameListItem(rows.getItem(index), item));
    const submit = () => {
      if (changed) rows.replaceData(next);
      submittedJumpOrder.current = jumpHintByKey ? [...jumpHintByKey.keys()] : null;
      if (includesThread) markFirstThreadRowsSubmitted();
    };
    if (changed && rows.itemCount > 0 && isListScrolling()) {
      let cancelled = false;
      void waitForScrollIdle().then(() => {
        if (!cancelled) submit();
      });
      return () => {
        cancelled = true;
      };
    }
    submit();
  }, [
    focused,
    hasAnyThreads,
    environmentCount,
    showEnvironmentLabel,
    searching,
    flatResults,
    layout.sectionBlocks,
    pinnedThreadSet,
    workingThreadSet,
    settledThreadSet,
    childThreads,
    allShellsByKey,
    inspectorColumnSupported,
    handleOpenChildThread,
    handleOpenChildThreadMain,
    handleRenameChildThread,
    handleStopChildThread,
    handleArchiveChildThread,
    getChildToggleHandler,
    isDefaultSectionOrder,
    scratchNewThreadProject,
    toggleSection,
    moveSection,
    resetSectionOrder,
    projectFilter,
    canCollapseAllFolders,
    canExpandAllFolders,
    toggleFilterProjectFolder,
    collapseAllProjectFolders,
    expandAllProjectFolders,
    rowChipsKey,
    rowChips,
    gap,
    items,
    jumpHintByKey,
    contextFor,
    labelByEnvironmentId,
    machineByEnvironmentId,
    projectIconFallbacksByKey,
    operateScopes,
    listEnvironments,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    folderScopeByKey,
    preferredFolderProjectRef,
    toggleProjectFolder,
    toggleThreadGroup,
    groupDestinationsOf,
    setProjectFolderVisibleLimit,
    startNewThreadInProject,
    toggleShelf,
    emptyTitle,
    emptyDetail,
    searchQuery,
    threadSearch.status,
    threadSearch.isPending,
    m,
    settledShelfExpanded,
    hiddenSettledCount,
    olderSettledState,
    showMoreSettled,
    rows,
    inSidebar,
  ]);

  // Cancel and the clear button empty the field in one step; apps/mobile remembers the search then.
  const handleSearchChange = (text: string) => {
    if (text.trim() === "" && searchQuery.length > 1) {
      rememberThreadSearch(searchQuery);
    }
    changeQuery(text);
  };
  const openEnvironments = () =>
    openAppLink({ kind: "settings", screen: { name: "Environments" } });
  const openAddEnvironment = () =>
    openAppLink({ kind: "settings", screen: { name: "AddEnvironment" } });
  const emptyState = deriveHomeEmptyState(workspaceState, projects.length, m);

  useHardwareKeyboardCommand(THREAD_JUMP_KEYBINDING_COMMANDS, (command) => {
    if (deletingSelection) return false;
    const index = threadJumpIndex(command);
    if (index < 0) return false;
    const order =
      submittedJumpOrder.current ?? threadJumpHints.order(jumpRows.map((row) => row.key));
    const key = order[index];
    const entry = jumpRows.find((row) => row.key === key);
    if (entry === undefined) return false;
    if (selectionMode) cancelSelection();
    if (entry.type === "list-pending") {
      const { pendingTask } = entry;
      void openPendingTask(
        pendingTask,
        environmentCount > 1 ? (labelByEnvironmentId.get(pendingTask.environmentId) ?? null) : null,
      );
      return true;
    }
    selectThreadSearchResult(contextFor(entry).searchMatch);
    openAppLink({
      kind: "thread",
      environmentId: entry.item.thread.environmentId,
      threadId: entry.item.thread.id,
    });
    return true;
  });

  useHardwareKeyboardCommand("cycleHost", () => {
    const next = nextEnvironmentId(
      filterEnvironments,
      environmentFilter === "all" ? null : environmentFilter,
    );
    if (next === null) return false;
    saveFilters({ environmentId: next, projectKey: null });
    return true;
  });

  useHardwareKeyboardCommand(
    selectionMode && !deletingSelection ? SELECTION_DISMISS_COMMANDS : NO_HARDWARE_COMMANDS,
    () => {
      if (!selectionMode || deletingSelection) return false;
      cancelSelection();
      return true;
    },
  );

  useLayoutEffect(() => {
    if (Platform.OS !== "android" || !focused || !selectionMode || deletingSelection) return;
    stackNavigation.setOptions({ onAndroidBackPress: cancelSelection });
    return () => stackNavigation.setOptions({ onAndroidBackPress: undefined });
  }, [stackNavigation, focused, selectionMode, deletingSelection, cancelSelection]);

  const snoozeEnvironmentId = bulkPlan.snooze[0]?.environmentId;
  const snoozePresetSettings =
    snoozeEnvironmentId === undefined
      ? undefined
      : listEnvironments.snoozePresetsByEnvironmentId.get(snoozeEnvironmentId);

  const handleBulkSettle = () => {
    if (deletingSelection || bulkPlan.settle.length === 0) return;
    cancelSelection();
    void Actions.settleThreads(bulkPlan.settle);
  };
  const handleBulkUnsettle = () => {
    if (deletingSelection || bulkPlan.unsettle.length === 0) return;
    cancelSelection();
    void Actions.unsettleThreads(bulkPlan.unsettle);
  };
  const handleBulkSnooze = useCallback(
    (snoozedUntil: string) => {
      const current = latestBulkStateRef.current;
      if (
        !current.selectionMode ||
        current.deletingSelection ||
        current.bulkPlan.snooze.length === 0
      ) {
        return;
      }
      cancelSelection();
      void Actions.snoozeThreads(current.bulkPlan.snooze, snoozedUntil);
    },
    [cancelSelection],
  );
  const handleBulkUnsnooze = () => {
    if (deletingSelection || bulkPlan.unsnooze.length === 0) return;
    cancelSelection();
    void Actions.unsnoozeThreads(bulkPlan.unsnooze);
  };
  const handleBulkPin = () => {
    if (deletingSelection || bulkPlan.pin.length === 0) return;
    cancelSelection();
    void Actions.pinThreads(bulkPlan.pin);
  };
  const handleBulkUnpin = () => {
    if (deletingSelection || bulkPlan.unpin.length === 0) return;
    cancelSelection();
    void Actions.unpinThreads(bulkPlan.unpin);
  };
  const handleBulkRegenerateTitles = () => {
    if (deletingSelection || bulkPlan.regenerateTitle.length === 0) return;
    cancelSelection();
    void Actions.regenerateThreadTitles(bulkPlan.regenerateTitle);
  };
  const handleBulkMarkUnread = () => {
    if (deletingSelection || bulkPlan.markUnread.length === 0) return;
    cancelSelection();
    void Actions.markThreadsUnread(bulkPlan.markUnread);
  };
  const handleBulkArchive = () => {
    if (deletingSelection || bulkPlan.archive.length === 0) return;
    cancelSelection();
    void Actions.archiveThreads(bulkPlan.archive);
  };
  const handleBulkDelete = () => {
    if (deletingSelection || bulkPlan.delete.length === 0) return;
    setSelection((current) => beginThreadSelectionDelete(current));
    void Actions.confirmDeleteThreads(bulkPlan.delete).then(
      (deletedKeys) => {
        setSelection((current) =>
          finishThreadSelectionDelete(current, deletedKeys, visibleKeySetRef.current),
        );
      },
      () => {
        setSelection((current) =>
          finishThreadSelectionDelete(current, new Set(), visibleKeySetRef.current),
        );
      },
    );
  };

  const navMenuItems = [
    {
      id: "attention-only",
      title: attentionMenuLabel,
      icon: "tray",
      selected: statusFilter === "attention",
      onPress: toggleAttentionOnly,
    },
    {
      id: "view-mode:timeline",
      title: m(SIDEBAR_LAYOUT_MODE_LABELS.timeline),
      icon: "list.bullet",
      selected: sidebarLayoutMode === "timeline",
      onPress: () => {
        if (sidebarLayoutMode !== "timeline") {
          void savePreferences(sidebarLayoutModePatch("timeline"));
        }
      },
    },
    {
      id: "view-mode:folders",
      title: m(SIDEBAR_LAYOUT_MODE_LABELS.projects),
      icon: "folder",
      selected: sidebarLayoutMode === "projects",
      onPress: () => {
        if (sidebarLayoutMode !== "projects") {
          void savePreferences(sidebarLayoutModePatch("projects"));
        }
      },
    },
    {
      id: "view-mode:sections",
      title: m(SIDEBAR_LAYOUT_MODE_LABELS.sections),
      icon: "square.grid.2x2",
      selected: sidebarLayoutMode === "sections",
      onPress: () => {
        if (sidebarLayoutMode !== "sections") {
          void savePreferences(sidebarLayoutModePatch("sections"));
        }
      },
    },
    ...(boringSidebarEnabled && canCollapseAllFolders
      ? [
          {
            id: "folders:collapse-all",
            title: m(msg("Collapse all projects")),
            icon: "chevron.right",
            onPress: collapseAllProjectFolders,
          },
        ]
      : []),
    ...(boringSidebarEnabled && canExpandAllFolders
      ? [
          {
            id: "folders:expand-all",
            title: m(msg("Expand all projects")),
            icon: "chevron.down",
            onPress: expandAllProjectFolders,
          },
        ]
      : []),
    ...(hasVisibleThreads && !hasStatusFilter
      ? [
          {
            id: "select-threads",
            title: selectionMode ? m(msg("Done selecting")) : m(msg("Select threads")),
            icon: "checkmark.circle",
            onPress: selectionMode ? cancelSelection : () => startMultiSelect(),
          },
        ]
      : []),
  ];

  return (
    <View
      gestureRecognizers={touchRecognizers}
      layout={{ flex: 1 }}
      style={{ background: inSidebar ? theme.drawer : theme.listCanvas }}
    >
      {focused ? null : <HiddenInboxObserver searching={searching} />}
      <NavigationBar
        groupedSurface={!inSidebar}
        title={{
          text: "T3 Code",
          brand: true,
          ...(connectionStatus === null
            ? {}
            : {
                status: {
                  label: connectionStatus.label,
                  progress: connectionStatus.showsProgress,
                  syncing: connectionStatus.syncing,
                  onPress: openEnvironments,
                },
              }),
        }}
        search={{
          placeholder: m(msg("Search threads")),
          onChange: handleSearchChange,
          onActiveChange: setSearchOpen,
          field: searchField,
        }}
        menu={{
          title: m(msg("View options")),
          items: navMenuItems,
        }}
        railCompose
      />
      {hasAnyThreads ? (
        chatsList
      ) : (
        <HomeEmptyState
          title={
            statusFilter !== "all" ? m(threadStatusFilter.empty(statusFilter)) : emptyState.title
          }
          detail={
            statusFilter !== "all"
              ? statusFilter === "attention" && hasDisconnectedEnvironment
                ? m(threadStatusFilter.stale)
                : emptyState.detail
              : emptyState.detail
          }
          loading={emptyState.loading}
          sidebarPane={inSidebar}
          {...(statusFilter !== "all"
            ? { action: { label: m(threadStatusFilter.clear), onPress: clearStatusFilter } }
            : emptyState.showsAddEnvironment
              ? { action: { label: m(msg("Add environment")), onPress: openAddEnvironment } }
              : {})}
        />
      )}
      <ThreadSearchRecents
        active={searchOpen && !hasStatusFilter}
        hasQuery={searchQuery !== ""}
        searches={preferences.threadSearchHistory}
        sidebarPane={inSidebar}
        onSelect={searchField.setText}
        onClear={() => void savePreferences({ threadSearchHistory: [] })}
      />
      {selectionMode ? (
        <ThreadListSelectionBar
          plan={bulkPlan}
          selectedCount={selectedThreads.length}
          visibleCount={visibleThreads.length}
          allVisibleSelected={allVisibleSelected}
          busy={deletingSelection}
          now={now}
          snoozePresetSettings={snoozePresetSettings}
          onCancel={cancelSelection}
          onToggleSelectAll={toggleSelectAll}
          onSettle={handleBulkSettle}
          onUnsettle={handleBulkUnsettle}
          onSnooze={handleBulkSnooze}
          onUnsnooze={handleBulkUnsnooze}
          onPin={handleBulkPin}
          onUnpin={handleBulkUnpin}
          onRegenerateTitles={handleBulkRegenerateTitles}
          onMarkUnread={handleBulkMarkUnread}
          onArchive={handleBulkArchive}
          onDelete={handleBulkDelete}
          onClearanceChange={setNoticeClearance}
        />
      ) : (
        <HostPressurePill
          onClearanceChange={setNoticeClearance}
          onOpenThread={(target) =>
            selectSplitDetail<DetailRoutes, "Thread">(stackNavigation, splitRole, "Thread", {
              environmentId: target.environmentId,
              threadId: target.threadId,
              title: target.title ?? "",
              subtitle: "",
            })
          }
        />
      )}
    </View>
  );
}
