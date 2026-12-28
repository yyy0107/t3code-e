import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import {
  buildGitGraphLogRefFilterInput,
  computeGitGraphLayout,
  GIT_GRAPH_ALL_REFS_VALUE,
  matchThreadsToCommits,
  normalizeGitGraphRefFilterSelection,
  resolveGitGraphRefFilterState,
  visibleGitGraphRefs,
  type GitGraphLayoutRow,
  type GitGraphThreadBadge,
} from "@t3tools/client-runtime/git-graph-layout";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  GitGraphCommit,
  GitGraphLogResult,
  GitGraphRef,
  GitGraphWorkingTreeSummary,
  GitGraphWorktree,
} from "@t3tools/contracts/gitGraph";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { use, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import type { MenuProps } from "../../components/ui/Menu.types";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SearchField } from "../../components/ui/SearchField";
import { useContentBottomInset, useContentTopInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { readThreadShell, useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { gitGraphEnvironment } from "../../state/gitGraph";
import { vcsEnvironment } from "../../state/vcs";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useProjectsInSidebarOrder } from "../home/projects-in-sidebar-order";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { currentWorkspaceSelections } from "../layout/workspace/workspace-selection-store";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  extractGitGraphActionError,
  groupGitGraphProjectsByEnvironment,
  mergePaginatedCommits,
  resolveSelectedGitGraphProject,
  worktreeDisplayLabel,
} from "./gitGraphHelpers";
import { GitGraphLaneGraphic } from "./GitGraphLaneGraphic";

type GitGraphMenuAction = MenuProps["actions"][number];

const PAGE_SIZE = 50;
const ROW_HEIGHT = 44;
const MAX_REFS_PER_ROW = 3;

interface PaginatedExtraState {
  readonly queryKey: string;
  readonly commits: ReadonlyArray<GitGraphCommit>;
  readonly nextSkip: number | null;
  readonly hasMore: boolean;
}

function CommitRefPill(props: { readonly gitRef: GitGraphRef }) {
  const { gitRef } = props;
  const isCurrent = gitRef.isCurrent || gitRef.kind === "head";
  const isTag = gitRef.kind === "tag";
  const isRemote = gitRef.kind === "remote";
  return (
    <View
      className={cn(
        "flex-row items-center gap-1 rounded-full px-2 py-0.5",
        isCurrent
          ? "bg-primary/15"
          : isTag
            ? "bg-amber-500/15"
            : isRemote
              ? "bg-subtle"
              : "bg-subtle-strong",
      )}
    >
      <SymbolView
        name={isTag ? "tag" : gitRef.worktreePath ? "square.on.square" : "arrow.triangle.branch"}
        size={10}
        tintColorClassName={
          isCurrent
            ? "accent-primary"
            : isTag
              ? "accent-warning-foreground"
              : "accent-foreground-muted"
        }
      />
      <Text
        numberOfLines={1}
        className={cn(
          "max-w-[120px] text-2xs font-t3-medium",
          isCurrent
            ? "text-primary"
            : isTag
              ? "text-warning-foreground"
              : isRemote
                ? "text-foreground-muted"
                : "text-foreground",
        )}
      >
        {gitRef.name}
      </Text>
    </View>
  );
}

function WorkingTreeRow(props: {
  readonly row: GitGraphLayoutRow;
  readonly summary: GitGraphWorkingTreeSummary;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { summary } = props;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="flex-row items-stretch border-b border-border-subtle bg-amber-500/5 pr-3 active:bg-subtle"
      style={{ minHeight: ROW_HEIGHT }}
    >
      <GitGraphLaneGraphic row={props.row} height={ROW_HEIGHT} />
      <View className="min-w-0 flex-1 justify-center gap-0.5 py-1.5">
        <View className="flex-row items-center justify-between gap-2">
          <Text numberOfLines={1} className="min-w-0 flex-1 text-sm font-t3-bold text-foreground">
            {gt`Uncommitted changes`}
          </Text>
          <View className="flex-row items-center gap-1.5">
            {summary.insertions > 0 ? (
              <Text className="font-mono text-2xs font-t3-medium text-adaptive-emerald-600-400">
                +{summary.insertions}
              </Text>
            ) : null}
            {summary.deletions > 0 ? (
              <Text className="font-mono text-2xs font-t3-medium text-adaptive-rose-600-400">
                -{summary.deletions}
              </Text>
            ) : null}
          </View>
        </View>
        <View className="flex-row flex-wrap items-center gap-1.5">
          {summary.stagedCount > 0 ? (
            <View className="rounded-full bg-adaptive-emerald-500-a12-a16 px-2 py-0.5">
              <Text className="text-2xs font-t3-medium text-adaptive-emerald-700-300">
                {gt`${{ count: summary.stagedCount }} staged`}
              </Text>
            </View>
          ) : null}
          {summary.unstagedCount > 0 ? (
            <View className="rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
              <Text className="text-2xs font-t3-medium text-adaptive-amber-700-300">
                {gt`${{ count: summary.unstagedCount }} modified`}
              </Text>
            </View>
          ) : null}
          {summary.untrackedCount > 0 ? (
            <View className="rounded-full bg-subtle px-2 py-0.5">
              <Text className="text-2xs font-t3-medium text-foreground-muted">
                {gt`${{ count: summary.untrackedCount }} untracked`}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
      <View className="justify-center pl-1">
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
      </View>
    </Pressable>
  );
}

function CommitGraphRow(props: {
  readonly row: GitGraphLayoutRow;
  readonly commit: GitGraphCommit;
  readonly threads: ReadonlyArray<GitGraphThreadBadge>;
  readonly onPressCommit: (commit: GitGraphCommit) => void;
  readonly onPressThread: (threadId: string) => void;
}) {
  const { commit, row, threads } = props;
  const displayRefs = visibleGitGraphRefs(commit.refs);
  const visibleRefs = displayRefs.slice(0, MAX_REFS_PER_ROW);
  const extraRefCount = displayRefs.length - visibleRefs.length;
  const hasBadges = visibleRefs.length > 0 || threads.length > 0;
  const rowHeight = hasBadges ? 64 : ROW_HEIGHT;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => props.onPressCommit(commit)}
      className="flex-row items-stretch pr-3 active:bg-subtle"
      style={{ minHeight: rowHeight }}
    >
      <GitGraphLaneGraphic row={row} height={rowHeight} />
      <View className="min-w-0 flex-1 justify-center gap-0.5 py-1.5">
        <Text
          numberOfLines={1}
          className={cn("text-sm text-foreground", row.isHead ? "font-t3-bold" : "font-t3-medium")}
        >
          {commit.subject}
        </Text>

        {hasBadges ? (
          <View className="flex-row flex-wrap items-center gap-1">
            {visibleRefs.map((ref) => (
              <CommitRefPill key={ref.fullName} gitRef={ref} />
            ))}
            {extraRefCount > 0 ? (
              <View className="rounded-full bg-subtle px-1.5 py-0.5">
                <Text className="text-2xs text-foreground-muted">+{extraRefCount}</Text>
              </View>
            ) : null}
            {threads.slice(0, 2).map((badge) => (
              <Pressable
                key={badge.threadId}
                accessibilityRole="button"
                hitSlop={4}
                onPress={(event) => {
                  event.stopPropagation();
                  props.onPressThread(badge.threadId);
                }}
                className="flex-row items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 active:opacity-70"
              >
                <SymbolView name="text.bubble" size={10} tintColorClassName="accent-primary" />
                <Text
                  numberOfLines={1}
                  className="max-w-[110px] text-2xs font-t3-medium text-primary"
                >
                  {badge.title}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <View className="flex-row items-center gap-2">
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {commit.authorName}
          </Text>
          <Text className="text-xs text-foreground-muted">
            <RelativeTime timestamp={commit.authorDate} />
          </Text>
          <Text className="font-mono text-2xs text-foreground-muted/80">
            {commit.shortSha.slice(0, 7)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

export function GitGraphScreen(props: { readonly headerTrailing?: ReactNode } = {}) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const contentBottomInset = useContentBottomInset();
  const workspace = useWorkspaceTabControls();
  const selectDetail = useSelectWorkspaceDetail();
  const { themeAppearance } = useAppearancePreferences();
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;

  const { environments, isReady: environmentsReady } = useEnvironments();
  const rawProjects = useProjects();
  const projects = useProjectsInSidebarOrder(rawProjects);
  const allThreads = useVisibleThreadShells();

  const preferredProjectKey = useMemo(() => {
    const activeThread = currentWorkspaceSelections().threads;
    if (!activeThread) return null;
    const shell = readThreadShell({
      environmentId: EnvironmentId.make(activeThread.environmentId),
      threadId: ThreadId.make(activeThread.threadId),
    });
    return shell ? scopedProjectKey(shell.environmentId, shell.projectId) : null;
  }, []);

  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const selectedProject = useMemo(
    () => resolveSelectedGitGraphProject(projects, selectedProjectKey, preferredProjectKey),
    [preferredProjectKey, projects, selectedProjectKey],
  );
  const activeProjectKey = selectedProject
    ? scopedProjectKey(selectedProject.environmentId, selectedProject.id)
    : null;

  const [worktreeSelection, setWorktreeSelection] = useState<{
    readonly projectKey: string;
    readonly cwd: string;
  } | null>(null);
  const activeCwd =
    selectedProject === null
      ? null
      : worktreeSelection?.projectKey === activeProjectKey
        ? worktreeSelection.cwd
        : selectedProject.workspaceRoot;

  const [searchText, setSearchText] = useState("");
  const debouncedSearch = useDebouncedValue(searchText.trim(), 250);
  const searchInputRef = useRef<TextInputInstance>(null);

  const [refFilter, setRefFilter] = useState<string | null>(null);
  const [includeRemotes, setIncludeRemotes] = useState(true);
  const [includeTags, setIncludeTags] = useState(true);

  const logInput = useMemo(() => {
    if (!activeCwd) return null;
    return {
      cwd: activeCwd,
      limit: PAGE_SIZE,
      includeRemotes,
      includeTags,
      ...buildGitGraphLogRefFilterInput(refFilter),
      ...(debouncedSearch.length > 0 ? { search: debouncedSearch } : {}),
    };
  }, [activeCwd, debouncedSearch, includeRemotes, includeTags, refFilter]);

  const queryKey = useMemo(
    () => JSON.stringify([selectedProject?.environmentId ?? null, logInput]),
    [logInput, selectedProject?.environmentId],
  );

  const logQuery = useEnvironmentQuery(
    selectedProject !== null && logInput !== null && !headerOnly
      ? gitGraphEnvironment.log({
          environmentId: selectedProject.environmentId,
          input: logInput,
        })
      : null,
  );

  // Refresh log when returning from pushed detail / create branch sheet.
  const hasFocusedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (hasFocusedRef.current) {
        logQuery.refresh();
      } else {
        hasFocusedRef.current = true;
      }
    }, [logQuery]),
  );

  const runLogQuery = useAtomQueryRunner(gitGraphEnvironment.log, {
    label: "git-graph:log-page",
    reportFailure: false,
  });

  const [extraPages, setExtraPages] = useState<PaginatedExtraState | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [worktreeTreeExpanded, setWorktreeTreeExpanded] = useState(false);
  const [retainedLog, setRetainedLog] = useState<{
    readonly projectKey: string;
    readonly data: GitGraphLogResult;
  } | null>(null);

  const activeExtra = extraPages?.queryKey === queryKey ? extraPages : null;

  const canFetch = useAtomValue(
    gitGraphEnvironment.fetch.permissionAtom(selectedProject?.environmentId ?? null),
  );
  const canCreateWorktree = useAtomValue(
    vcsEnvironment.createWorktree.permissionAtom(selectedProject?.environmentId ?? null),
  );
  const canRemoveWorktree = useAtomValue(
    vcsEnvironment.removeWorktree.permissionAtom(selectedProject?.environmentId ?? null),
  );
  const runFetch = useAtomCommand(gitGraphEnvironment.fetch, {
    label: "git-graph:fetch",
    reportFailure: false,
  });
  const runCreateWorktree = useAtomCommand(vcsEnvironment.createWorktree, {
    label: "git-graph:create-worktree",
    reportFailure: false,
  });
  const runRemoveWorktree = useAtomCommand(vcsEnvironment.removeWorktree, {
    label: "git-graph:remove-worktree",
    reportFailure: false,
  });
  const [fetching, setFetching] = useState(false);

  const environmentLabels = useMemo(
    () => new Map(environments.map((env) => [env.environmentId, env.label])),
    [environments],
  );

  const projectGroups = useMemo(
    () => groupGitGraphProjectsByEnvironment(projects, environmentLabels),
    [environmentLabels, projects],
  );

  if (
    activeProjectKey !== null &&
    logQuery.data != null &&
    (retainedLog?.projectKey !== activeProjectKey || retainedLog.data !== logQuery.data)
  ) {
    setRetainedLog({ projectKey: activeProjectKey, data: logQuery.data });
  }

  const logResult =
    logQuery.data ??
    (activeProjectKey !== null && retainedLog?.projectKey === activeProjectKey
      ? retainedLog.data
      : null);
  const refFilterState = useMemo(
    () =>
      resolveGitGraphRefFilterState({
        selectedRefFilter: refFilter,
        refs: logResult?.refs ?? [],
      }),
    [logResult?.refs, refFilter],
  );
  const allCommits = useMemo(
    () => (logResult ? mergePaginatedCommits(logResult.commits, activeExtra?.commits ?? []) : []),
    [activeExtra?.commits, logResult],
  );

  const hasMore = activeExtra ? activeExtra.hasMore : (logResult?.hasMore ?? false);
  const nextSkip = activeExtra ? activeExtra.nextSkip : (logResult?.nextSkip ?? null);

  const showWorkingTreeRow = Boolean(
    logResult?.isRepo &&
    logResult.workingTreeSummary &&
    logResult.workingTreeSummary.totalCount > 0 &&
    debouncedSearch.length === 0 &&
    (refFilterState.displayedRefFilter === undefined ||
      refFilterState.displayedRefFilter === logResult.currentBranch),
  );

  const graphLayout = useMemo(
    () =>
      computeGitGraphLayout({
        commits: allCommits,
        headSha: logResult?.headSha ?? null,
        showWorkingTreeRow,
      }),
    [allCommits, logResult?.headSha, showWorkingTreeRow],
  );

  const threadsByCommit = useMemo(() => {
    if (!selectedProject || !logResult)
      return new Map<string, ReadonlyArray<GitGraphThreadBadge>>();
    const projectThreads = allThreads.filter(
      (thread) =>
        thread.environmentId === selectedProject.environmentId &&
        thread.projectId === selectedProject.id,
    );
    return matchThreadsToCommits({
      refs: logResult.refs,
      worktrees: logResult.worktrees,
      threads: projectThreads.map((thread) => ({
        id: thread.id,
        title: thread.title,
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      })),
    });
  }, [allThreads, logResult, selectedProject]);

  const handleLoadMore = async () => {
    if (
      !selectedProject ||
      !logInput ||
      !hasMore ||
      nextSkip === null ||
      loadingMore ||
      logQuery.isPending
    ) {
      return;
    }
    const requestedKey = queryKey;
    setLoadingMore(true);
    const result = await runLogQuery({
      environmentId: selectedProject.environmentId,
      input: { ...logInput, skip: nextSkip },
    });
    setLoadingMore(false);
    if (result._tag !== "Success") return;
    const page = result.value;
    setExtraPages((current) => {
      const prior = current?.queryKey === requestedKey ? current.commits : [];
      return {
        queryKey: requestedKey,
        commits: mergePaginatedCommits(prior, page.commits),
        nextSkip: page.nextSkip,
        hasMore: page.hasMore,
      };
    });
  };

  const handleRefresh = () => {
    setExtraPages(null);
    logQuery.refresh();
  };

  const handleFetch = async () => {
    if (!selectedProject || !activeCwd || !canFetch || fetching) return;
    setFetching(true);
    const result = await runFetch({
      environmentId: selectedProject.environmentId,
      input: { cwd: activeCwd },
    });
    setFetching(false);

    const failure = extractGitGraphActionError(result, gt`Fetch failed.`);
    if (failure) {
      Dialog.alert(gt`Fetch failed`, failure.message);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    handleRefresh();
  };

  const projectMenuActions: GitGraphMenuAction[] = useMemo(() => {
    if (projectGroups.length <= 1) {
      return projects.map((project) => {
        const key = scopedProjectKey(project.environmentId, project.id);
        return {
          id: key,
          title: project.title,
          state: key === activeProjectKey ? "on" : "off",
        };
      });
    }
    return projectGroups.map((group) => ({
      id: `env:${group.environmentId}`,
      title: group.environmentLabel,
      displayInline: true,
      subactions: group.projects.map((project) => {
        const key = scopedProjectKey(project.environmentId, project.id);
        return {
          id: key,
          title: project.title,
          state: key === activeProjectKey ? "on" : "off",
        };
      }),
    }));
  }, [activeProjectKey, projectGroups, projects]);

  const worktrees: ReadonlyArray<GitGraphWorktree> = logResult?.worktrees ?? [];
  const activeWorktree =
    worktrees.find((wt) => wt.path === activeCwd) ??
    worktrees.find((wt) => wt.isMain) ??
    worktrees[0] ??
    null;

  const handleCreateWorktree = () => {
    if (!selectedProject || !canCreateWorktree) return;
    const baseRef = logResult?.currentBranch ?? logResult?.headSha;
    if (!baseRef) return;
    void Dialog.prompt({
      title: gt`Create worktree`,
      message: gt`Enter a new branch name starting from ${{ base: baseRef }}.`,
      confirmText: gt`Create`,
      initialValue: "",
      onConfirm: (rawName) => {
        const branchName = rawName.trim();
        if (!branchName) return;
        void runCreateWorktree({
          environmentId: selectedProject.environmentId,
          input: {
            cwd: selectedProject.workspaceRoot,
            refName: baseRef,
            newRefName: branchName,
            path: null,
          },
        }).then((result) => {
          if (result._tag === "Success") {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            if (activeProjectKey) {
              setWorktreeSelection({
                projectKey: activeProjectKey,
                cwd: result.value.worktree.path,
              });
            }
            setExtraPages(null);
            logQuery.refresh();
            return;
          }
          const errorInfo = extractGitGraphActionError(result, gt`Worktree creation failed.`);
          if (errorInfo) {
            Dialog.alert(gt`Could not create worktree`, errorInfo.message);
          }
        });
      },
    });
  };

  const handleRemoveWorktree = (worktree: GitGraphWorktree) => {
    if (!selectedProject || !canRemoveWorktree) return;
    void Dialog.confirm({
      title: gt`Remove worktree`,
      message: gt`Remove linked worktree ${{ name: worktreeDisplayLabel(worktree) }} from disk? The Git branch itself is preserved.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        void runRemoveWorktree({
          environmentId: selectedProject.environmentId,
          input: {
            cwd: selectedProject.workspaceRoot,
            path: worktree.path,
            force: false,
          },
        }).then((result) => {
          if (result._tag === "Success") {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setWorktreeSelection(null);
            setExtraPages(null);
            logQuery.refresh();
            return;
          }
          const errorInfo = extractGitGraphActionError(result, gt`Worktree removal failed.`);
          if (errorInfo) {
            Dialog.alert(gt`Could not remove worktree`, errorInfo.message);
          }
        });
      },
    });
  };

  const worktreeMenuActions: GitGraphMenuAction[] = useMemo(() => {
    const actions: GitGraphMenuAction[] = worktrees.map((wt) => ({
      id: wt.path,
      title: wt.isMain
        ? gt`${{ name: worktreeDisplayLabel(wt) }} (main)`
        : worktreeDisplayLabel(wt),
      state: wt.path === activeCwd ? "on" : "off",
    }));
    if (canCreateWorktree) {
      actions.push({
        id: "__create_worktree__",
        title: gt`Create worktree…`,
      });
    }
    if (
      canRemoveWorktree &&
      activeWorktree &&
      !activeWorktree.isMain &&
      selectedProject &&
      activeWorktree.path !== selectedProject.workspaceRoot
    ) {
      actions.push({
        id: "__remove_worktree__",
        title: gt`Remove current worktree`,
        attributes: { destructive: true },
      });
    }
    return actions;
  }, [
    activeCwd,
    activeWorktree,
    canCreateWorktree,
    canRemoveWorktree,
    gt,
    selectedProject,
    worktrees,
  ]);

  const refFilterActions: GitGraphMenuAction[] = useMemo(() => {
    const refs = logResult?.refs ?? [];
    const seen = new Set<string>();
    const displayedRefFilter = refFilterState.displayedRefFilter;
    const choices: GitGraphMenuAction[] = [
      {
        id: GIT_GRAPH_ALL_REFS_VALUE,
        title: gt`All branches & tags`,
        state: displayedRefFilter === undefined ? "on" : "off",
      },
    ];
    const maxActions = 120;
    for (const ref of refs) {
      if (ref.kind === "head") continue;
      if (ref.kind === "remote" && !includeRemotes) continue;
      if (ref.kind === "tag" && !includeTags) continue;
      if (seen.has(ref.name)) continue;
      if (choices.length >= maxActions && ref.name !== displayedRefFilter && !ref.isCurrent) {
        continue;
      }
      seen.add(ref.name);
      choices.push({
        id: ref.name,
        title: ref.name,
        state: displayedRefFilter === ref.name ? "on" : "off",
      });
    }
    return choices;
  }, [gt, includeRemotes, includeTags, logResult?.refs, refFilterState.displayedRefFilter]);

  const hasActiveFilters = refFilterState.isCustomRefFilter || searchText.trim().length > 0;
  const bottomClearance = Math.max(
    Platform.OS === "ios" ? contentBottomInset : insets.bottom,
    workspace?.bottomClearance ?? 0,
  );

  const headerActions = [
    ...(selectedProject && logResult?.isRepo && logResult.hasRemotes && canFetch
      ? [
          {
            accessibilityLabel: gt`Fetch remotes`,
            icon: "tray.and.arrow.down" as const,
            loading: fetching,
            disabled: fetching,
            onPress: () => void handleFetch(),
          },
        ]
      : []),
    {
      accessibilityLabel: gt`Refresh git graph`,
      icon: "arrow.clockwise" as const,
      disabled: logQuery.isPending,
      onPress: handleRefresh,
    },
  ];

  if (headerOnly) {
    return (
      <SettingsScreen title={gt`Git graph`} trailing={props.headerTrailing} workspaceRoot>
        <View className="flex-1" />
      </SettingsScreen>
    );
  }

  const listHeader = (
    <View className="gap-2.5 border-b border-border-subtle px-4 pb-3 pt-2">
      <View className="flex-row flex-wrap items-center gap-2">
        {selectedProject ? (
          <Menu
            title={gt`Select project`}
            actions={projectMenuActions}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event.startsWith("env:")) return;
              setSelectedProjectKey(nativeEvent.event);
              setWorktreeSelection(null);
              setRefFilter(null);
              setExtraPages(null);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Select project`}
              className="max-w-full flex-row items-center gap-2 rounded-2xl border border-border bg-card px-3 py-1.5 active:opacity-70"
            >
              <ProjectFavicon
                environmentId={selectedProject.environmentId}
                faviconPath={selectedProject.faviconPath}
                projectIcon={selectedProject.projectIcon}
                projectTitle={selectedProject.title}
                size={16}
                workspaceRoot={selectedProject.workspaceRoot}
              />
              <Text numberOfLines={1} className="shrink text-sm font-t3-medium text-foreground">
                {selectedProject.title}
              </Text>
              {projectGroups.length > 1 ? (
                <Text numberOfLines={1} className="text-xs text-foreground-muted">
                  · {environmentLabels.get(selectedProject.environmentId)}
                </Text>
              ) : null}
              <SymbolView
                name="chevron.down"
                size={11}
                tintColorClassName="accent-foreground-muted"
              />
            </Pressable>
          </Menu>
        ) : null}

        {worktrees.length > 0 && activeWorktree && activeProjectKey ? (
          <ListFilterMenu
            label={worktreeDisplayLabel(activeWorktree)}
            accessibilityLabel={gt`Select worktree`}
            selectionIcon="square.on.square"
            active={!activeWorktree.isMain}
            actions={worktreeMenuActions}
            onSelect={(actionId) => {
              if (actionId === "__create_worktree__") {
                handleCreateWorktree();
                return;
              }
              if (actionId === "__remove_worktree__") {
                handleRemoveWorktree(activeWorktree);
                return;
              }
              setWorktreeSelection({ projectKey: activeProjectKey, cwd: actionId });
              setRefFilter(null);
              setExtraPages(null);
            }}
          />
        ) : null}
      </View>

      {selectedProject && logResult?.isRepo !== false ? (
        <>
          {worktrees.length > 0 && activeProjectKey ? (
            <View className="rounded-xl border border-border-subtle bg-card/70 px-3 py-2">
              <View className="flex-row items-center justify-between gap-2">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setWorktreeTreeExpanded((open) => !open)}
                  className="flex-1 flex-row items-center gap-1.5 py-0.5 active:opacity-70"
                >
                  <SymbolView
                    name={worktreeTreeExpanded ? "chevron.down" : "chevron.right"}
                    size={11}
                    tintColorClassName="accent-foreground-muted"
                  />
                  <SymbolView
                    name="square.on.square"
                    size={13}
                    tintColorClassName="accent-foreground-muted"
                  />
                  <Text className="text-xs font-t3-medium text-foreground">
                    {gt`Worktrees (${{ count: worktrees.length }})`}
                  </Text>
                </Pressable>
                {canCreateWorktree ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Create worktree`}
                    onPress={handleCreateWorktree}
                    className="rounded-lg px-2 py-0.5 active:opacity-70"
                  >
                    <SymbolView
                      name="plus"
                      size={13}
                      tintColorClassName="accent-foreground-muted"
                    />
                  </Pressable>
                ) : null}
              </View>

              {worktreeTreeExpanded ? (
                <View className="mt-2 gap-1">
                  {worktrees.map((wt) => {
                    const isActive = wt.path === activeCwd;
                    const removable =
                      canRemoveWorktree && !wt.isMain && wt.path !== selectedProject.workspaceRoot;
                    return (
                      <View
                        key={wt.path}
                        className={cn(
                          "flex-row items-center gap-2 rounded-lg px-2 py-1.5",
                          !wt.isMain && "ml-3 border-l border-border-subtle pl-3",
                          isActive && "bg-card-hover",
                        )}
                      >
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => {
                            setWorktreeSelection({ projectKey: activeProjectKey, cwd: wt.path });
                            setRefFilter(null);
                            setExtraPages(null);
                          }}
                          className="flex-1 flex-row items-center gap-2 active:opacity-70"
                        >
                          <View
                            className={cn(
                              "size-1.5 rounded-full",
                              isActive ? "bg-primary" : "bg-foreground-muted/40",
                            )}
                          />
                          <View className="flex-1">
                            <Text
                              numberOfLines={1}
                              className={cn(
                                "text-xs text-foreground",
                                isActive ? "font-t3-semibold" : "font-t3-medium",
                              )}
                            >
                              {wt.isMain
                                ? gt`${{ name: worktreeDisplayLabel(wt) }} (main)`
                                : worktreeDisplayLabel(wt)}
                            </Text>
                            <Text numberOfLines={1} className="text-2xs text-foreground-muted">
                              {wt.path}
                            </Text>
                          </View>
                        </Pressable>
                        {removable ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Remove worktree`}
                            onPress={() => handleRemoveWorktree(wt)}
                            className="p-1 active:opacity-70"
                          >
                            <SymbolView
                              name="trash"
                              size={13}
                              tintColorClassName="accent-foreground-muted"
                            />
                          </Pressable>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </View>
          ) : null}

          <SearchField
            inputRef={searchInputRef}
            autoFocus={false}
            accessibilityLabel={gt`Search commits`}
            clearAccessibilityLabel={gt`Clear search`}
            placeholder={gt`Search commits, authors, SHAs…`}
            value={searchText}
            onChangeText={setSearchText}
          />

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ overflow: "visible" }}
            contentContainerStyle={{ gap: 8, paddingVertical: 1 }}
          >
            <ListFilterMenu
              label={refFilterState.displayedRefFilter ?? gt`All refs`}
              accessibilityLabel={gt`Filter by branch or tag`}
              selectionIcon="arrow.triangle.branch"
              active={refFilterState.isCustomRefFilter}
              actions={refFilterActions}
              onSelect={(id) => {
                setRefFilter(
                  normalizeGitGraphRefFilterSelection(id, refFilterState.defaultRef) ?? null,
                );
                setExtraPages(null);
              }}
            />
            <Chip
              label={gt`Remotes`}
              icon="cloud"
              selected={includeRemotes}
              glass
              colorScheme={themeAppearance}
              onPress={() => {
                setIncludeRemotes((current) => !current);
                setExtraPages(null);
              }}
            />
            <Chip
              label={gt`Tags`}
              icon="tag"
              selected={includeTags}
              glass
              colorScheme={themeAppearance}
              onPress={() => {
                setIncludeTags((current) => !current);
                setExtraPages(null);
              }}
            />
            {hasActiveFilters ? (
              <Chip
                label={gt`Clear`}
                icon="xmark"
                onPress={() => {
                  setRefFilter(null);
                  setSearchText("");
                  setExtraPages(null);
                }}
              />
            ) : null}
          </ScrollView>
        </>
      ) : null}
    </View>
  );

  return (
    <SettingsScreen
      title={gt`Git graph`}
      subtitle={logResult?.currentBranch ?? undefined}
      actions={headerActions}
      trailing={props.headerTrailing}
      workspaceRoot
    >
      {environmentsReady && environments.length === 0 ? (
        <View
          className="flex-1 justify-center"
          style={{ paddingTop: contentTopInset, paddingBottom: bottomClearance }}
        >
          <EmptyState
            variant="plain"
            title={gt`No environment connected`}
            detail={gt`Connect an environment to inspect commit history and branches.`}
          />
        </View>
      ) : projects.length === 0 ? (
        <View
          className="flex-1 justify-center"
          style={{ paddingTop: contentTopInset, paddingBottom: bottomClearance }}
        >
          <EmptyState
            variant="plain"
            title={gt`No projects yet`}
            detail={gt`Add a project to browse its Git commit graph.`}
          />
        </View>
      ) : (
        <LegendList
          data={logResult?.isRepo ? graphLayout.rows : []}
          keyExtractor={(item) => item.id}
          estimatedItemSize={ROW_HEIGHT}
          drawDistance={800}
          onEndReached={() => void handleLoadMore()}
          onEndReachedThreshold={0.4}
          refreshControl={
            <RefreshControl
              refreshing={logQuery.isPending && logResult !== null}
              onRefresh={handleRefresh}
              progressViewOffset={Platform.OS === "ios" ? 60 : undefined}
            />
          }
          alwaysBounceVertical
          showsVerticalScrollIndicator={Platform.OS !== "android"}
          renderScrollComponent={Platform.OS === "ios" ? NativeScrollView : undefined}
          contentInsetAdjustmentBehavior="never"
          contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
          contentContainerStyle={{ paddingBottom: bottomClearance + 24 }}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          ListHeaderComponentStyle={{ zIndex: 1 }}
          ListHeaderComponent={listHeader}
          renderItem={({ item }) => {
            if (!selectedProject || !activeCwd) return null;
            if (item.kind === "working-tree" && logResult?.workingTreeSummary) {
              return (
                <WorkingTreeRow
                  row={item}
                  summary={logResult.workingTreeSummary}
                  onPress={() =>
                    navigation.dispatch(
                      StackActions.push("GitGraphDetail", {
                        kind: "working-tree",
                        environmentId: selectedProject.environmentId,
                        projectId: selectedProject.id,
                        cwd: activeCwd,
                        branch: logResult.currentBranch,
                      }),
                    )
                  }
                />
              );
            }
            if (!item.commit) return null;
            return (
              <CommitGraphRow
                row={item}
                commit={item.commit}
                threads={threadsByCommit.get(item.commit.sha) ?? []}
                onPressCommit={(commit) =>
                  navigation.dispatch(
                    StackActions.push("GitGraphDetail", {
                      kind: "commit",
                      environmentId: selectedProject.environmentId,
                      projectId: selectedProject.id,
                      cwd: activeCwd,
                      sha: commit.sha,
                      currentBranch: logResult?.currentBranch ?? null,
                    }),
                  )
                }
                onPressThread={(threadId) =>
                  selectDetail({
                    name: "Thread",
                    params: {
                      environmentId: selectedProject.environmentId,
                      threadId: ThreadId.make(threadId),
                    },
                  })
                }
              />
            );
          }}
          ListEmptyComponent={
            logQuery.isPending && logResult === null ? (
              <View className="items-center py-14">
                <AppActivityIndicator />
              </View>
            ) : logQuery.error && logResult === null ? (
              <EmptyState
                variant="plain"
                title={gt`Could not load Git graph`}
                detail={logQuery.error}
                actionLabel={gt`Retry`}
                onAction={handleRefresh}
              />
            ) : logResult && !logResult.isRepo ? (
              <EmptyState
                variant="plain"
                title={gt`Not a Git repository`}
                detail={gt`${{ project: selectedProject?.title ?? "" }} is not initialized as a Git repository.`}
              />
            ) : (
              <EmptyState
                variant="plain"
                title={gt`No matching commits`}
                detail={
                  hasActiveFilters
                    ? gt`No commits match the active search or branch filter.`
                    : gt`This repository has no commits yet.`
                }
                actionLabel={hasActiveFilters ? gt`Clear filters` : undefined}
                onAction={
                  hasActiveFilters
                    ? () => {
                        setRefFilter(null);
                        setSearchText("");
                        setExtraPages(null);
                      }
                    : undefined
                }
              />
            )
          }
          ListFooterComponent={
            logResult?.isRepo && hasMore ? (
              <View className="items-center py-4">
                {loadingMore ? (
                  <AppActivityIndicator size="small" />
                ) : (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={gt`Load more`}
                    onPress={() => void handleLoadMore()}
                  />
                )}
              </View>
            ) : null
          }
        />
      )}
    </SettingsScreen>
  );
}
