import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveMobileSideThreadPresentation } from "@t3tools/client-runtime/side-thread";
import {
  createListedThreadGroupsCache,
  createThreadGroupDestinationsCache,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  attentionFilter,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadGroupHeadingPermissions,
  threadListRowsAreEqual,
  type ThreadListSection,
  type ThreadListSectionsConfig,
} from "@t3tools/client-runtime/state/thread-list";
import type { SidebarChildThreadEntry } from "@t3tools/client-runtime/state/sidebar-child-threads";
import type {
  ParentChildRowMeta,
  ThreadListChildRowItem,
} from "@t3tools/client-runtime/state/thread-list-child-rows";
import {
  resolveThreadActivityTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import type { SidebarRowLayout, SidebarRowToken } from "@t3tools/client-runtime/thread-row-layout";
import { useGT, useMessages } from "gt-react-native";

import { useContentTopInset } from "../../components/ui/useBarInset";
import { usePaneRole } from "../../components/ui/Pane";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { RecentSearchList } from "./RecentSearchList";
import { useActiveNewTask } from "../../state/active-new-task";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { ThreadMoveDestination } from "../threads/threadOrder";
import type { LegendListRef, LegendListState } from "@legendapp/list/react-native";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { THREAD_LIST_ROW_LAYOUT } from "../threads/threadListAnimations";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import {
  filterSearchableThreads,
  resolveSearchResultParentContext,
  threadSearchMatchKey,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
  type SearchResultParentContext,
} from "@t3tools/client-runtime/state/thread-search";
import type { ThreadSelectionState } from "@t3tools/client-runtime/state/thread-selection";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { SidebarProjectGroupingMode, SidebarSectionId } from "@t3tools/contracts/settings";
import { foldSearchQuery, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { useAtomValue } from "@effect/atom-react";
import { useNavigationState } from "@react-navigation/native";
import { use, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import {
  Platform,
  ScrollView,
  useWindowDimensions,
  View,
  type ScrollViewProps,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { NativeScrollViewMarker as ScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { cn } from "../../lib/cn";
import {
  ANDROID_READING_MAX_WIDTH,
  deriveCenteredContentHorizontalPadding,
} from "../../lib/layout";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { useDelegatedUnderParent } from "../../state/entities";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import type { WorkspaceEnvironment, WorkspaceState } from "../../state/workspaceModel";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { launchIsSettled, whenLaunchSettled } from "../../lib/launchSettled";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import {
  NativePrimaryColumnContext,
  NativeWorkspaceTabActivityContext,
} from "../../native/v5-workspace-context";
import {
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../native/native-layout-metrics";
import { useWorkspaceListEmptyTopInset } from "../layout/workspace/workspace-list-insets";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { ThreadSearchCoverageNotice } from "../threads/ThreadSearchCoverageNotice";
import { useThreadListSearchMatches } from "../threads/useThreadListSearchMatches";
import {
  useThreadListProjectFolders,
  useThreadList,
  useThreadListSnoozePresets,
} from "../threads/useThreadList";
import { useSidebarRowThreadKey } from "../threads/useSidebarRowThreadKey";
import {
  ParentChildBranchStem,
  ParentChildCollapseToggle,
  SidebarChildThreadRow,
  SidebarChildToggleRow,
} from "../threads/SidebarChildThreadRow";
import {
  selectedThreadRowColors,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_ROW_DIVIDERS,
  THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "../threads/thread-list-row-appearance";
import { ThreadSearchMatchExcerpt } from "../threads/thread-search-match";
import {
  selectInspectorThreadKeyFromNavigationState,
  useMobileSidebarChildThreads,
} from "../threads/useMobileSidebarChildThreads";
import { useWorkspacePaneState } from "../layout/AdaptiveWorkspaceLayout";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useSearchScrollRestoration } from "../layout/workspace/useSearchScrollRestoration";
import { ThreadJumpHintBadge } from "../keyboard/ThreadJumpHintBadge";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { usePendingThreadOrder } from "../../state/thread-order";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { threadListEnvironmentsAtom, threadListSnoozePresetsAtom } from "../../state/presentation";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { showMoreOlderSettled } from "../../state/olderSettledShelf";
import { useThreadRowLayout, useThreadSwipes } from "../threads/thread-row-layout";
import {
  renderThreadListProjectFolderRow,
  renderThreadListSectionRow,
  ThreadListGroupHeader,
  ThreadListPendingRow,
  ThreadListRow,
  ThreadListSettledShelfHeader,
  ThreadListShowMoreRow,
  ThreadListSnoozedShelfHeader,
  ThreadListWorkingShelfHeader,
} from "../threads/thread-list-items";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import { isThreadListRowItem, type ThreadListRowItem } from "../threads/threadList";
import {
  insertThreadListShelfSpacer,
  ThreadListShelfSpacer,
  useThreadListShelfAnchor,
  type ThreadListShelfSpacerItem,
} from "../threads/thread-list-shelf-anchor";
import { useThreadListScrollAnchor } from "../threads/thread-list-scroll-anchor";
import { useThreadListShelfPreferences } from "../threads/use-thread-list-shelf-preferences";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";
import {
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
  findHomeProjectScope,
  type HomeProjectScope,
  type HomeProjectSortOrder,
  sortHomeProjectScopes,
} from "./homeThreadList";
import { createSwipeRowActivation } from "./swipe-row-activation";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "./thread-swipe-actions";
import { FabTopContext, useFabScroll } from "./FabScrollContext";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import { settleLaunchSplashHomeRows, useLaunchSplashHold } from "./home-launch-splash";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { ThreadListFilters } from "./ThreadListFilters";
import { deriveHomeEmptyState } from "./home-empty-state";
import type { OpenThread } from "./HostPressurePill";
import { ThreadUndoNotice } from "./ThreadUndoNotice";
import {
  useThreadListSelection,
  type BulkThreadListHandlers,
} from "../threads/ThreadListSelectionBar";

interface HomeScreenProps {
  /** Whether this list is the one on screen; see `useHomeRouteVisible`. */
  readonly visible: boolean;
  readonly attentionOnly: boolean;
  readonly onAttentionOnlyChange: (value: boolean) => void;
  readonly onAttentionCountChange?: (count: number) => void;
  readonly selection: ThreadSelectionState;
  readonly onSelectionChange: (
    next: ThreadSelectionState | ((current: ThreadSelectionState) => ThreadSelectionState),
  ) => void;
  readonly onHasSelectableThreadsChange?: (hasSelectableThreads: boolean) => void;
  readonly bulkActions: BulkThreadListHandlers;
  readonly onOpenThread: OpenThread;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** Of `projects`, for the selected environment and grouping. */
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly catalogState: WorkspaceState;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
  readonly searchActive?: boolean;
  readonly searchQuery: string;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly projectSortOrder: HomeProjectSortOrder;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly onAddConnection: () => void;
  readonly onOpenSettings: () => void;
  readonly onStartNewTask: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (
    thread: EnvironmentThreadShell,
    snoozedUntil: string,
  ) => Promise<boolean>;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSetThreadAutoSettle: (
    thread: EnvironmentThreadShell,
    enabled: boolean,
  ) => Promise<boolean>;
  readonly onMoveThread: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => Promise<boolean>;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onNewThreadInGroup: (group: ThreadGroup, projectRef: ScopedProjectRef) => void;
}

const ESTIMATED_THREAD_LIST_ROW_HEIGHT = 72;

type HomeChildRowListItem = {
  readonly type: "list-child-row";
  readonly key: string;
  readonly childRow: ThreadListChildRowItem;
};

type HomeChildSearchListItem = {
  readonly type: "list-child-search";
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly parentContext: SearchResultParentContext;
  readonly searchMatch: EnvironmentThreadSearchMatch | undefined;
};

type HomeListItem =
  | ThreadListRowItem
  | ThreadListShelfSpacerItem
  | HomeChildRowListItem
  | HomeChildSearchListItem;

interface ParentRowChildInfo {
  readonly section: ThreadListSection;
  readonly parentMeta: ParentChildRowMeta;
}

function hideSubagentsInRowLayout(layout: SidebarRowLayout): SidebarRowLayout {
  if (layout.hidden.some((token) => token.id === "subagents")) return layout;
  const moved: SidebarRowToken[] = [];
  const strip = (line: ReadonlyArray<SidebarRowToken>) =>
    line.filter((token) => {
      if (token.id === "subagents") {
        moved.push(token);
        return false;
      }
      return true;
    });
  const top = strip(layout.top);
  const middle = strip(layout.middle);
  const bottom = strip(layout.bottom);
  if (moved.length === 0) return layout;
  return {
    top,
    middle,
    bottom,
    hidden: [...layout.hidden, ...moved],
    keepLines: layout.keepLines,
  };
}

function childRowItemsAreEqual(
  previous: ThreadListChildRowItem,
  item: ThreadListChildRowItem,
): boolean {
  if (
    previous.kind !== item.kind ||
    previous.key !== item.key ||
    previous.parentKey !== item.parentKey ||
    previous.isLastInParent !== item.isLastInParent
  ) {
    return false;
  }
  if (previous.kind === "child-thread" && item.kind === "child-thread") {
    return (
      previous.highlight === item.highlight &&
      previous.entry.thread === item.entry.thread &&
      previous.entry.kind === item.entry.kind &&
      previous.entry.status === item.entry.status &&
      previous.entry.needsAttention === item.entry.needsAttention &&
      previous.entry.isActive === item.entry.isActive &&
      previous.entry.activityTimestampMs === item.entry.activityTimestampMs
    );
  }
  if (previous.kind === "child-overflow-toggle" && item.kind === "child-overflow-toggle") {
    return previous.hiddenCount === item.hiddenCount && previous.expanded === item.expanded;
  }
  if (previous.kind === "child-completed-toggle" && item.kind === "child-completed-toggle") {
    return previous.completedCount === item.completedCount && previous.expanded === item.expanded;
  }
  return false;
}

function HomeChildSearchRow(props: {
  readonly item: HomeChildSearchListItem;
  readonly pane: "screen" | "sidebar";
  readonly primarySelected: boolean;
  readonly secondarySelected: boolean;
  readonly searchQuery: string;
  readonly onPress: (item: HomeChildSearchListItem) => void;
}) {
  const gt = useGT();
  const { item, primarySelected, secondarySelected, onPress } = props;
  const { thread, parentContext, searchMatch } = item;
  const sidebarPane = props.pane === "sidebar";
  const isSideChat = parentContext.kind === "side-chat";
  const kindLabel = isSideChat ? gt`Side chat` : gt`Subagent`;
  const parentTitle = parentContext.parentTitle.trim();
  const hintLabel = parentTitle ? `${kindLabel} · ${parentTitle}` : kindLabel;
  const title = thread.title.trim() || kindLabel;
  const activityTimestamp = resolveThreadActivityTimestamp(thread) ?? thread.createdAt;
  const foregroundClassName = sidebarPane ? "text-drawer-foreground" : "text-foreground";
  const tertiaryForegroundClassName = sidebarPane
    ? "text-drawer-foreground-muted"
    : "text-foreground-tertiary";
  const tertiaryIconTintClassName = sidebarPane
    ? "accent-drawer-foreground-muted"
    : "accent-foreground-tertiary";
  const backgroundClassName = primarySelected
    ? "bg-thread-selected"
    : sidebarPane
      ? "bg-drawer"
      : "bg-screen";

  const content = (
    <View className="gap-1">
      <View className="flex-row items-center gap-2">
        <Text
          numberOfLines={1}
          className={cn(
            "min-w-0 flex-1 text-base font-t3-medium",
            primarySelected ? selectedThreadRowColors.foregroundClassName : foregroundClassName,
          )}
        >
          {title}
        </Text>
        <Text
          numberOfLines={1}
          className={cn(
            "shrink-0 text-xs tabular-nums",
            primarySelected
              ? selectedThreadRowColors.mutedForegroundClassName
              : tertiaryForegroundClassName,
          )}
        >
          <RelativeTime timestamp={activityTimestamp} />
        </Text>
      </View>
      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name={isSideChat ? "bubble.left.and.bubble.right" : "robot"}
          size={11}
          tintColorClassName={
            primarySelected
              ? selectedThreadRowColors.mutedIconTintClassName
              : tertiaryIconTintClassName
          }
          type="monochrome"
        />
        <Text
          numberOfLines={1}
          className={cn(
            "min-w-0 flex-1 text-xs",
            primarySelected
              ? selectedThreadRowColors.mutedForegroundClassName
              : tertiaryForegroundClassName,
          )}
        >
          {hintLabel}
        </Text>
      </View>
      {searchMatch ? (
        <ThreadSearchMatchExcerpt
          sidebar={sidebarPane}
          match={searchMatch}
          query={props.searchQuery}
          selected={primarySelected}
        />
      ) : null}
    </View>
  );

  return (
    <View style={sidebarPane ? THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE : undefined}>
      <RowPressable
        accessibilityLabel={`${kindLabel}, ${title}, ${parentTitle}`}
        accessibilityRole="button"
        accessibilityState={{ selected: primarySelected || secondarySelected }}
        className={backgroundClassName}
        interactionClassName={sidebarPane ? "bg-thread-hover" : "bg-row-hover"}
        interactionOpacity={primarySelected ? 0 : 1}
        onPress={() => onPress(item)}
        style={sidebarPane ? THREAD_LIST_SIDEBAR_ROW_STYLE : undefined}
      >
        {sidebarPane ? (
          content
        ) : (
          <View>
            <View className={THREAD_LIST_ROW_CONTENT_CLASS_NAME}>{content}</View>
            {THREAD_LIST_ROW_DIVIDERS ? <View className="ml-5 h-px bg-border-subtle" /> : null}
          </View>
        )}
      </RowPressable>
    </View>
  );
}
// Rows away from the viewport skip their swipe actions (see
// swipe-row-activation), so render further ahead: a fast fling then reaches
// rows that are already built instead of rows still being rebuilt.
const THREAD_LIST_DRAW_DISTANCE = 1_000;
// At launch the rows ahead would hold back the first frame, and then the first touches: they come
// after it, about six at a time.
const LAUNCH_DRAW_DISTANCE_STEP = 250;
const LAUNCH_DRAW_DISTANCE_STEP_MS = 100;

function useLaunchDrawDistance(): number {
  const [distance, setDistance] = useState(() =>
    launchIsSettled() ? THREAD_LIST_DRAW_DISTANCE : 0,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- grows the list's buffer on a timer once the native splash, outside React, is gone
  useEffect(() => {
    if (distance >= THREAD_LIST_DRAW_DISTANCE) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    void whenLaunchSettled().then(() => {
      if (!active) return;
      timer = setTimeout(
        () => setDistance(distance + LAUNCH_DRAW_DISTANCE_STEP),
        distance === 0 ? 0 : LAUNCH_DRAW_DISTANCE_STEP_MS,
      );
    });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [distance]);
  return distance;
}

interface ListScrollTarget {
  readonly index: number;
  readonly viewOffset: number;
}

const ANDROID_LIST_TOP_SPACER_HEIGHT = 16;

/** The row at the top of the list and how far it sits from the viewport's top edge. */
function createListScrollAnchor() {
  let anchor: { readonly key: string; readonly viewOffset: number } | null = null;
  return {
    record: (state: LegendListState | undefined) => {
      const row = state?.data[state.start] as { readonly key: string } | undefined;
      if (!state || !row) return;
      // Row positions exclude the list header (the spacer below); the scroll offset includes it.
      const top = state.positionAtIndex(state.start) + ANDROID_LIST_TOP_SPACER_HEIGHT;
      anchor = { key: row.key, viewOffset: top - state.scroll };
    },
    resolve: (rows: ReadonlyArray<{ readonly key: string }>): ListScrollTarget | undefined => {
      if (!anchor) return undefined;
      const key = anchor.key;
      const index = rows.findIndex((row) => row.key === key);
      return index < 0 ? undefined : { index, viewOffset: anchor.viewOffset };
    },
  };
}

function HomeTopContentSpacer() {
  return <View style={{ height: ANDROID_LIST_TOP_SPACER_HEIGHT }} />;
}

function HomeScrollView(props: ComponentProps<typeof ScrollView>) {
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  if (Platform.OS !== "ios") return <ScrollView {...props} />;

  // Register the scroll view explicitly; layout and header siblings hide it from UIKit.
  return (
    <ScrollViewMarker style={{ flex: 1 }}>
      <ScrollView
        {...props}
        // UIKit's scroll-edge material needs the scroll view's own surface color.
        className={cn(props.className, sidebarSurface ? "bg-drawer" : "bg-screen")}
      />
    </ScrollViewMarker>
  );
}

function renderHomeScrollView(props: ScrollViewProps) {
  // The list passes its content and ref in these props; keep the marker inside the real ScrollView.
  return <HomeScrollView {...props} />;
}

export function HomeScreen(props: HomeScreenProps) {
  const gt = useGT();
  const rowLayout = useThreadRowLayout();
  const threadSwipes = useThreadSwipes();
  const m = useMessages();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const workspace = useWorkspaceTabControls();
  const threadsTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const [initialScrollOffset] = useState(() => workspace?.getScrollOffset("threads") ?? 0);
  const [scrollAnchor] = useState(createListScrollAnchor);
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  const contentBackground = sidebarSurface ? "bg-drawer" : "bg-screen";
  const containerClassName = cn(
    "flex-1",
    Platform.OS === "android" ? "bg-header" : contentBackground,
  );
  const columnMetrics = useNativeColumnLayoutMetrics();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const activeNewTask = useActiveNewTask();
  const { fileInspector } = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  const allThreadShells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const delegatedUnderParent = useDelegatedUnderParent();
  const inspectorThreadKey = useNavigationState(selectInspectorThreadKeyFromNavigationState);
  const routeOpenThreadKey = activeNewTask ? null : (primaryColumn?.selectedThreadKey ?? null);
  const sidebarRowThreadKey = useSidebarRowThreadKey(routeOpenThreadKey);
  const childThreads = useMobileSidebarChildThreads({
    threads: allThreadShells,
    delegatedUnderParent,
    openThreadKey: sidebarRowThreadKey,
    inspectorThreadKey: activeNewTask ? null : inspectorThreadKey,
  });
  const selectedThreadKey = childThreads.highlightState.primaryHighlightKey;
  const listedSelectedThreadKey =
    childThreads.highlightState.forceExpandParentKey ?? selectedThreadKey;
  const rowLayoutWithoutSubagents = useMemo(() => hideSubagentsInRowLayout(rowLayout), [rowLayout]);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const fullSwipeWidth = primaryColumn && columnMetrics ? columnMetrics.width - 20 : undefined;
  const queuedThreadKeys = useQueuedThreadKeys();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const homeScrollGesture = useNativeGesture();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const emptyTopInset = useWorkspaceListEmptyTopInset();
  const fabTop = use(FabTopContext);
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const screenMetrics = useNativeLayoutMetrics();
  const contentSideInsets = usesNativeWorkspaceColumns
    ? (columnMetrics ?? screenMetrics)?.safeArea
    : undefined;
  // Wide Android lists need reading-width gutters to clear edges and camera cutouts.
  const { width: windowWidth } = useWindowDimensions();
  const androidListGutter =
    Platform.OS === "android"
      ? deriveCenteredContentHorizontalPadding({
          viewportWidth: windowWidth,
          maxContentWidth: ANDROID_READING_MAX_WIDTH,
          minimumPadding: 0,
        })
      : 0;
  const iosBottomClearance = Math.max(
    columnMetrics?.safeArea.bottom ?? insets.bottom,
    24,
    workspace?.bottomClearance ?? 0,
  );
  const searchEnvironmentIds =
    props.selectedEnvironmentId === null
      ? props.environments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId)
      : props.environments.some(
            (environment) =>
              environment.environmentId === props.selectedEnvironmentId &&
              environment.connectionState === "connected",
          )
        ? [props.selectedEnvironmentId]
        : [];
  const handleSwipeableWillOpen = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current !== methods) {
      openSwipeableRef.current?.close();
      openSwipeableRef.current = methods;
    }
  };

  const handleSwipeableClose = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current === methods) {
      openSwipeableRef.current = null;
    }
  };

  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const openThreadPullRequests = useOpenThreadPullRequests();
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    openSwipeableRef.current?.close();
    openThreadPullRequests(thread, pr);
  };
  const onFabScroll = useFabScroll();
  const listRef = useRef<LegendListRef>(null);
  const drawDistance = useLaunchDrawDistance();
  const searchMode = threadsTab?.searchMode;
  const restoredOffset = threadsTab?.scrollOffset;
  useSearchScrollRestoration(searchMode, () => {
    if (restoredOffset === undefined) return;
    void listRef.current?.scrollToOffset({
      offset: restoredOffset - contentTopInset,
      animated: false,
    });
  });
  const swipeRowActivation = createSwipeRowActivation();
  const activateVisibleRows = (rows: ReadonlyArray<HomeListItem>) => {
    const state = listRef.current?.getState();
    if (state === undefined || !(state.end >= 0)) return;
    swipeRowActivation.activate(
      rows.slice(Math.max(0, state.start - 2), state.end + 3).map((row) => row.key),
    );
  };
  // Status-bar, accessibility and programmatic scrolls bypass the gate; activate visible rows after settling.
  const activationTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the row activation timer on unmount
  useEffect(() => () => clearTimeout(activationTimerRef.current), []);
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onFabScroll?.(event);
    // A shrinking result list clamps the offset; keep the pre-search position for the list's remount.
    if (!hasSearchQuery && !props.attentionOnly) {
      workspace?.recordScrollOffset(
        "threads",
        Math.max(0, event.nativeEvent.contentOffset.y + contentTopInset),
      );
      if (Platform.OS === "android") scrollAnchor.record(listRef.current?.getState());
    }
    clearTimeout(activationTimerRef.current);
    activationTimerRef.current = setTimeout(
      () => activateVisibleRows(listRef.current?.getState().data ?? []),
      200,
    );
  };
  const trackListTouches = (event: GestureResponderEvent, started: boolean) => {
    const { changedTouches, touches } = event.nativeEvent;
    swipeRowActivation.trackTouches(
      started ? changedTouches.map((touch) => String(touch.identifier)) : [],
      touches.map((touch) => String(touch.identifier)),
    );
  };
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: handleListScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });

  const { projects, projectScopes } = props;
  const projectIconFallbacksByKey = useMemo(
    () => homeProjectIconFallbacksByKey(projectScopes),
    [projectScopes],
  );
  const projectByKey = useMemo(
    () =>
      new Map(
        projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project]),
      ),
    [projects],
  );

  const projectScopeKey = props.selectedProjectKey;
  // An archived project's filter reads as all projects, matching the filter menu.
  const scopedProjectGroup = findHomeProjectScope(
    pickableProjectGroups(projectScopes),
    projectScopeKey,
  );
  const projectDisplayNameByKey = useMemo(
    () => homeProjectDisplayNamesByKey(projects, projectScopes),
    [projects, projectScopes],
  );
  const environmentLabelsById = useSavedEnvironmentLabels();
  const {
    search: threadSearch,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    environmentLabelById: searchEnvironmentLabelById,
  } = useThreadListSearchMatches({
    threads: props.threads,
    projects: props.projects,
    projectDisplayNameByKey,
    environmentLabelsById,
    environmentIds: searchEnvironmentIds,
    projectRefs: scopedProjectGroup?.projectRefs ?? null,
    selectionKey: `${props.selectedEnvironmentId ?? "all"}:${props.selectedProjectKey ?? "all"}`,
    selectedEnvironmentId: props.selectedEnvironmentId,
    query: props.searchQuery,
    selectedThreadKey: listedSelectedThreadKey,
  });
  const handleSettleThread = props.onSettleThread;
  const handleSnoozeThread = props.onSnoozeThread;
  const handleUnsnoozeThread = props.onUnsnoozeThread;
  const handlePinThread = props.onPinThread;
  const handleMoveThread = props.onMoveThread;
  const handleUnpinThread = props.onUnpinThread;
  const handleSetThreadAutoSettle = props.onSetThreadAutoSettle;
  const handleRegenerateThreadTitle = props.onRegenerateThreadTitle;
  const handleRenameThread = props.onRenameThread;
  const handleDeleteThread = props.onDeleteThread;
  const handleUnsettleThread = props.onUnsettleThread;
  const [noticeClearance, setNoticeClearance] = useState(0);
  const [settledVisibleCount, setSettledVisibleCount] = useState(THREAD_LIST_SETTLED_INITIAL_COUNT);
  const settledResetKey = `${props.selectedEnvironmentId ?? "all"}:${projectScopeKey ?? "all"}:${props.searchQuery.trim()}:${props.attentionOnly ? "1" : "0"}`;
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  if (lastSettledResetKey !== settledResetKey) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_SETTLED_INITIAL_COUNT);
  }
  const showMoreSettled = () =>
    setSettledVisibleCount((count) => count + THREAD_LIST_SETTLED_PAGE_COUNT);
  const {
    loaded: shelfPreferencesLoaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    sectionsSidebarEnabled,
    sidebarSectionOrder,
    isDefaultSectionOrder,
    collapsedProjectFolderKeys,
    collapsedSectionKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
    toggleSection,
    reorderSections,
    resetSectionOrder,
  } = useThreadListShelfPreferences();
  const [projectsVisibleLimit, setProjectsVisibleLimit] = useState<number | undefined>(undefined);
  if (collapsedSectionKeys.has("projects") && projectsVisibleLimit !== undefined) {
    setProjectsVisibleLimit(undefined);
  }
  const [recentVisibleLimit, setRecentVisibleLimit] = useState<number | undefined>(undefined);
  if (collapsedSectionKeys.has("recent") && recentVisibleLimit !== undefined) {
    setRecentVisibleLimit(undefined);
  }
  const [readListedThreadGroups] = useState(createListedThreadGroupsCache);
  const listedThreadGroups = readListedThreadGroups(props.threads);
  const {
    projectFolders,
    scopeByKey: folderScopeByKey,
    setFolderVisibleLimit: setProjectFolderVisibleLimit,
    resolveNewThreadProject,
  } = useThreadListProjectFolders({
    enabled: boringSidebarEnabled,
    excludeScratch: sectionsSidebarEnabled,
    projectScopes,
    threads: props.threads,
    filterScope: scopedProjectGroup,
    collapsedKeys: collapsedProjectFolderKeys,
    selectedThreadKey: listedSelectedThreadKey,
  });
  const scratchProjectKeys = useMemo(
    () =>
      new Set(
        props.projects
          .filter((project) => project.isScratch)
          .map((project) => scopedProjectKey(project.environmentId, project.id)),
      ),
    [props.projects],
  );
  const showEmptyRecent =
    sectionsSidebarEnabled &&
    props.projects.length > 0 &&
    (scopedProjectGroup === null || scopedProjectGroup.representative.isScratch === true);
  const sectionsConfig = useMemo((): ThreadListSectionsConfig | null => {
    if (!sectionsSidebarEnabled) return null;
    return {
      order: sidebarSectionOrder,
      scratchProjectKeys,
      showEmptyRecent,
      collapsedSections: collapsedSectionKeys,
      projectsVisibleLimit,
      recentVisibleLimit,
    };
  }, [
    sectionsSidebarEnabled,
    sidebarSectionOrder,
    scratchProjectKeys,
    showEmptyRecent,
    collapsedSectionKeys,
    projectsVisibleLimit,
    recentVisibleLimit,
  ]);
  const now = useThreadListNow(props.threads);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    titleRegenerationEnvironmentIds,
  } = listEnvironments;
  const snoozePresetsByEnvironmentId = useAtomValue(threadListSnoozePresetsAtom);
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const [readGroupDestinations] = useState(createThreadGroupDestinationsCache);
  const groupDestinationsOf = readGroupDestinations({
    threads: props.threads,
    projectLabel: (projectRef) => {
      const key = scopedProjectKey(projectRef.environmentId, projectRef.projectId);
      const project = projectByKey.get(key);
      return project &&
        project.archivedAt == null &&
        props.environments.some(
          (environment) =>
            environment.environmentId === projectRef.environmentId &&
            environment.connectionState === "connected",
        ) &&
        rowPermissionsByEnvironmentId.get(projectRef.environmentId)?.canGroupThreads === true
        ? (projectDisplayNameByKey.get(key) ?? project.title)
        : null;
    },
    environmentLabel: (environmentId) => environmentLabelsById.get(environmentId) ?? null,
  });
  const { minute: snoozePresetMinute, presetsByEnvironment: resolvedSnoozePresets } =
    useThreadListSnoozePresets(snoozePresetsByEnvironmentId, now);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const pendingOrder = usePendingThreadOrder();
  const {
    layout: threadListLayout,
    items: threadListItems,
    contentOnlyThreadKeys,
    olderSettledShelf,
    olderSettledFailed,
  } = useThreadList({
    threads: props.threads,
    pendingTasks: props.pendingTasks,
    environmentId: props.selectedEnvironmentId,
    projectRefs: scopedProjectGroup === null ? null : scopedProjectGroup.projectRefs,
    attentionOnly: props.attentionOnly,
    searchQuery: props.searchQuery,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    ...(searchEnvironmentLabelById === undefined
      ? {}
      : { environmentLabelById: searchEnvironmentLabelById }),
    settlementEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    queuedThreadKeys,
    settledLimit: settledVisibleCount,
    now,
    pendingOrder,
    shelfPreferencesLoaded,
    workingShelfEnabled,
    workingShelfExpanded,
    projectFolders,
    sections: sectionsConfig,
    snoozedShelfExpanded,
    settledShelfExpanded,
    selectedThreadKey: listedSelectedThreadKey,
    toggledGroupKeys,
  });
  // Called as `props.onSelectThread(...)`, the compiler would cache this handler on the whole
  // props object, which is new on every render of Home's parent.
  const { onSelectThread, onNewThreadInProject } = props;
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const selectThread = (thread: EnvironmentThreadShell) => {
    const key = threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id });
    const messageId = contentOnlyThreadKeys.has(key)
      ? threadSearchMatchByKey.get(key)?.messageId
      : undefined;
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    onSelectThread(thread);
  };
  const openChildThread = (
    thread: EnvironmentThreadShell,
    parentKey: string | null,
    messageId?: MessageId,
  ) => {
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    const presentation = resolveMobileSideThreadPresentation({
      inspectorAvailable: fileInspector.supported,
    });
    if (presentation === "inspector") {
      const resolvedParentKey =
        parentKey ??
        childThreads.childToParentKey.get(scopedThreadKey(thread.environmentId, thread.id)) ??
        null;
      const parentRef = resolvedParentKey === null ? null : parseScopedThreadKey(resolvedParentKey);
      if (parentRef !== null) {
        selectDetail({
          name: "Thread",
          params: {
            environmentId: String(parentRef.environmentId),
            threadId: String(parentRef.threadId),
            inspector: {
              type: "thread",
              environmentId: String(thread.environmentId),
              threadId: String(thread.id),
            },
          },
        });
        return;
      }
    }
    onSelectThread(thread);
  };
  const handlePressChildRow = (entry: SidebarChildThreadEntry) => {
    openSwipeableRef.current?.close();
    openChildThread(entry.thread, entry.parentKey);
  };
  const handleOpenChildFullScreen = (entry: SidebarChildThreadEntry) => {
    openSwipeableRef.current?.close();
    onSelectThread(entry.thread);
  };
  const handleStopChildThread = (entry: SidebarChildThreadEntry) => {
    openSwipeableRef.current?.close();
    const label = entry.thread.title.trim() || gt`Subagent`;
    Dialog.confirm({
      title: gt`Stop agent?`,
      message: gt`Stop ${{ label }}?`,
      confirmText: gt({ context: "verb, confirm button" })`Stop`,
      destructive: true,
      onConfirm: () => {
        void interruptTurn({
          environmentId: entry.thread.environmentId,
          input: { threadId: entry.thread.id },
        }).then((result) => {
          if (result._tag === "Failure") {
            Dialog.alert(gt`Could not stop agent`);
          }
        });
      },
    });
  };
  const handleToggleChildRow = (
    item: Extract<
      ThreadListChildRowItem,
      { readonly kind: "child-overflow-toggle" | "child-completed-toggle" }
    >,
  ) => {
    openSwipeableRef.current?.close();
    if (item.kind === "child-overflow-toggle") {
      childThreads.toggleOverflow(item.parentKey);
    } else {
      childThreads.toggleCompleted(item.parentKey);
    }
  };
  const handlePressChildSearchRow = (item: HomeChildSearchListItem) => {
    openSwipeableRef.current?.close();
    openChildThread(item.thread, item.parentContext.parentKey, item.searchMatch?.messageId);
  };
  const childSearchItems = useMemo<ReadonlyArray<HomeChildSearchListItem>>(() => {
    if (!hasSearchQuery || props.attentionOnly) return [];
    const foldedQuery = foldSearchQuery(props.searchQuery);
    if (foldedQuery.length === 0) return [];
    const allThreadsByKey = new Map<string, EnvironmentThreadShell>();
    for (const thread of allThreadShells) {
      allThreadsByKey.set(scopedThreadKey(thread.environmentId, thread.id), thread);
    }
    const listedKeys = new Set<string>();
    for (const item of threadListItems) {
      if (item.type === "list-thread") {
        listedKeys.add(scopedThreadKey(item.item.thread.environmentId, item.item.thread.id));
      }
    }
    const scopedProjectKeys =
      scopedProjectGroup === null
        ? null
        : new Set(
            scopedProjectGroup.projectRefs.map((ref) =>
              scopedProjectKey(ref.environmentId, ref.projectId),
            ),
          );
    const serverMatchByKey = new Map<string, EnvironmentThreadSearchMatch>();
    for (const match of threadSearch.matches) {
      serverMatchByKey.set(threadSearchMatchKey(match), match);
    }
    const nowMs = Date.parse(now) || 0;
    const candidates = filterSearchableThreads(allThreadShells, { includeChildThreads: true });
    const matched: Array<{
      readonly item: HomeChildSearchListItem;
      readonly score: number;
      readonly activityMs: number;
    }> = [];
    for (const thread of candidates) {
      if (isListedThreadLineage(thread.lineage)) continue;
      if (
        props.selectedEnvironmentId !== null &&
        thread.environmentId !== props.selectedEnvironmentId
      ) {
        continue;
      }
      if (
        scopedProjectKeys !== null &&
        !scopedProjectKeys.has(scopedProjectKey(thread.environmentId, thread.projectId))
      ) {
        continue;
      }
      const key = scopedThreadKey(thread.environmentId, thread.id);
      if (listedKeys.has(key)) continue;
      const parentContext = resolveSearchResultParentContext(thread, allThreadsByKey);
      if (parentContext === null) continue;
      const subject = threadSearchSubject(
        thread,
        searchProjectTitleByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ??
          null,
        searchEnvironmentLabelById?.get(thread.environmentId) ?? null,
      );
      const titleMatch = scoreThreadSearch(foldedQuery, subject, nowMs, { picks: false });
      const serverMatch = serverMatchByKey.get(
        threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
      );
      if (titleMatch === null && serverMatch === undefined) continue;
      const activityMs =
        toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? thread.createdAt) ?? 0;
      matched.push({
        item: {
          type: "list-child-search",
          key: `child-search:${key}`,
          thread,
          parentContext,
          searchMatch: titleMatch === null ? serverMatch : undefined,
        },
        score: titleMatch?.score ?? 0,
        activityMs,
      });
    }
    matched.sort((left, right) => right.score - left.score || right.activityMs - left.activityMs);
    return matched.map((entry) => entry.item);
  }, [
    allThreadShells,
    hasSearchQuery,
    now,
    props.attentionOnly,
    props.searchQuery,
    props.selectedEnvironmentId,
    scopedProjectGroup,
    searchEnvironmentLabelById,
    searchProjectTitleByKey,
    threadListItems,
    threadSearch.matches,
  ]);
  const { homeBaseListItems, parentRowInfoByKey } = (() => {
    const parentInfoMap = new Map<string, ParentRowChildInfo>();
    if (hasSearchQuery) {
      return {
        homeBaseListItems:
          childSearchItems.length === 0
            ? (threadListItems as ReadonlyArray<Exclude<HomeListItem, ThreadListShelfSpacerItem>>)
            : [...threadListItems, ...childSearchItems],
        parentRowInfoByKey: parentInfoMap,
      };
    }
    const spliced: Array<Exclude<HomeListItem, ThreadListShelfSpacerItem>> = [];
    let inWorkingShelf = false;
    for (const item of threadListItems) {
      if (item.type === "list-working-shelf") {
        inWorkingShelf = true;
      } else if (item.type === "list-snoozed-shelf" || item.type === "list-settled-shelf") {
        inWorkingShelf = false;
      }
      spliced.push(item);
      if (item.type !== "list-thread") continue;
      const parentKey = scopedThreadKey(item.item.thread.environmentId, item.item.thread.id);
      const section: ThreadListSection = item.item.snoozed
        ? "snoozed"
        : item.item.variant === "slim"
          ? "settled"
          : item.item.pinned
            ? "pinned"
            : inWorkingShelf
              ? "working"
              : "active";
      const childRows = childThreads.getParentChildRows(section, parentKey);
      if (childRows === null) continue;
      parentInfoMap.set(parentKey, { section, parentMeta: childRows.parentMeta });
      for (const childRow of childRows.items) {
        spliced.push({
          type: "list-child-row",
          key: childRow.key,
          childRow,
        });
      }
    }
    return {
      homeBaseListItems: spliced,
      parentRowInfoByKey: parentInfoMap,
    };
  })();
  const visibleThreads = threadListItems.flatMap((item) =>
    item.type === "list-thread" ? [item.item.thread] : [],
  );
  const hasVisibleThreads = visibleThreads.length > 0;
  const { onHasSelectableThreadsChange, onAttentionCountChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors filtered visible thread availability up to HomeRouteScreen's Android header filter menu
  useEffect(() => {
    onHasSelectableThreadsChange?.(hasVisibleThreads);
  }, [hasVisibleThreads, onHasSelectableThreadsChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors cross-project attention count up to HomeRouteScreen's header filter menu
  useEffect(() => {
    onAttentionCountChange?.(threadListLayout.attentionCount);
  }, [threadListLayout.attentionCount, onAttentionCountChange]);
  const {
    selectionMode,
    selectedThreadKeys,
    startSelection,
    toggleSelection,
    cancelSelection,
    selectionBar,
  } = useThreadListSelection({
    selection: props.selection,
    onSelectionChange: props.onSelectionChange,
    visibleThreads,
    active: props.visible,
    now,
    listEnvironments,
    rowPermissionsByEnvironmentId,
    resolvedSnoozePresets,
    queuedThreadKeys,
    actions: props.bulkActions,
    onBeforeEnterSelection: () => openSwipeableRef.current?.close(),
  });
  const scrollAnchorItems = useMemo(
    () => insertThreadListShelfSpacer(threadListItems),
    [threadListItems],
  );
  const homeListItems = useMemo(
    () => insertThreadListShelfSpacer(homeBaseListItems),
    [homeBaseListItems],
  );
  const hasAnyThreads =
    props.threads.some((thread) => thread.archivedAt === null) ||
    props.pendingTasks.length > 0 ||
    threadListLayout.settledCount > 0 ||
    (boringSidebarEnabled &&
      (props.projects.some((project) => project.pinnedAt != null && project.archivedAt == null) ||
        scopedProjectGroup !== null ||
        showEmptyRecent ||
        (threadListLayout.projectFolders?.length ?? 0) > 0 ||
        (threadListLayout.sectionBlocks?.length ?? 0) > 0));
  const listPaddingBottom = Math.max(
    noticeClearance,
    Platform.OS === "ios"
      ? iosBottomClearance
      : floatingTabsEnabled && workspace
        ? workspace.bottomClearance
        : Math.max(insets.bottom, 16, (fabTop ?? 0) + 12),
  );
  const listMounted = hasAnyThreads && (Platform.OS !== "android" || homeBaseListItems.length > 0);
  // Android unmounts the list for an empty search. A remount measures rows afresh, so a pixel
  // offset drifts; anchor on the row that was at the top when returning to the unfiltered list.
  const [lastListMounted, setLastListMounted] = useState(listMounted);
  const [remountScrollIndex, setRemountScrollIndex] = useState<ListScrollTarget | undefined>();
  if (lastListMounted !== listMounted) {
    setLastListMounted(listMounted);
    setRemountScrollIndex(
      listMounted && Platform.OS === "android" && !hasSearchQuery && !props.attentionOnly
        ? scrollAnchor.resolve(homeListItems)
        : undefined,
    );
  }
  const shelfAnchor = useThreadListShelfAnchor({
    listRef,
    listMounted,
    estimatedItemSize: ESTIMATED_THREAD_LIST_ROW_HEIGHT,
    nativeTopInset: Platform.OS === "ios" ? contentTopInset : 0,
    paddingBottom: listPaddingBottom,
    hasShelves: homeListItems !== homeBaseListItems,
  });
  const { bindContainer, maintainVisibleContentPosition } = useThreadListScrollAnchor(
    scrollAnchorItems,
    props.visible &&
      !hasSearchQuery &&
      !props.attentionOnly &&
      (searchMode === undefined || searchMode === "resting") &&
      pendingOrder === null &&
      activeNewTask === null &&
      shelfPreferencesLoaded,
    props.selectedEnvironmentId,
    scopedProjectGroup?.key ?? null,
    () => listRef.current?.getState(),
    props.attentionOnly,
  );
  const maintainHomeVisibleContentPosition = {
    data: true as const,
    size: true as const,
    shouldRestorePosition: (
      item: HomeListItem,
      index: number,
      data: ReadonlyArray<HomeListItem>,
    ): boolean => {
      if (
        data !== homeListItems ||
        item.type === "list-shelf-spacer" ||
        item.type === "list-child-row" ||
        item.type === "list-child-search"
      ) {
        return false;
      }
      return maintainVisibleContentPosition.shouldRestorePosition(item, index, scrollAnchorItems);
    },
  };
  const jumpHintByKey = useThreadJumpShortcuts(
    threadListItems,
    props.visible && tabActive,
    selectThread,
    props.onSelectPendingTask,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the list's visible range after commit to enable swipe gestures on those rows
  useEffect(() => {
    if (swipeEnabled) activateVisibleRows(homeListItems);
  }, [activateVisibleRows, homeListItems, swipeEnabled]);

  const homeItemsAreEqual = (previous: HomeListItem, item: HomeListItem): boolean => {
    if (previous.type === "list-shelf-spacer" && item.type === "list-shelf-spacer") {
      return true;
    }
    if (previous.type === "list-child-row" && item.type === "list-child-row") {
      return childRowItemsAreEqual(previous.childRow, item.childRow);
    }
    if (previous.type === "list-child-search" && item.type === "list-child-search") {
      return (
        previous.key === item.key &&
        previous.thread === item.thread &&
        previous.parentContext.kind === item.parentContext.kind &&
        previous.parentContext.parentKey === item.parentContext.parentKey &&
        previous.parentContext.parentTitle === item.parentContext.parentTitle &&
        previous.searchMatch === item.searchMatch
      );
    }
    if (isThreadListRowItem(previous) && isThreadListRowItem(item)) {
      return threadListRowsAreEqual(previous, item);
    }
    return false;
  };

  const renderItem = ({ item }: { readonly item: HomeListItem }) => {
    // Pending rows place their own hint, below the section divider they may start with.
    const jumpHint = item.type === "list-pending" ? undefined : jumpHintByKey?.get(item.key);
    // Always a fragment, so the hint coming and going never remounts the row under it.
    return (
      <>
        {renderRow(item)}
        {jumpHint ? <ThreadJumpHintBadge label={jumpHint} /> : null}
      </>
    );
  };
  const renderRow = (item: HomeListItem) => {
    if (item.type === "list-shelf-spacer") {
      return <ThreadListShelfSpacer store={shelfAnchor.store} />;
    }
    if (item.type === "list-child-row") {
      const { childRow } = item;
      if (childRow.kind === "child-thread") {
        const childPermissions =
          rowPermissionsByEnvironmentId.get(childRow.entry.thread.environmentId) ??
          DEFAULT_THREAD_ROW_PERMISSIONS;
        return (
          <SidebarChildThreadRow
            item={childRow}
            pane={sidebarSurface ? "sidebar" : "screen"}
            canOperateThread={childPermissions.canOperateThread}
            onPress={handlePressChildRow}
            onOpenFullScreen={fileInspector.supported ? handleOpenChildFullScreen : undefined}
            onRename={(entry) => handleRenameThread(entry.thread)}
            onStop={handleStopChildThread}
            onArchive={(entry) => props.onArchiveThread(entry.thread)}
          />
        );
      }
      return (
        <SidebarChildToggleRow
          item={childRow}
          pane={sidebarSurface ? "sidebar" : "screen"}
          onPress={handleToggleChildRow}
        />
      );
    }
    if (item.type === "list-child-search") {
      const childKey = scopedThreadKey(item.thread.environmentId, item.thread.id);
      return (
        <HomeChildSearchRow
          item={item}
          pane={sidebarSurface ? "sidebar" : "screen"}
          primarySelected={childKey === selectedThreadKey}
          secondarySelected={childKey === childThreads.highlightState.secondaryHighlightKey}
          searchQuery={item.searchMatch ? threadSearch.query : ""}
          onPress={handlePressChildSearchRow}
        />
      );
    }
    if (item.type === "list-pending") {
      const pendingScopeKey = scopedProjectKey(
        item.pendingTask.environmentId,
        item.pendingTask.projectId,
      );
      return (
        <ThreadListPendingRow
          pane={sidebarSurface ? "sidebar" : "screen"}
          pendingTask={item.pendingTask}
          rowLayout={rowLayout}
          selected={
            activeNewTask?.pendingKey === item.pendingTask.key ||
            (item.pendingTask.kind === "pending" &&
              scopedThreadKey(item.pendingTask.environmentId, item.pendingTask.message.threadId) ===
                selectedThreadKey)
          }
          project={projectByKey.get(pendingScopeKey) ?? null}
          projectDisplayName={projectDisplayNameByKey.get(pendingScopeKey) ?? null}
          projectIconFallbacks={projectIconFallbacksByKey.get(pendingScopeKey)}
          environmentLabel={
            environmentLabelsById.size > 1
              ? (environmentLabelsById.get(item.pendingTask.environmentId) ?? null)
              : null
          }
          environmentMachine={machineByEnvironmentId.get(item.pendingTask.environmentId)}
          showPendingDivider={item.showPendingDivider}
          jumpHint={jumpHintByKey?.get(item.key)}
          showTrailingDivider={item.showTrailingDivider}
          onSelectPendingTask={props.onSelectPendingTask}
          onDeletePendingTask={props.onDeletePendingTask}
          fullSwipeWidth={fullSwipeWidth}
          onSwipeableClose={handleSwipeableClose}
          onSwipeableWillOpen={handleSwipeableWillOpen}
          simultaneousSwipeGesture={homeScrollGesture}
          activationKey={item.key}
        />
      );
    }
    if (item.type === "list-group") {
      return (
        <ThreadListGroupHeader
          heading={item.heading}
          sharedWakeLabelText={item.sharedWakeLabelText}
          {...threadGroupHeadingPermissions({
            heading: item.heading,
            canOperate: (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread === true,
            canTriage: (id) => {
              const permissions = rowPermissionsByEnvironmentId.get(id);
              return permissions?.canOperateThread === true || permissions?.triageOnly === true;
            },
            pinningEnvironmentIds,
            settlementEnvironmentIds,
            snoozeEnvironmentIds,
          })}
          snoozePresets={resolvedSnoozePresets.get(item.heading.environmentIds[0]!)}
          snoozePresetSettings={snoozePresetsByEnvironmentId.get(item.heading.environmentIds[0]!)}
          actions={props.bulkActions}
          newThreadDestinations={groupDestinationsOf(item.heading.group.id)}
          onNewThreadInGroup={props.onNewThreadInGroup}
          onToggle={toggleThreadGroup}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-section-header" || item.type === "list-section-more") {
      const recentTargetProject = props.projects.find(
        (project) =>
          project.isScratch === true &&
          project.archivedAt == null &&
          (props.selectedEnvironmentId === null ||
            project.environmentId === props.selectedEnvironmentId) &&
          rowPermissionsByEnvironmentId.get(project.environmentId)?.canOperateThread === true,
      );
      return renderThreadListSectionRow({
        item,
        canResetOrder: !isDefaultSectionOrder,
        recentTargetProject,
        onNewThreadInProject,
        onToggle: toggleSection,
        onMove: (section: SidebarSectionId, direction: "up" | "down") => {
          const visibleIds = (threadListLayout.sectionBlocks ?? []).map((block) => block.section);
          const index = visibleIds.indexOf(section);
          const target = visibleIds[index + (direction === "up" ? -1 : 1)];
          if (target !== undefined) reorderSections(section, target);
        },
        onResetOrder: resetSectionOrder,
        onSetSectionVisibleLimit: (section, nextLimit) => {
          if (section === "projects") setProjectsVisibleLimit(nextLimit ?? undefined);
          else setRecentVisibleLimit(nextLimit ?? undefined);
        },
        pane: sidebarSurface ? "sidebar" : "screen",
      });
    }
    if (item.type === "list-project-folder" || item.type === "list-project-folder-more") {
      return renderThreadListProjectFolderRow({
        item,
        scopeByKey: folderScopeByKey,
        resolveNewThreadProject: (scope) =>
          resolveNewThreadProject(
            scope,
            (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread ?? false,
          ),
        onNewThreadInProject,
        onToggle: toggleProjectFolder,
        onSetVisibleLimit: setProjectFolderVisibleLimit,
        pane: sidebarSurface ? "sidebar" : "screen",
      });
    }
    if (item.type === "list-working-shelf") {
      return (
        <ThreadListWorkingShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleWorkingShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-snoozed-shelf") {
      return (
        <ThreadListSnoozedShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSnoozedShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-settled-shelf") {
      return (
        <ThreadListSettledShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSettledShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    const thread = item.item.thread;
    const threadKey = scopedThreadKey(thread.environmentId, thread.id);
    const searchMatchKey = threadSearchMatchKey({
      environmentId: thread.environmentId,
      threadId: thread.id,
    });
    // Only rows listed for their messages show one and open at it.
    const searchMatch = contentOnlyThreadKeys.has(searchMatchKey)
      ? threadSearchMatchByKey.get(searchMatchKey)
      : undefined;
    const rowPermissions =
      rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
    const parentInfo = hasSearchQuery ? undefined : parentRowInfoByKey.get(threadKey);
    const parentRowSelected = threadKey === selectedThreadKey;
    const parentRowNode = (
      <ThreadListRow
        threadSwipes={threadSwipes}
        rowLayout={
          parentInfo?.parentMeta.hideSubagentsBadge ? rowLayoutWithoutSubagents : rowLayout
        }
        pane={sidebarSurface ? "sidebar" : "screen"}
        selected={parentRowSelected}
        selectionMode={selectionMode}
        multiSelected={selectedThreadKeys.has(threadKey)}
        onStartMultiSelect={props.attentionOnly ? undefined : startSelection}
        onToggleMultiSelect={toggleSelection}
        fullSwipeWidth={fullSwipeWidth}
        onNewThreadOnBranch={props.onNewThreadOnBranch}
        thread={thread}
        attentionReason={item.item.attentionReason}
        variant={item.item.variant}
        outline={item.item.outline}
        groupEnd={item.item.groupEnd}
        groupActive={item.item.groupActive}
        canGroupThreads={rowPermissions.canGroupThreads}
        captainsEnabled={rowPermissions.captainsEnabled}
        threadGroups={listedThreadGroups}
        hasQueuedMessages={item.hasQueuedMessages}
        snoozed={item.item.snoozed}
        pinned={item.item.pinned}
        wokeAt={item.item.wokeAt}
        snoozePresetMinute={snoozePresetMinute}
        resolvedSnoozePresets={resolvedSnoozePresets.get(thread.environmentId)}
        snoozeWakeLabelText={item.snoozeWakeLabelText}
        timeLabel={item.timeLabel}
        showTrailingDivider={item.showTrailingDivider}
        project={projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null}
        projectDisplayName={
          projectDisplayNameByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ??
          null
        }
        projectIconFallbacks={projectIconFallbacksByKey.get(
          scopedProjectKey(thread.environmentId, thread.projectId),
        )}
        providerInstance={resolveProviderInstance(thread)}
        providers={providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={
          environmentLabelsById.size > 1
            ? (environmentLabelsById.get(thread.environmentId) ?? null)
            : null
        }
        environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
        searchMatch={searchMatch}
        // Only rows that show the query get it, so a new one does not render the others.
        searchQuery={searchMatch ? threadSearch.query : ""}
        onSelectThread={selectThread}
        onOpenThreadPullRequests={handleOpenThreadPullRequests}
        onDeleteThread={handleDeleteThread}
        onArchiveThread={props.onArchiveThread}
        onRenameThread={handleRenameThread}
        onRegenerateThreadTitle={handleRegenerateThreadTitle}
        titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
        canOperateThread={rowPermissions.canOperateThread}
        triageOnly={rowPermissions.triageOnly}
        canShareWithGuest={rowPermissions.canShareWithGuest}
        canMoveThreads={rowPermissions.canMoveThreads}
        settlementSupported={snoozePresetsByEnvironmentId.has(thread.environmentId)}
        onSettleThread={handleSettleThread}
        snoozeSupported={snoozePresetsByEnvironmentId.has(thread.environmentId)}
        snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
        pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
        autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
        reorderSupported={item.reorderSupported}
        canMoveUp={item.canMoveUp}
        canMoveDown={item.canMoveDown}
        onSnoozeThread={handleSnoozeThread}
        onUnsnoozeThread={handleUnsnoozeThread}
        onUnsettleThread={handleUnsettleThread}
        onPinThread={handlePinThread}
        onUnpinThread={handleUnpinThread}
        onSetThreadAutoSettle={handleSetThreadAutoSettle}
        onMoveThread={handleMoveThread}
        onSwipeableClose={handleSwipeableClose}
        onSwipeableWillOpen={handleSwipeableWillOpen}
        simultaneousSwipeGesture={homeScrollGesture}
        activationKey={item.key}
      />
    );
    if (!parentInfo?.parentMeta.hasChildren || selectionMode) {
      return parentRowNode;
    }
    return (
      <View className="relative">
        {parentRowNode}
        {parentInfo.parentMeta.isParentCollapsed ? null : (
          <ParentChildBranchStem
            indented={item.item.variant === "folder"}
            selected={parentRowSelected}
            pane={sidebarSurface ? "sidebar" : "screen"}
          />
        )}
        <View
          className={
            item.item.variant === "slim"
              ? "absolute inset-y-0 left-0 z-10 justify-center"
              : "absolute left-0 top-2 z-10"
          }
        >
          <ParentChildCollapseToggle
            collapsed={parentInfo.parentMeta.isParentCollapsed}
            childCount={parentInfo.parentMeta.childCount}
            selected={parentRowSelected}
            pane={sidebarSurface ? "sidebar" : "screen"}
            onPress={() => childThreads.toggleParentCollapsed(parentInfo.section, threadKey)}
          />
        </View>
      </View>
    );
  };
  const keyExtractor = (item: HomeListItem) => item.key;

  // A hidden list gets no layout, so it never reports its rows as laid out.
  const hasRowsToLayOut = props.visible && hasAnyThreads && homeBaseListItems.length > 0;
  // Until the sidebar column measures itself, Home lays out with the screen's insets (the unfolded
  // Duo's bar edge), then jumps. The column reports presented only after that, so check the tab.
  const awaitsColumnInsets =
    sidebarSurface && tabActive && usesNativeWorkspaceColumns && columnMetrics === null;
  useLaunchSplashHold(hasRowsToLayOut || awaitsColumnInsets);
  const selectedEnvironmentLabel =
    props.selectedEnvironmentId === null
      ? null
      : (environmentLabelsById.get(props.selectedEnvironmentId) ?? "this environment");
  const discovering = useAtomValue(
    relayEnvironmentDiscovery.stateValueAtom,
    (state) => !props.catalogState.hasConnections && state.refreshing,
  );
  const emptyState = deriveHomeEmptyState(
    discovering ? { ...props.catalogState, isLoadingConnections: true } : props.catalogState,
    props.projects.length,
    m,
  );
  const bottomNotice = (
    <ThreadUndoNotice
      visible={props.visible}
      onOpenThread={props.onOpenThread}
      onClearanceChange={setNoticeClearance}
      selectionBar={selectionBar}
    />
  );

  const recentSearchesOverlay = (
    <RecentSearchList
      active={Boolean(props.searchActive) && !props.attentionOnly}
      hasQuery={hasSearchQuery}
      onSelect={props.onSearchQueryChange}
      surface={sidebarSurface ? "drawer" : "screen"}
      contentInsetAdjustmentBehavior="never"
      contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
      contentContainerStyle={{
        paddingTop: 8,
        paddingBottom: listPaddingBottom,
        paddingLeft: contentSideInsets?.left ?? 0,
        paddingRight: contentSideInsets?.right ?? 0,
      }}
    />
  );

  const hasDisconnectedEnvironment = props.environments.some(
    (environment) => environment.connectionState !== "connected",
  );
  const attentionCount = threadListLayout.attentionCount;
  const attentionChipStrip = (
    <View
      className="flex-row items-center px-5 pb-2 pt-1"
      style={{
        paddingLeft: 20 + (contentSideInsets?.left ?? 0) + androidListGutter,
        paddingRight: 20 + (contentSideInsets?.right ?? 0) + androidListGutter,
      }}
    >
      <Chip
        label={
          attentionCount > 0 ? m(attentionFilter.badge(attentionCount)) : m(attentionFilter.label)
        }
        accessibilityLabel={`${m(props.attentionOnly ? attentionFilter.clear : attentionFilter.show)}. ${m(attentionFilter.accessibleCount(attentionCount))}`}
        icon="bell.badge"
        trailingIcon={props.attentionOnly ? "xmark" : undefined}
        selected={props.attentionOnly}
        onPress={() => props.onAttentionOnlyChange(!props.attentionOnly)}
      />
    </View>
  );

  if (!hasAnyThreads) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface={sidebarSurface ? "drawer" : "screen"}>
          <View className="flex-1">
            <View
              className={cn(
                "flex-1 items-center justify-center px-8",
                Platform.OS !== "android" && contentBackground,
              )}
              style={{
                paddingBottom:
                  Platform.OS === "ios" ? iosBottomClearance : Math.max(insets.bottom, 24),
                paddingTop: emptyTopInset,
                paddingLeft: 32 + (contentSideInsets?.left ?? 0),
                paddingRight: 32 + (contentSideInsets?.right ?? 0),
              }}
            >
              <View className="w-full max-w-[430px]">
                <EmptyState
                  title={props.attentionOnly ? m(attentionFilter.empty) : emptyState.title}
                  detail={
                    props.attentionOnly
                      ? hasDisconnectedEnvironment
                        ? m(attentionFilter.stale)
                        : emptyState.detail
                      : emptyState.detail
                  }
                  actionLabel={
                    props.attentionOnly
                      ? m(attentionFilter.clear)
                      : emptyState.showsAddEnvironment
                        ? gt`Add environment`
                        : undefined
                  }
                  onAction={
                    props.attentionOnly
                      ? () => props.onAttentionOnlyChange(false)
                      : emptyState.showsAddEnvironment
                        ? props.onAddConnection
                        : undefined
                  }
                  action={
                    Platform.OS === "android" &&
                    emptyState.showsAddEnvironment &&
                    !props.attentionOnly ? (
                      <FloatingActionButton
                        label={gt`Add environment`}
                        icon="plus"
                        variant="extended"
                        tone="primary"
                        onPress={props.onAddConnection}
                      />
                    ) : undefined
                  }
                  variant="plain"
                />
                {emptyState.loading ? (
                  <View className="mt-4 items-center">
                    <AppActivityIndicator colorClassName="accent-icon-muted" />
                  </View>
                ) : null}
              </View>
            </View>
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  const topSpacer = Platform.OS === "ios" ? undefined : <HomeTopContentSpacer />;

  const listHeader = (
    <>
      {topSpacer}
      {Platform.OS === "ios" && workspace ? (
        <ThreadListFilters
          gutter={sidebarSurface ? 8 : 0}
          environments={props.environments}
          projects={pickableProjectGroups(
            sortHomeProjectScopes({
              scopes: projectScopes,
              threads: props.threads,
              pendingTasks: [],
              projectSortOrder: "updated_at",
            }),
          ).map((scope) => ({
            key: scope.key,
            label: scope.title,
            offline: scope.offline,
          }))}
          selectedEnvironmentId={props.selectedEnvironmentId}
          selectedProjectKey={props.selectedProjectKey}
          onEnvironmentChange={props.onEnvironmentChange}
          onProjectChange={props.onProjectChange}
          attentionOnly={props.attentionOnly}
          attentionCount={attentionCount}
          onToggleAttentionOnly={() => props.onAttentionOnlyChange(!props.attentionOnly)}
          selectionActive={selectionMode}
          onToggleSelectionMode={
            !props.attentionOnly && (visibleThreads.length > 0 || selectionMode)
              ? () => (selectionMode ? cancelSelection() : startSelection())
              : undefined
          }
        />
      ) : (
        attentionChipStrip
      )}
    </>
  );

  const listEmpty =
    hasSearchQuery && threadSearch.isPending ? (
      <EmptyState
        title={gt`Searching thread messages…`}
        detail={gt`Looking for "${{ query: props.searchQuery }}" in messages.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery && threadSearch.failed ? (
      <View className="w-full gap-2">
        <EmptyState
          title={gt`Search failed`}
          detail={gt`Couldn't search messages for "${{ query: props.searchQuery }}".`}
          variant={Platform.OS === "android" ? "plain" : undefined}
        />
        <ThreadSearchCoverageNotice
          status={threadSearch.status}
          isPending={threadSearch.isPending}
          query={props.searchQuery}
        />
      </View>
    ) : props.attentionOnly && hasSearchQuery ? (
      <View className="w-full gap-2">
        <EmptyState
          title={m(attentionFilter.noMatch)}
          detail={gt`No threads matching "${{ query: props.searchQuery }}".`}
          actionLabel={m(attentionFilter.clear)}
          onAction={() => props.onAttentionOnlyChange(false)}
          variant={Platform.OS === "android" ? "plain" : undefined}
        />
        <ThreadSearchCoverageNotice
          status={threadSearch.status}
          isPending={threadSearch.isPending}
          query={props.searchQuery}
        />
      </View>
    ) : props.attentionOnly ? (
      <EmptyState
        title={m(attentionFilter.empty)}
        detail={hasDisconnectedEnvironment ? m(attentionFilter.stale) : ""}
        actionLabel={m(attentionFilter.clear)}
        onAction={() => props.onAttentionOnlyChange(false)}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : hasSearchQuery ? (
      <View className="w-full gap-2">
        <EmptyState
          title={gt`No results`}
          detail={gt`No threads matching "${{ query: props.searchQuery }}".`}
          variant={Platform.OS === "android" ? "plain" : undefined}
        />
        <ThreadSearchCoverageNotice
          status={threadSearch.status}
          isPending={threadSearch.isPending}
          query={props.searchQuery}
        />
      </View>
    ) : scopedProjectGroup !== null ? (
      <EmptyState
        title={gt`No threads in ${{ name: scopedProjectGroup.title }}`}
        detail={gt`Choose another project or create a new task.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : selectedEnvironmentLabel ? (
      <EmptyState
        title={gt`No threads in ${{ name: selectedEnvironmentLabel }}`}
        detail={gt`Choose another environment or create a new task.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    ) : (
      <EmptyState
        title={gt`No threads yet`}
        detail={gt`Create a task to start a new coding session.`}
        variant={Platform.OS === "android" ? "plain" : undefined}
      />
    );

  if (Platform.OS === "android" && homeBaseListItems.length === 0) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface="screen">
          <View className="flex-1">
            <HomeTopContentSpacer />
            {attentionChipStrip}
            <View
              className="flex-1 items-center justify-center px-4"
              style={{ paddingBottom: insets.bottom }}
            >
              {listEmpty}
            </View>
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  return (
    <View className={containerClassName}>
      <ScreenContent surface="screen">
        <View
          ref={bindContainer}
          className={cn("flex-1", Platform.OS !== "android" && contentBackground)}
        >
          <SwipeableScrollGateProvider enabled={swipeEnabled} activation={swipeRowActivation}>
            <GestureDetector gesture={homeScrollGesture}>
              <AnimatedLegendList
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                ref={listRef}
                onLayout={shelfAnchor.sync}
                onLoad={() => {
                  settleLaunchSplashHomeRows();
                  shelfAnchor.sync();
                  // After the render that hides the splash, which settling the rows queued. A touch
                  // does not reach a gesture enabled after it began, so this cannot wait for one.
                  queueMicrotask(() => activateVisibleRows(homeListItems));
                }}
                onTouchStart={(event) => {
                  threadSearch.holdOrder?.();
                  trackListTouches(event, true);
                }}
                onTouchEnd={(event) => trackListTouches(event, false)}
                onTouchCancel={(event) => trackListTouches(event, false)}
                renderScrollComponent={Platform.OS === "ios" ? renderHomeScrollView : undefined}
                data={homeListItems}
                renderItem={renderItem}
                keyExtractor={keyExtractor}
                getItemType={(item) =>
                  item.type === "list-thread"
                    ? `list-thread:${item.item.variant}`
                    : item.type === "list-child-row"
                      ? `list-child:${item.childRow.kind}`
                      : item.type
                }
                itemsAreEqual={homeItemsAreEqual}
                estimatedItemSize={ESTIMATED_THREAD_LIST_ROW_HEIGHT}
                drawDistance={drawDistance}
                // The list reads a new distance at the next scroll or data change; do it now.
                dataVersion={drawDistance}
                maintainVisibleContentPosition={maintainHomeVisibleContentPosition}
                recycleItems
                // Rows render again exactly when what they read changes: the compiler keeps
                // renderItem's identity until then.
                extraData={renderItem}
                ListHeaderComponent={listHeader}
                // Lifted above the rows so an iOS filter menu's dismissal morph is not covered.
                ListHeaderComponentStyle={{ zIndex: 1 }}
                ListFooterComponent={
                  hasSearchQuery && homeBaseListItems.length > 0 ? (
                    <ThreadSearchCoverageNotice
                      status={threadSearch.status}
                      isPending={threadSearch.isPending}
                      query={props.searchQuery}
                    />
                  ) : settledShelfExpanded && threadListLayout.hiddenSettledCount > 0 ? (
                    <ThreadListShowMoreRow
                      pane={sidebarSurface ? "sidebar" : "screen"}
                      hiddenCount={threadListLayout.hiddenSettledCount}
                      {...(olderSettledShelf.loading
                        ? { state: "loading" as const }
                        : olderSettledFailed
                          ? { state: "failed" as const }
                          : {})}
                      onPress={() =>
                        showMoreOlderSettled(olderSettledShelf, olderSettledFailed, showMoreSettled)
                      }
                    />
                  ) : null
                }
                // Rows inset their own content, so the card needs the same inset to clear the edges.
                ListEmptyComponent={
                  <View className={sidebarSurface ? "px-3" : "px-5"}>{listEmpty}</View>
                }
                style={{ flex: 1 }}
                automaticallyAdjustsScrollIndicatorInsets={Platform.OS === "ios"}
                contentInsetAdjustmentBehavior="never"
                contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
                initialScrollIndex={remountScrollIndex}
                initialScrollOffset={
                  remountScrollIndex === undefined && initialScrollOffset > 0
                    ? initialScrollOffset - contentTopInset
                    : undefined
                }
                showsVerticalScrollIndicator={false}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                scrollEventThrottle={16}
                contentContainerStyle={{
                  paddingLeft:
                    (contentSideInsets?.left ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingRight:
                    (contentSideInsets?.right ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingBottom: listPaddingBottom,
                }}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
          {recentSearchesOverlay}
        </View>
      </ScreenContent>
      {bottomNotice}
    </View>
  );
}
