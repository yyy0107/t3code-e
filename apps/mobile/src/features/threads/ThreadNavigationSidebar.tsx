import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveMobileSideThreadPresentation } from "@t3tools/client-runtime/side-thread";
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
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { SidebarSectionId } from "@t3tools/contracts/settings";
import { foldSearchQuery, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { useNavigationState } from "@react-navigation/native";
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
import { useGT, useMessages } from "gt-react-native";
import { useActiveNewTask } from "../../state/active-new-task";
import { ThreadUndoNotice } from "../home/ThreadUndoNotice";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  filterSearchableThreads,
  resolveSearchResultParentContext,
  threadSearchMatchKey,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
  type SearchResultParentContext,
} from "@t3tools/client-runtime/state/thread-search";
import {
  exitThreadSelection,
  IDLE_THREAD_SELECTION,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import type { OpenThread } from "../home/HostPressurePill";
import type { LegendListRef } from "@legendapp/list/react-native";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { THREAD_LIST_ROW_LAYOUT } from "./threadListAnimations";
import { useAtomValue } from "@effect/atom-react";
import { use, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { FLOATING_TABS } from "../layout/workspace/floating-workspace-tabs";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { RowPressable } from "../../components/ui/RowPressable";
import { useBarInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useDelegatedUnderParent, useProjects } from "../../state/entities";
import {
  environmentThreadShells,
  searchThreadShellsAtom,
  steadyNavigationThreadShellsAtom,
  threadEnvironment,
  useThreadListOnScreen,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadListShelfPreferences } from "./use-thread-list-shelf-preferences";
import { useThreadListNow } from "./use-thread-list-now";
import { usePendingThreadOrder } from "../../state/thread-order";
import { threadListEnvironmentsAtom, threadListSnoozePresetsAtom } from "../../state/presentation";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import {
  useLaunchingThreads,
  usePendingNewTasks,
  type PendingNewTask,
} from "../../state/use-pending-new-tasks";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { useWorkspaceState } from "../../state/workspace";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import {
  useThreadListProjectFolders,
  useThreadList,
  useThreadListSnoozePresets,
} from "./useThreadList";
import { useSidebarRowThreadKey } from "./useSidebarRowThreadKey";
import {
  ParentChildBranchStem,
  ParentChildCollapseToggle,
  SidebarChildThreadRow,
  SidebarChildToggleRow,
} from "./SidebarChildThreadRow";
import {
  selectedThreadRowColors,
  THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "./thread-list-row-appearance";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import {
  selectInspectorThreadKeyFromNavigationState,
  useMobileSidebarChildThreads,
} from "./useMobileSidebarChildThreads";
import { useWorkspacePaneState } from "../layout/AdaptiveWorkspaceLayout";
import { ThreadJumpHintBadge } from "../keyboard/ThreadJumpHintBadge";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { ThreadSearchCoverageNotice } from "./ThreadSearchCoverageNotice";
import { useThreadListSearchMatches } from "./useThreadListSearchMatches";
import { settleLaunchSplashHomeRows, useLaunchSplashHold } from "../home/home-launch-splash";
import { useHomeListOptions } from "../home/home-list-options";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import {
  buildHomeListFilterMenuItems,
  homeListFilterEnvironments,
} from "../home/home-list-filter-menu";
import {
  buildHomeProjectScopes,
  homeProjectDisplayNamesByKey,
  homeProjectIconFallbacksByKey,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "../home/homeThreadList";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "../home/thread-swipe-actions";
import { usePendingTaskListActions } from "../home/usePendingTaskListActions";
import { useThreadListActions } from "../home/useThreadListActions";
import { useFabScroll } from "../home/FabScrollContext";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { WorkspaceSidebarColumn } from "../layout/workspace/WorkspaceSidebarColumn";
import { useThreadRowLayout, useThreadSwipes } from "./thread-row-layout";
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
} from "./thread-list-items";
import { useThreadRowProviderInstanceResolver } from "./thread-provider-instance";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import { ThreadPrDemandProvider } from "../../state/thread-pr-demand";
import { showMoreOlderSettled } from "../../state/olderSettledShelf";
import { isThreadListRowItem, type ThreadListRowItem } from "./threadList";
import {
  insertThreadListShelfSpacer,
  ThreadListShelfSpacer,
  useThreadListShelfAnchor,
  type ThreadListShelfSpacerItem,
} from "./thread-list-shelf-anchor";
import { useThreadListScrollAnchor } from "./thread-list-scroll-anchor";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { RecentSearchList } from "../home/RecentSearchList";
import { useRememberThreadSearch } from "../home/useThreadSearchHistory";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useThreadListSelection } from "./ThreadListSelectionBar";

type SidebarChildRowListItem = {
  readonly type: "list-child-row";
  readonly key: string;
  readonly childRow: ThreadListChildRowItem;
};

type SidebarChildSearchListItem = {
  readonly type: "list-child-search";
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly parentContext: SearchResultParentContext;
  readonly searchMatch: EnvironmentThreadSearchMatch | undefined;
};

type SidebarListItem =
  | ThreadListRowItem
  | ThreadListShelfSpacerItem
  | SidebarChildRowListItem
  | SidebarChildSearchListItem
  | {
      readonly type: "list-show-more";
      readonly key: string;
      readonly hiddenCount: number;
      readonly state?: "loading" | "failed";
    };

interface SidebarParentRowChildInfo {
  readonly section: ThreadListSection;
  readonly parentMeta: ParentChildRowMeta;
}

function hideSubagentsInSidebarRowLayout(layout: SidebarRowLayout): SidebarRowLayout {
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

function sidebarChildRowsAreEqual(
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

function SidebarChildSearchRow(props: {
  readonly item: SidebarChildSearchListItem;
  readonly primarySelected: boolean;
  readonly secondarySelected: boolean;
  readonly searchQuery: string;
  readonly onPress: (item: SidebarChildSearchListItem) => void;
}) {
  const gt = useGT();
  const { item, primarySelected, secondarySelected, onPress } = props;
  const { thread, parentContext, searchMatch } = item;
  const isSideChat = parentContext.kind === "side-chat";
  const kindLabel = isSideChat ? gt`Side chat` : gt`Subagent`;
  const parentTitle = parentContext.parentTitle.trim();
  const hintLabel = parentTitle ? `${kindLabel} · ${parentTitle}` : kindLabel;
  const title = thread.title.trim() || kindLabel;
  const activityTimestamp = resolveThreadActivityTimestamp(thread) ?? thread.createdAt;
  const backgroundClassName = primarySelected ? "bg-thread-selected" : "bg-drawer";

  return (
    <View style={THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE}>
      <RowPressable
        accessibilityLabel={`${kindLabel}, ${title}, ${parentTitle}`}
        accessibilityRole="button"
        accessibilityState={{ selected: primarySelected || secondarySelected }}
        className={backgroundClassName}
        interactionClassName="bg-thread-hover"
        interactionOpacity={primarySelected ? 0 : 1}
        onPress={() => onPress(item)}
        style={THREAD_LIST_SIDEBAR_ROW_STYLE}
      >
        <View className="gap-1">
          <View className="flex-row items-center gap-2">
            <Text
              numberOfLines={1}
              className={cn(
                "min-w-0 flex-1 text-base font-t3-medium",
                primarySelected
                  ? selectedThreadRowColors.foregroundClassName
                  : "text-drawer-foreground",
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
                  : "text-drawer-foreground-muted",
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
                  : "accent-drawer-foreground-muted"
              }
              type="monochrome"
            />
            <Text
              numberOfLines={1}
              className={cn(
                "min-w-0 flex-1 text-xs",
                primarySelected
                  ? selectedThreadRowColors.mutedForegroundClassName
                  : "text-drawer-foreground-muted",
              )}
            >
              {hintLabel}
            </Text>
          </View>
          {searchMatch ? (
            <ThreadSearchMatchExcerpt
              sidebar
              match={searchMatch}
              query={props.searchQuery}
              selected={primarySelected}
            />
          ) : null}
        </View>
      </RowPressable>
    </View>
  );
}

interface ThreadNavigationSidebarProps {
  readonly width: number;
  readonly visible: boolean;
  readonly selectedThreadKey: string | null;
  readonly onOpenSettings: () => void;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onNewThreadInGroup: (group: ThreadGroup, projectRef: ScopedProjectRef) => void;
  readonly onOpenPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  /** Opens a thread by id, such as one named in a warning whose shell is not loaded. */
  readonly onOpenThread: OpenThread;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly onRequestVisibility: () => void;
  readonly searchQuery: string;
}

export function ThreadNavigationSidebar(props: ThreadNavigationSidebarProps) {
  return (
    <ThreadPrDemandProvider visible={props.visible}>
      <WorkspaceSidebarColumn width={props.width}>
        <ThreadNavigationSidebarPane {...props} />
      </WorkspaceSidebarColumn>
    </ThreadPrDemandProvider>
  );
}

function ThreadNavigationSidebarPane(props: ThreadNavigationSidebarProps) {
  const gt = useGT();
  const rememberSearch = useRememberThreadSearch();
  const [searchActive, setSearchActive] = useState(false);
  const rowLayout = useThreadRowLayout();
  const threadSwipes = useThreadSwipes();
  const messages = useMessages();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const { themeVariables: materialTheme } = useAppearancePreferences();
  const drawerColor = materialTheme["--color-drawer"];

  const insets = useSafeAreaInsets();
  const barInset = useBarInset();
  const { fabSize } = useAndroidControlSizing();
  const workspace = useWorkspaceTabControls();
  const listRef = useRef<LegendListRef>(null);
  const projects = useProjects();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const searching = props.searchQuery.trim().length > 0;
  // The workspace keeps a hidden sidebar mounted. Search results read live rows, so the held
  // list is off screen and catches up meanwhile.
  useThreadListOnScreen(tabActive && props.visible && !searching);
  const threads = useAtomValueWhileVisible(
    searching ? searchThreadShellsAtom : steadyNavigationThreadShellsAtom,
    tabActive,
  );
  const allThreadShells = useAtomValueWhileVisible(
    environmentThreadShells.quietThreadShellsAtom,
    tabActive,
  );
  const delegatedUnderParent = useDelegatedUnderParent();
  const { fileInspector } = useWorkspacePaneState();
  const inspectorThreadKey = useNavigationState(selectInspectorThreadKeyFromNavigationState);
  const sidebarRowThreadKey = useSidebarRowThreadKey(props.selectedThreadKey);
  const childThreads = useMobileSidebarChildThreads({
    threads: allThreadShells,
    delegatedUnderParent,
    openThreadKey: sidebarRowThreadKey,
    inspectorThreadKey,
  });
  const selectedThreadKey = childThreads.highlightState.primaryHighlightKey;
  const listedSelectedThreadKey =
    childThreads.highlightState.forceExpandParentKey ?? selectedThreadKey;
  const rowLayoutWithoutSubagents = useMemo(
    () => hideSubagentsInSidebarRowLayout(rowLayout),
    [rowLayout],
  );
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const environmentLabelsById = useSavedEnvironmentLabels();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const sidebarScrollGesture = useNativeGesture();
  const threadListActions = useThreadListActions();
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    unsettleThread,
    pinThread,
    unpinThread,
    setThreadAutoSettle,
    moveThread,
    renameThread,
    regenerateThreadTitle,
  } = threadListActions;
  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const pendingTasks = usePendingNewTasks();
  const launchingThreads = useLaunchingThreads(threads);
  const activeNewTask = useActiveNewTask();
  const queuedThreadKeys = useQueuedThreadKeys();
  const selectDetail = useSelectWorkspaceDetail();
  const { confirmDeletePendingTask } = usePendingTaskListActions((params) =>
    selectDetail({ name: "Thread", params }),
  );
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const snoozePresetsByEnvironmentId = useAtomValue(threadListSnoozePresetsAtom);
  const environments = homeListFilterEnvironments(
    workspaceEnvironments,
    listEnvironments.machineByEnvironmentId,
  );
  const availableEnvironmentIds = new Set(
    environments.map((environment) => environment.environmentId),
  );
  const { options, setSelectedEnvironmentId, setSelectedProjectKey, setAttentionOnly } =
    useHomeListOptions(availableEnvironmentIds);
  const attentionOnly = options.attentionOnly;
  const searchEnvironmentIds =
    options.selectedEnvironmentId === null
      ? workspaceEnvironments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId)
      : workspaceEnvironments.some(
            (environment) =>
              environment.environmentId === options.selectedEnvironmentId &&
              environment.connectionState === "connected",
          )
        ? [options.selectedEnvironmentId]
        : [];
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: options.selectedEnvironmentId,
          projectGroupingMode: options.projectGroupingMode,
        },
        messages,
      ),
    [projects, options.selectedEnvironmentId, options.projectGroupingMode, messages],
  );
  const projectFilterOptions = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes: projectScopes,
      threads,
      pendingTasks: [],
      projectSortOrder: "updated_at",
    }),
  ).map((scope) => ({
    key: scope.key,
    label: scope.title,
    offline: scope.offline,
  }));
  const projectIconFallbacksByKey = useMemo(
    () => homeProjectIconFallbacksByKey(projectScopes),
    [projectScopes],
  );
  const projectDisplayNameByKey = useMemo(
    () => homeProjectDisplayNamesByKey(projects, projectScopes),
    [projects, projectScopes],
  );
  const selectedProjectScope = resolveHomeProjectFilterScope(projectScopes, projects, options);
  // This map reaches LegendList's extraData, which re-renders every row whenever it changes
  // identity; the hook keeps it stable.
  const {
    search: threadSearch,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    environmentLabelById: searchEnvironmentLabelById,
  } = useThreadListSearchMatches({
    threads,
    projects,
    projectDisplayNameByKey,
    environmentLabelsById,
    environmentIds: searchEnvironmentIds,
    projectRefs: selectedProjectScope?.projectRefs ?? null,
    selectionKey: `${options.selectedEnvironmentId ?? "all"}:${options.selectedProjectKey ?? "all"}`,
    selectedEnvironmentId: options.selectedEnvironmentId,
    query: props.searchQuery,
    selectedThreadKey,
  });
  const selectedProjectKey = selectedProjectScope?.key ?? null;
  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  }, [projects]);

  const [noticeClearance, setNoticeClearance] = useState(0);
  const [settledVisibleCount, setSettledVisibleCount] = useState(THREAD_LIST_SETTLED_INITIAL_COUNT);
  const listActive = tabActive && props.visible;
  const settledResetKey = `${options.selectedEnvironmentId ?? "all"}:${selectedProjectKey ?? "all"}:${props.searchQuery.trim()}:${attentionOnly ? "1" : "0"}`;
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  const resetSelection = lastSettledResetKey !== settledResetKey;
  if (resetSelection) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_SETTLED_INITIAL_COUNT);
  }
  const effectiveSelection =
    (resetSelection || !listActive) && selection.active ? exitThreadSelection() : selection;
  if (effectiveSelection !== selection) {
    setSelection(effectiveSelection);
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
  const listedThreadGroups = readListedThreadGroups(launchingThreads);
  const {
    projectFolders,
    scopeByKey: folderScopeByKey,
    preferredProjectKey: preferredFolderProjectKey,
    setFolderVisibleLimit: setProjectFolderVisibleLimit,
    resolveNewThreadProject,
  } = useThreadListProjectFolders({
    enabled: boringSidebarEnabled,
    excludeScratch: sectionsSidebarEnabled,
    projectScopes,
    threads: launchingThreads,
    filterScope: selectedProjectScope,
    collapsedKeys: collapsedProjectFolderKeys,
    selectedThreadKey,
  });
  const scratchProjectKeys = useMemo(
    () =>
      new Set(
        projects
          .filter((project) => project.isScratch)
          .map((project) => scopedProjectKey(project.environmentId, project.id)),
      ),
    [projects],
  );
  const showEmptyRecent =
    sectionsSidebarEnabled &&
    projects.length > 0 &&
    (selectedProjectScope === null || selectedProjectScope.representative.isScratch === true);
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
  const now = useThreadListNow(threads);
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
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const [readGroupDestinations] = useState(createThreadGroupDestinationsCache);
  const groupDestinationsOf = readGroupDestinations({
    threads: threads,
    projectLabel: (projectRef) => {
      const key = scopedProjectKey(projectRef.environmentId, projectRef.projectId);
      const project = projectByKey.get(key);
      return project &&
        project.archivedAt == null &&
        environments.some(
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
  const {
    locale: snoozeMenuLocale,
    minute: snoozePresetMinute,
    presetsByEnvironment: resolvedSnoozePresets,
  } = useThreadListSnoozePresets(snoozePresetsByEnvironmentId, now);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const pendingOrder = usePendingThreadOrder();
  const {
    layout: threadListLayout,
    items: threadListItems,
    contentOnlyThreadKeys,
    olderSettledShelf,
    olderSettledFailed,
  } = useThreadList({
    threads: launchingThreads,
    pendingTasks,
    environmentId: options.selectedEnvironmentId,
    projectRefs: selectedProjectScope === null ? null : selectedProjectScope.projectRefs,
    attentionOnly,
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
  const childSearchItems = useMemo<ReadonlyArray<SidebarChildSearchListItem>>(() => {
    if (!searching || attentionOnly) return [];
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
      selectedProjectScope === null
        ? null
        : new Set(
            selectedProjectScope.projectRefs.map((ref) =>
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
      readonly item: SidebarChildSearchListItem;
      readonly score: number;
      readonly activityMs: number;
    }> = [];
    for (const thread of candidates) {
      if (isListedThreadLineage(thread.lineage)) continue;
      if (
        options.selectedEnvironmentId !== null &&
        thread.environmentId !== options.selectedEnvironmentId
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
    attentionOnly,
    now,
    options.selectedEnvironmentId,
    props.searchQuery,
    searchEnvironmentLabelById,
    searchProjectTitleByKey,
    searching,
    selectedProjectScope,
    threadListItems,
    threadSearch.matches,
  ]);
  const { splicedThreadItems, parentRowInfoByKey } = (() => {
    const parentInfoMap = new Map<string, SidebarParentRowChildInfo>();
    if (searching) {
      return {
        splicedThreadItems:
          childSearchItems.length === 0
            ? (threadListItems as ReadonlyArray<
                Exclude<SidebarListItem, ThreadListShelfSpacerItem>
              >)
            : [...threadListItems, ...childSearchItems],
        parentRowInfoByKey: parentInfoMap,
      };
    }
    const spliced: Array<Exclude<SidebarListItem, ThreadListShelfSpacerItem>> = [];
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
      splicedThreadItems: spliced,
      parentRowInfoByKey: parentInfoMap,
    };
  })();
  const visibleThreads = threadListItems.flatMap((item) =>
    item.type === "list-thread" ? [item.item.thread] : [],
  );
  const { selectionMode, selectedThreadKeys, startSelection, toggleSelection, selectionBar } =
    useThreadListSelection({
      selection: effectiveSelection,
      onSelectionChange: setSelection,
      visibleThreads,
      active: listActive,
      now,
      listEnvironments,
      rowPermissionsByEnvironmentId,
      resolvedSnoozePresets,
      queuedThreadKeys,
      actions: threadListActions,
      onBeforeEnterSelection: () => openSwipeableRef.current?.close(),
    });
  const baseListItems: readonly Exclude<SidebarListItem, ThreadListShelfSpacerItem>[] =
    settledShelfExpanded && threadListLayout.hiddenSettledCount > 0
      ? [
          ...splicedThreadItems,
          {
            type: "list-show-more",
            key: "list-show-more",
            hiddenCount: threadListLayout.hiddenSettledCount,
            ...(olderSettledShelf.loading
              ? { state: "loading" as const }
              : olderSettledFailed
                ? { state: "failed" as const }
                : {}),
          },
        ]
      : splicedThreadItems;
  const scrollAnchorItems = insertThreadListShelfSpacer(threadListItems);
  const listItems: readonly SidebarListItem[] = insertThreadListShelfSpacer(baseListItems);
  const iosListPaddingBottom = Math.max(noticeClearance, Math.max(insets.bottom, 16) + 16);
  const androidListPaddingBottom = Math.max(
    // The list ends this inset above the bottom the notice measures from.
    noticeClearance - insets.bottom,
    floatingTabsEnabled
      ? (workspace?.bottomClearance ??
          insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + fabSize) - insets.bottom
      : 16,
  );
  const shelfAnchor = useThreadListShelfAnchor({
    listRef,
    listMounted: Platform.OS === "ios" || listItems.length > 0,
    estimatedItemSize: 64,
    nativeTopInset: Platform.OS === "ios" ? barInset : 0,
    paddingBottom: Platform.OS === "ios" ? iosListPaddingBottom : androidListPaddingBottom,
    hasShelves: listItems !== baseListItems,
  });
  const { bindContainer, maintainVisibleContentPosition } = useThreadListScrollAnchor(
    scrollAnchorItems,
    tabActive &&
      props.visible &&
      !searching &&
      !attentionOnly &&
      pendingOrder === null &&
      activeNewTask === null &&
      shelfPreferencesLoaded,
    options.selectedEnvironmentId,
    selectedProjectKey,
    () => listRef.current?.getState(),
    attentionOnly,
  );
  const maintainSidebarVisibleContentPosition = {
    data: true as const,
    size: true as const,
    shouldRestorePosition: (
      item: SidebarListItem,
      index: number,
      data: ReadonlyArray<SidebarListItem>,
    ): boolean => {
      if (
        data !== listItems ||
        item.type === "list-shelf-spacer" ||
        item.type === "list-child-row" ||
        item.type === "list-child-search" ||
        item.type === "list-show-more"
      ) {
        return false;
      }
      return maintainVisibleContentPosition.shouldRestorePosition(item, index, scrollAnchorItems);
    },
  };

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
  // Destructure callback props; capturing all props would invalidate these row-closing handlers on unrelated changes.
  const { onSelectThread, onOpenThreadPullRequests, onNewThreadInProject, searchQuery } = props;
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const handleSelectThread = (thread: EnvironmentThreadShell) => {
    const key = threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id });
    const messageId = contentOnlyThreadKeys.has(key)
      ? threadSearchMatchByKey.get(key)?.messageId
      : undefined;
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    rememberSearch(searchQuery);
    onSelectThread(thread);
    openSwipeableRef.current?.close();
  };
  const openChildThread = (
    thread: EnvironmentThreadShell,
    parentKey: string | null,
    messageId?: MessageId,
  ) => {
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    rememberSearch(searchQuery);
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
  const handlePressChildSearchRow = (item: SidebarChildSearchListItem) => {
    openSwipeableRef.current?.close();
    openChildThread(item.thread, item.parentContext.parentKey, item.searchMatch?.messageId);
  };
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    onOpenThreadPullRequests(thread, pr);
    openSwipeableRef.current?.close();
  };
  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const onFabScroll = useFabScroll();
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: onFabScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });
  const jumpHintByKey = useThreadJumpShortcuts(
    threadListItems,
    listActive,
    handleSelectThread,
    props.onOpenPendingTask,
  );
  // Recycle equality needs project/search data for titles and favicons; keep reorder support on items and the snooze minute in rows to limit updates.
  const listExtraData = {
    jumpHintByKey,
    snoozeMenuLocale,
    activeNewTask,
    selectedThreadKey: selectedThreadKey ?? "",
    selectionMode,
    selectedThreadKeys,
    preferredFolderProjectKey,
    folderScopeByKey,
    projectByKey,
    projectIconFallbacksByKey,
    projectDisplayNameByKey,
    environmentLabelsById,
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    titleRegenerationEnvironmentIds,
    snoozePresetsByEnvironmentId,
    rowPermissionsByEnvironmentId,
    threadSearchMatchByKey,
    rowLayout,
    threadSwipes,
    listedThreadGroups,
  };
  const sidebarItemsAreEqual = (previous: SidebarListItem, item: SidebarListItem): boolean => {
    if (previous.type === "list-shelf-spacer" && item.type === "list-shelf-spacer") {
      return true;
    }
    if (previous.type === "list-child-row" && item.type === "list-child-row") {
      return sidebarChildRowsAreEqual(previous.childRow, item.childRow);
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
    if (previous.type === "list-show-more" && item.type === "list-show-more") {
      return previous.hiddenCount === item.hiddenCount && previous.state === item.state;
    }
    return false;
  };
  const renderListItem = ({ item }: { readonly item: SidebarListItem }) => {
    // Pending rows place their own hint, below the section divider they may start with.
    const jumpHint = item.type === "list-pending" ? undefined : jumpHintByKey?.get(item.key);
    // Always a fragment, so the hint coming and going never remounts the row under it.
    return (
      <>
        {renderListRow(item)}
        {jumpHint ? <ThreadJumpHintBadge label={jumpHint} /> : null}
      </>
    );
  };
  const renderListRow = (item: SidebarListItem) => {
    switch (item.type) {
      case "list-shelf-spacer":
        return <ThreadListShelfSpacer store={shelfAnchor.store} />;
      case "list-child-row": {
        const { childRow } = item;
        if (childRow.kind === "child-thread") {
          const childPermissions =
            rowPermissionsByEnvironmentId.get(childRow.entry.thread.environmentId) ??
            DEFAULT_THREAD_ROW_PERMISSIONS;
          return (
            <SidebarChildThreadRow
              item={childRow}
              pane="sidebar"
              canOperateThread={childPermissions.canOperateThread}
              onPress={handlePressChildRow}
              onOpenFullScreen={fileInspector.supported ? handleOpenChildFullScreen : undefined}
              onRename={(entry) => renameThread(entry.thread)}
              onStop={handleStopChildThread}
              onArchive={(entry) => archiveThread(entry.thread)}
            />
          );
        }
        return (
          <SidebarChildToggleRow item={childRow} pane="sidebar" onPress={handleToggleChildRow} />
        );
      }
      case "list-child-search": {
        const childKey = scopedThreadKey(item.thread.environmentId, item.thread.id);
        return (
          <SidebarChildSearchRow
            item={item}
            primarySelected={!activeNewTask && childKey === selectedThreadKey}
            secondarySelected={
              !activeNewTask && childKey === childThreads.highlightState.secondaryHighlightKey
            }
            searchQuery={item.searchMatch ? threadSearch.query : ""}
            onPress={handlePressChildSearchRow}
          />
        );
      }
      case "list-pending": {
        const pendingScopeKey = scopedProjectKey(
          item.pendingTask.environmentId,
          item.pendingTask.projectId,
        );
        return (
          <ThreadListPendingRow
            pendingTask={item.pendingTask}
            rowLayout={rowLayout}
            selected={
              activeNewTask?.pendingKey === item.pendingTask.key ||
              (item.pendingTask.kind === "pending" &&
                scopedThreadKey(
                  item.pendingTask.environmentId,
                  item.pendingTask.message.threadId,
                ) === selectedThreadKey)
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
            pane="sidebar"
            showPendingDivider={item.showPendingDivider}
            jumpHint={jumpHintByKey?.get(item.key)}
            onSelectPendingTask={props.onOpenPendingTask}
            onDeletePendingTask={confirmDeletePendingTask}
            fullSwipeWidth={props.width - 20}
            onSwipeableClose={handleSwipeableClose}
            onSwipeableWillOpen={handleSwipeableWillOpen}
            simultaneousSwipeGesture={sidebarScrollGesture}
          />
        );
      }
      case "list-thread": {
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
        const scopeKey = scopedProjectKey(thread.environmentId, thread.projectId);
        const rowPermissions =
          rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
        const parentInfo = searching ? undefined : parentRowInfoByKey.get(threadKey);
        const parentRowSelected = !activeNewTask && threadKey === selectedThreadKey;
        const parentRowNode = (
          <ThreadListRow
            threadSwipes={threadSwipes}
            rowLayout={
              parentInfo?.parentMeta.hideSubagentsBadge ? rowLayoutWithoutSubagents : rowLayout
            }
            selectionMode={selectionMode}
            multiSelected={selectedThreadKeys.has(threadKey)}
            onStartMultiSelect={attentionOnly ? undefined : startSelection}
            onToggleMultiSelect={toggleSelection}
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
            project={projectByKey.get(scopeKey) ?? null}
            projectDisplayName={projectDisplayNameByKey.get(scopeKey) ?? null}
            projectIconFallbacks={projectIconFallbacksByKey.get(scopeKey)}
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
            pane="sidebar"
            selected={parentRowSelected}
            fullSwipeWidth={props.width - 20}
            onSelectThread={handleSelectThread}
            onOpenThreadPullRequests={handleOpenThreadPullRequests}
            onDeleteThread={confirmDeleteThread}
            onArchiveThread={archiveThread}
            onRenameThread={renameThread}
            onRegenerateThreadTitle={regenerateThreadTitle}
            titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
            canOperateThread={rowPermissions.canOperateThread}
            triageOnly={rowPermissions.triageOnly}
            canShareWithGuest={rowPermissions.canShareWithGuest}
            canMoveThreads={rowPermissions.canMoveThreads}
            settlementSupported={snoozePresetsByEnvironmentId.has(thread.environmentId)}
            onSettleThread={settleThread}
            snoozeSupported={snoozePresetsByEnvironmentId.has(thread.environmentId)}
            snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
            pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
            autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
            reorderSupported={item.reorderSupported}
            canMoveUp={item.canMoveUp}
            canMoveDown={item.canMoveDown}
            onSnoozeThread={snoozeThread}
            onUnsnoozeThread={unsnoozeThread}
            onUnsettleThread={unsettleThread}
            onPinThread={pinThread}
            onUnpinThread={unpinThread}
            onSetThreadAutoSettle={setThreadAutoSettle}
            onMoveThread={moveThread}
            onSwipeableClose={handleSwipeableClose}
            onSwipeableWillOpen={handleSwipeableWillOpen}
            simultaneousSwipeGesture={sidebarScrollGesture}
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
                pane="sidebar"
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
                pane="sidebar"
                onPress={() => childThreads.toggleParentCollapsed(parentInfo.section, threadKey)}
              />
            </View>
          </View>
        );
      }
      case "list-group":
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
            actions={threadListActions}
            newThreadDestinations={groupDestinationsOf(item.heading.group.id)}
            onNewThreadInGroup={props.onNewThreadInGroup}
            onToggle={toggleThreadGroup}
            pane="sidebar"
          />
        );
      case "list-section-header":
      case "list-section-more": {
        const recentTargetProject = projects.find(
          (project) =>
            project.isScratch === true &&
            project.archivedAt == null &&
            (options.selectedEnvironmentId === null ||
              project.environmentId === options.selectedEnvironmentId) &&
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
          pane: "sidebar",
        });
      }
      case "list-project-folder":
      case "list-project-folder-more":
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
          pane: "sidebar",
        });
      case "list-working-shelf":
        return (
          <ThreadListWorkingShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleWorkingShelf}
            pane="sidebar"
          />
        );
      case "list-snoozed-shelf":
        return (
          <ThreadListSnoozedShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleSnoozedShelf}
            pane="sidebar"
          />
        );
      case "list-settled-shelf":
        return (
          <ThreadListSettledShelfHeader
            count={item.count}
            disabled={item.disabled}
            expanded={item.expanded}
            onToggle={toggleSettledShelf}
            pane="sidebar"
          />
        );
      case "list-show-more":
        return (
          <ThreadListShowMoreRow
            pane="sidebar"
            hiddenCount={item.hiddenCount}
            {...(item.state === undefined ? {} : { state: item.state })}
            onPress={() =>
              showMoreOlderSettled(olderSettledShelf, olderSettledFailed, showMoreSettled)
            }
          />
        );
    }
  };
  const header = (
    <WorkspaceListHeader
      accessibilityLabel={gt`${{ appName: "T3 Code" }}, Threads`}
      onOpenEnvironments={props.onOpenEnvironmentSettings}
      onOpenSettings={props.onOpenSettings}
      search={{
        value: props.searchQuery,
        onChangeText: props.onSearchQueryChange,
        onActiveChange: setSearchActive,
        placeholder: gt({ context: "search field placeholder" })`Search`,
        accessibilityLabel: gt`Search threads`,
      }}
      filter={{
        customized:
          options.selectedEnvironmentId !== null || selectedProjectKey !== null || attentionOnly,
        items: buildHomeListFilterMenuItems(
          {
            environments,
            projects: projectFilterOptions,
            selectedEnvironmentId: options.selectedEnvironmentId,
            selectedProjectKey,
            onEnvironmentChange: setSelectedEnvironmentId,
            onProjectChange: setSelectedProjectKey,
            attentionOnly,
            attentionCount: threadListLayout.attentionCount,
            onToggleAttentionOnly: () => setAttentionOnly(!attentionOnly),
            ...(visibleThreads.length > 0 && !selectionMode && !attentionOnly
              ? { onSelectThreads: () => startSelection() }
              : {}),
          },
          messages,
        ),
      }}
      sidebar={{
        width: props.width,
        visible: props.visible,
        onRequestVisibility: props.onRequestVisibility,
      }}
    />
  );
  const attentionCount = threadListLayout.attentionCount;
  const hasDisconnectedEnvironment = environments.some(
    (environment) => environment.connectionState !== "connected",
  );
  const attentionChipBar = (
    <View className="flex-row items-center px-3 pb-2 pt-1">
      <Chip
        label={
          attentionCount > 0
            ? messages(attentionFilter.badge(attentionCount))
            : messages(attentionFilter.label)
        }
        accessibilityLabel={`${messages(attentionOnly ? attentionFilter.clear : attentionFilter.show)}. ${messages(attentionFilter.accessibleCount(attentionCount))}`}
        icon="bell.badge"
        trailingIcon={attentionOnly ? "xmark" : undefined}
        selected={attentionOnly}
        onPress={() => setAttentionOnly(!attentionOnly)}
      />
    </View>
  );
  useLaunchSplashHold(props.visible && listItems.length > 0, "sidebar");
  const showAddEnvironment =
    !catalogState.isLoadingConnections &&
    !catalogState.hasReadyEnvironment &&
    !catalogState.hasConnectingEnvironment;
  const listEmpty = (
    <View>
      <Text
        className={
          Platform.OS === "android"
            ? "px-4 py-4 text-center text-sm text-drawer-foreground-muted"
            : "px-2 py-4 text-sm text-drawer-foreground-muted"
        }
      >
        {catalogState.isLoadingConnections
          ? gt`Loading threads…`
          : showAddEnvironment && !attentionOnly
            ? gt`No environments connected`
            : props.searchQuery.trim().length > 0
              ? threadSearch.isPending
                ? gt`Searching thread messages…`
                : threadSearch.failed
                  ? gt`Couldn't search thread messages`
                  : attentionOnly
                    ? messages(attentionFilter.noMatch)
                    : gt`No matching threads`
              : attentionOnly
                ? hasDisconnectedEnvironment
                  ? `${messages(attentionFilter.empty)}. ${messages(attentionFilter.stale)}`
                  : messages(attentionFilter.empty)
                : selectedProjectScope !== null
                  ? gt`No threads in ${{ project: selectedProjectScope.title }}`
                  : gt`No threads yet`}
      </Text>
      {props.searchQuery.trim().length > 0 && !threadSearch.isPending ? (
        <ThreadSearchCoverageNotice
          status={threadSearch.status}
          isPending={threadSearch.isPending}
          query={props.searchQuery}
          compact
        />
      ) : null}
      {attentionOnly ? (
        <View className={Platform.OS === "android" ? "self-center" : "px-2"}>
          <Button
            tone="secondary"
            size="compact"
            label={messages(attentionFilter.clear)}
            onPress={() => setAttentionOnly(false)}
          />
        </View>
      ) : showAddEnvironment ? (
        <View className={Platform.OS === "android" ? "self-center" : "px-2"}>
          <Button
            tone="primary"
            size="compact"
            icon="plus"
            label={gt`Add environment`}
            onPress={props.onOpenEnvironmentSettings}
          />
        </View>
      ) : null}
    </View>
  );

  const recentSearchesOverlay = (
    <RecentSearchList
      active={searchActive && !attentionOnly}
      hasQuery={searching}
      onSelect={props.onSearchQueryChange}
      surface="drawer"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Platform.OS === "ios" ? iosListPaddingBottom : androidListPaddingBottom,
      }}
    />
  );

  if (Platform.OS === "ios") {
    return (
      <>
        {header}
        <View ref={bindContainer} className="flex-1">
          <SwipeableScrollGateProvider enabled={swipeEnabled}>
            <GestureDetector gesture={sidebarScrollGesture}>
              <AnimatedLegendList
                ref={listRef}
                onLayout={shelfAnchor.sync}
                onLoad={() => {
                  settleLaunchSplashHomeRows();
                  shelfAnchor.sync();
                }}
                onTouchStart={threadSearch.holdOrder}
                renderScrollComponent={NativeScrollView}
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                data={listItems}
                drawDistance={500}
                estimatedItemSize={64}
                maintainVisibleContentPosition={maintainSidebarVisibleContentPosition}
                extraData={listExtraData}
                getItemType={(item) =>
                  item.type === "list-thread"
                    ? `list-thread:${item.item.variant}`
                    : item.type === "list-child-row"
                      ? `list-child-row:${item.childRow.kind}`
                      : item.type
                }
                itemsAreEqual={sidebarItemsAreEqual}
                keyExtractor={(item) => item.key}
                renderItem={renderListItem}
                automaticallyAdjustsScrollIndicatorInsets
                // The column lays the list under its bar, glass or solid; UIKit insets it past both.
                contentInsetAdjustmentBehavior="automatic"
                contentContainerStyle={[
                  styles.threadListContent,
                  {
                    paddingBottom: iosListPaddingBottom,
                    paddingTop: 6,
                  },
                ]}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                recycleItems
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                style={styles.threadList}
                ListHeaderComponent={attentionChipBar}
                ListFooterComponent={
                  props.searchQuery.trim().length > 0 && listItems.length > 0 ? (
                    <ThreadSearchCoverageNotice
                      status={threadSearch.status}
                      isPending={threadSearch.isPending}
                      query={props.searchQuery}
                      compact
                    />
                  ) : null
                }
                ListEmptyComponent={listEmpty}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
          {recentSearchesOverlay}
          <ThreadUndoNotice
            visible={props.visible}
            onOpenThread={props.onOpenThread}
            onClearanceChange={setNoticeClearance}
            selectionBar={selectionBar}
          />
        </View>
      </>
    );
  }

  // Android: the bar floats below the list.
  return (
    <View testID="thread-navigation-sidebar" className="flex-1 bg-header">
      <View
        ref={bindContainer}
        className="flex-1"
        style={{
          marginHorizontal: 4,
          paddingBottom: insets.bottom,
          backgroundColor: drawerColor,
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          overflow: "hidden",
        }}
      >
        {listItems.length === 0 ? (
          <View className="flex-1">
            {attentionChipBar}
            <View className="flex-1 items-center justify-center">{listEmpty}</View>
          </View>
        ) : (
          <SwipeableScrollGateProvider enabled={swipeEnabled}>
            <GestureDetector gesture={sidebarScrollGesture}>
              {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- The Android sidebar has no native header to register with. */}
              <AnimatedLegendList
                ref={listRef}
                onLayout={shelfAnchor.sync}
                onLoad={() => {
                  settleLaunchSplashHomeRows();
                  shelfAnchor.sync();
                }}
                onTouchStart={threadSearch.holdOrder}
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                data={listItems}
                drawDistance={500}
                estimatedItemSize={64}
                maintainVisibleContentPosition={maintainSidebarVisibleContentPosition}
                extraData={listExtraData}
                getItemType={(item) =>
                  item.type === "list-thread"
                    ? `list-thread:${item.item.variant}`
                    : item.type === "list-child-row"
                      ? `list-child-row:${item.childRow.kind}`
                      : item.type
                }
                itemsAreEqual={sidebarItemsAreEqual}
                keyExtractor={(item) => item.key}
                renderItem={renderListItem}
                contentContainerStyle={{
                  paddingBottom: androidListPaddingBottom,
                  paddingTop: 6,
                }}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                recycleItems
                scrollEventThrottle={16}
                showsVerticalScrollIndicator={false}
                style={styles.threadList}
                ListHeaderComponent={attentionChipBar}
                ListFooterComponent={
                  props.searchQuery.trim().length > 0 && listItems.length > 0 ? (
                    <ThreadSearchCoverageNotice
                      status={threadSearch.status}
                      isPending={threadSearch.isPending}
                      query={props.searchQuery}
                      compact
                    />
                  ) : null
                }
                ListEmptyComponent={listEmpty}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
        )}
        {recentSearchesOverlay}
      </View>
      {header}
      <ThreadUndoNotice
        visible={props.visible}
        onOpenThread={props.onOpenThread}
        onClearanceChange={setNoticeClearance}
        selectionBar={selectionBar}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  threadList: {
    flex: 1,
  },
  threadListContent: {
    paddingHorizontal: 8,
  },
});
