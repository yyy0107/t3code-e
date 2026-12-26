import { useAtomValue } from "@effect/atom-react";
import {
  computeGitGraphLayout,
  type GitGraphLayoutRow,
  type GitGraphThreadBadge,
  matchThreadsToCommits,
} from "@t3tools/client-runtime/git-graph-layout";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  GitGraphLogResult,
  GitGraphRef,
  GitGraphWorkingTreeSummary,
  GitGraphWorktree,
} from "@t3tools/contracts/gitGraph";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural } from "gt-i18n";
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { List, ListDataSource, type ListRenderers, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import {
  activeNavigationRouteAtom,
  openAppLink,
  useSelectedSplitDetail,
} from "../../navigation/rootNavigation.ts";
import { selectSplitDetail, useIsSplitExpanded, useSplitRole } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentCatalog, environmentPresentations } from "../../state/environments.ts";
import { formatQueryError } from "../../state/forge.ts";
import {
  bumpGitGraphRefresh,
  gitGraphEnvironment,
  gitGraphRefreshRevisionAtom,
} from "../../state/gitGraph.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { useListBottomPadding } from "../../ui/bottomInsets.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ButtonChip, ChipRow, FilterMenuChip } from "../../ui/MenuChips.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { colorWithAlpha, type Theme, useTheme } from "../../ui/theme.ts";
import { alert, confirm, hideToast, prompt, showToast } from "../../ui/uikit.ts";
import {
  FORGE_LIST_SKELETON_ROWS,
  ForgeListMoreRow,
  ForgeListRowSkeleton,
} from "../forge/ForgeListRow.tsx";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { GitGraphLaneGraph } from "./GitGraphLaneGraph.tsx";
import {
  buildBranchFilterOptions,
  buildGitGraphProjectOptions,
  GIT_GRAPH_PAGE_SIZE,
  gitGraphCommandError,
  mergeGitGraphCommits,
  resolveGitGraphProject,
  worktreeDisplayLabel,
} from "./gitGraphModel.ts";

const NO_THREAD = Atom.make(null);
const NO_PAGES = Atom.make<ReadonlyArray<AsyncResult.AsyncResult<GitGraphLogResult, unknown>>>([]);

type Rows = {
  filters: { readonly node: ReactNode };
  workingTree: {
    readonly row: GitGraphLayoutRow;
    readonly maxLanes: number;
    readonly summary: GitGraphWorkingTreeSummary;
    readonly branch: string | null;
    readonly selected: boolean;
    readonly surfaceColor: string;
  };
  commit: {
    readonly row: GitGraphLayoutRow;
    readonly maxLanes: number;
    readonly threads: ReadonlyArray<GitGraphThreadBadge>;
    readonly selected: boolean;
    readonly surfaceColor: string;
  };
  skeleton: { readonly index: number };
  message: {
    readonly icon: string;
    readonly title: string;
    readonly detail?: string;
    readonly actionLabel?: string;
    readonly onAction?: () => void;
  };
  more: { readonly loading: boolean; readonly failure: string | null };
};

interface GitGraphRowHandlers {
  readonly openCommit: (row: GitGraphLayoutRow) => void;
  readonly openWorkingTree: () => void;
  readonly openThread: (threadId: string) => void;
  readonly loadMore: () => void;
}

const RowHandlersContext = createContext<React.RefObject<GitGraphRowHandlers> | null>(null);

function refBadgeColors(theme: Theme, ref: GitGraphRef) {
  if (ref.isCurrent || ref.kind === "head") {
    return { bg: colorWithAlpha(theme.primary, 0.16), fg: theme.primaryText };
  }
  if (ref.kind === "tag") {
    return { bg: colorWithAlpha(theme.warning, 0.16), fg: theme.warning };
  }
  if (ref.kind === "remote") {
    return { bg: colorWithAlpha(theme.merged, 0.14), fg: theme.merged };
  }
  return { bg: colorWithAlpha(theme.done, 0.14), fg: theme.done };
}

const WorkingTreeRowView = memo(function WorkingTreeRowView(props: Rows["workingTree"]) {
  const theme = useTheme();
  const m = useMessages();
  const handlers = useContext(RowHandlersContext);
  const { summary, branch } = props;
  const parts: string[] = [];
  if (summary.stagedCount > 0) parts.push(m(msg`${{ count: summary.stagedCount }} staged`));
  if (summary.unstagedCount > 0) parts.push(m(msg`${{ count: summary.unstagedCount }} modified`));
  if (summary.untrackedCount > 0)
    parts.push(m(msg`${{ count: summary.untrackedCount }} untracked`));

  return (
    <Pressable
      onPress={() => handlers?.current.openWorkingTree()}
      layout={{ flexDirection: "row", paddingRight: 16, minHeight: 58 }}
      style={{
        background: props.selected ? theme.splitSelection : theme.screenClear,
      }}
    >
      <GitGraphLaneGraph
        row={props.row}
        maxLanes={props.maxLanes}
        surfaceColor={props.selected ? theme.splitSelection : props.surfaceColor}
      />
      <View
        layout={{
          flex: 1,
          paddingTop: 10,
          paddingBottom: 10,
          gap: 3,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            fontSize={15}
            fontWeight="semibold"
            color={theme.warning}
            numberOfLines={1}
            layout={{ flex: 1 }}
          >
            {m(msg("Uncommitted changes"))}
          </Text>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {summary.insertions > 0 ? (
              <Text fontSize={11} fontWeight="semibold" color={theme.done}>
                {`+${summary.insertions}`}
              </Text>
            ) : null}
            {summary.deletions > 0 ? (
              <Text fontSize={11} fontWeight="semibold" color={theme.danger}>
                {`-${summary.deletions}`}
              </Text>
            ) : null}
          </View>
        </View>
        <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
          {[
            branch ?? m(msg("Detached HEAD")),
            m(
              msg`${plural({ count: summary.totalCount }, { one: part`${{ count: summary.totalCount }} file`, other: part`${{ count: summary.totalCount }} files` })}`,
            ),
            ...parts,
          ].join(" · ")}
        </Text>
        <View
          layout={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 1 }}
          style={{ background: theme.separator }}
        />
      </View>
    </Pressable>
  );
});

const CommitRowView = memo(function CommitRowView(props: Rows["commit"]) {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const m = useMessages();
  const handlers = useContext(RowHandlersContext);
  const commit = props.row.commit;
  if (commit === null) return null;

  const visibleRefs = commit.refs.slice(0, 3);
  const hiddenRefCount = Math.max(0, commit.refs.length - visibleRefs.length);
  const visibleThreads = props.threads.slice(0, 2);
  const hiddenThreadCount = Math.max(0, props.threads.length - visibleThreads.length);
  const hasBadges = visibleRefs.length > 0 || visibleThreads.length > 0;

  return (
    <Pressable
      onPress={() => handlers?.current.openCommit(props.row)}
      layout={{ flexDirection: "row", paddingRight: 16, minHeight: 56 }}
      style={{
        background: props.selected ? theme.splitSelection : theme.screenClear,
      }}
    >
      <GitGraphLaneGraph
        row={props.row}
        maxLanes={props.maxLanes}
        surfaceColor={props.selected ? theme.splitSelection : props.surfaceColor}
      />
      <View layout={{ flex: 1, paddingTop: 10, paddingBottom: 10, gap: 4 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            fontSize={15}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={2}
            layout={{ flex: 1 }}
          >
            {commit.subject || m(msg("(no commit message)"))}
          </Text>
          <Text font={typography.monoFont} fontSize={11} color={theme.tertiary} numberOfLines={1}>
            {commit.shortSha}
          </Text>
        </View>
        {hasBadges ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
            {visibleRefs.map((ref) => {
              const colors = refBadgeColors(theme, ref);
              return (
                <View
                  key={ref.fullName}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 3,
                    maxWidth: 160,
                    paddingLeft: 6,
                    paddingRight: 6,
                    paddingTop: 2,
                    paddingBottom: 2,
                  }}
                  style={{ background: colors.bg, cornerRadius: 6 }}
                >
                  <Icon
                    name={ref.kind === "tag" ? "tag" : "arrow.triangle.branch"}
                    size={10}
                    color={colors.fg}
                  />
                  <Text
                    fontSize={11}
                    fontWeight="semibold"
                    color={colors.fg}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    layout={{ flexShrink: 1 }}
                  >
                    {ref.name}
                  </Text>
                </View>
              );
            })}
            {hiddenRefCount > 0 ? (
              <Text fontSize={11} color={theme.tertiary}>
                {`+${hiddenRefCount}`}
              </Text>
            ) : null}
            {visibleThreads.map((thread) => (
              <Pressable
                key={thread.threadId}
                onPress={() => handlers?.current.openThread(thread.threadId)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  maxWidth: 150,
                  paddingLeft: 6,
                  paddingRight: 6,
                  paddingTop: 2,
                  paddingBottom: 2,
                }}
                style={{
                  background: colorWithAlpha(theme.working, 0.14),
                  cornerRadius: 6,
                }}
              >
                <Icon name="text.bubble" size={10} color={theme.working} />
                <Text
                  fontSize={11}
                  fontWeight="medium"
                  color={theme.working}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  layout={{ flexShrink: 1 }}
                >
                  {thread.title}
                </Text>
              </Pressable>
            ))}
            {hiddenThreadCount > 0 ? (
              <Text fontSize={11} color={theme.working}>
                {`+${hiddenThreadCount}`}
              </Text>
            ) : null}
          </View>
        ) : null}
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            fontSize={12}
            color={theme.secondary}
            numberOfLines={1}
            ellipsizeMode="tail"
            layout={{ flexShrink: 1 }}
          >
            {commit.authorName}
          </Text>
          <Text fontSize={12} color={theme.tertiary}>
            {"·"}
          </Text>
          <RelativeTimeText timestamp={commit.authorDate} fontSize={12} color={theme.tertiary} />
        </View>
        <View
          layout={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 1 }}
          style={{ background: theme.separator }}
        />
      </View>
    </Pressable>
  );
});

function MoreRowView(props: Rows["more"]) {
  const handlers = useContext(RowHandlersContext);
  return (
    <ForgeListMoreRow
      loading={props.loading}
      error={props.failure}
      onLoadMore={() => handlers?.current.loadMore()}
      onRetry={() => handlers?.current.loadMore()}
    />
  );
}

const renderers: ListRenderers<Rows> = {
  filters: ({ item }) => item.data.node,
  workingTree: ({ item }) => <WorkingTreeRowView {...item.data} />,
  commit: ({ item }) => <CommitRowView {...item.data} />,
  skeleton: ({ item }) => <ForgeListRowSkeleton index={item.data.index} />,
  message: ({ item }) => (
    <ListMessage
      icon={item.data.icon}
      title={item.data.title}
      {...(item.data.detail === undefined ? {} : { detail: item.data.detail })}
      {...(item.data.actionLabel === undefined ? {} : { actionLabel: item.data.actionLabel })}
      {...(item.data.onAction === undefined ? {} : { onAction: item.data.onAction })}
    />
  ),
  more: ({ item }) => <MoreRowView loading={item.data.loading} failure={item.data.failure} />,
};

/** Main Git Graph screen: project & worktree pickers, filters, swimlane commit graph, and pagination. */
export function GitGraphScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const splitExpanded = useIsSplitExpanded();
  const inSidebar = splitRole === "sidebar" && splitExpanded;
  const surfaceColor = inSidebar ? theme.drawer : theme.screen;
  const insets = useSafeArea("left", "right");
  const listBottomPadding = useListBottomPadding(24);

  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const allThreads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const lastThreadProject = useAtomValue(preferencesAtom, (prefs) => prefs.lastThreadProject);
  const activeRoute = useAtomValue(activeNavigationRouteAtom);
  const activeThread = useAtomValue(
    activeRoute.threadRef
      ? environmentThreadShells.threadShellAtom(activeRoute.threadRef)
      : NO_THREAD,
  );
  const refreshRevision = useAtomValue(gitGraphRefreshRevisionAtom);

  const environments = useMemo(() => {
    const ordered: Array<{
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly connected: boolean;
    }> = [];
    for (const [environmentId, entry] of catalog.entries) {
      const presentation = presentations.get(environmentId);
      ordered.push({
        environmentId,
        label: entry.target.label,
        connected: presentation?.connection.phase === "connected",
      });
    }
    return ordered;
  }, [catalog.entries, presentations]);

  const projectOptions = useMemo(
    () => buildGitGraphProjectOptions({ environments, projects }),
    [environments, projects],
  );

  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const activeProject =
    activeThread !== null
      ? { environmentId: activeThread.environmentId, projectId: activeThread.projectId }
      : null;

  const selectedProject = useMemo(
    () =>
      resolveGitGraphProject({
        options: projectOptions,
        selectedKey: selectedProjectKey,
        activeProject,
        lastProject: lastThreadProject,
      }),
    [activeProject, lastThreadProject, projectOptions, selectedProjectKey],
  );

  const [selectedWorktreePath, setSelectedWorktreePath] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [refFilter, setRefFilter] = useState<string | null>(null);
  const [includeRemotes, setIncludeRemotes] = useState(true);
  const [includeTags, setIncludeTags] = useState(true);
  const [skips, setSkips] = useState<ReadonlyArray<number>>([0]);
  const [refreshing, setRefreshing] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [worktreeTreeExpanded, setWorktreeTreeExpanded] = useState(false);
  const [retainedFirstPage, setRetainedFirstPage] = useState<{
    readonly projectKey: string;
    readonly data: GitGraphLogResult;
  } | null>(null);

  const activeCwd = selectedWorktreePath ?? selectedProject?.workspaceRoot ?? null;
  const activeEnvironmentId = selectedProject?.environmentId ?? null;
  const canWrite = useEnvironmentScope(activeEnvironmentId, AuthSourceControlWriteScope);

  const pageAtoms = useMemo(() => {
    if (activeEnvironmentId === null || activeCwd === null) return [];
    const trimmedSearch = searchQuery.trim();
    return skips.map((skip) =>
      gitGraphEnvironment.log({
        environmentId: activeEnvironmentId,
        input: {
          cwd: activeCwd,
          limit: GIT_GRAPH_PAGE_SIZE,
          skip,
          includeRemotes,
          includeTags,
          ...(refFilter ? { refFilter } : {}),
          ...(trimmedSearch.length > 0 ? { search: trimmedSearch } : {}),
        },
      }),
    );
  }, [activeCwd, activeEnvironmentId, includeRemotes, includeTags, refFilter, searchQuery, skips]);

  const pagesAtom = useMemo(
    () =>
      pageAtoms.length === 0
        ? NO_PAGES
        : Atom.make((get) => pageAtoms.map((pageAtom) => get(pageAtom))),
    [pageAtoms],
  );

  const pageResults = useAtomValue(pagesAtom);

  // Refresh loaded pages when a detail screen performs a branch mutation (checkout/create).
  const lastSeenRevision = useRef(refreshRevision);
  useEffect(() => {
    if (refreshRevision === lastSeenRevision.current) return;
    lastSeenRevision.current = refreshRevision;
    for (const pageAtom of pageAtoms) {
      appAtomRegistry.refresh(pageAtom);
    }
  }, [pageAtoms, refreshRevision]);

  const loadedPages = useMemo(
    () =>
      pageResults.flatMap((result) => {
        const value = AsyncResult.getOrElse(result, () => null);
        return value === null ? [] : [value];
      }),
    [pageResults],
  );

  const firstPageResult = pageResults[0] ?? null;
  const liveFirstPage = loadedPages[0] ?? null;
  const activeProjectKey = selectedProject?.key ?? null;
  if (
    activeProjectKey !== null &&
    liveFirstPage !== null &&
    (retainedFirstPage?.projectKey !== activeProjectKey || retainedFirstPage.data !== liveFirstPage)
  ) {
    setRetainedFirstPage({ projectKey: activeProjectKey, data: liveFirstPage });
  }
  const firstPage =
    liveFirstPage ??
    (activeProjectKey !== null && retainedFirstPage?.projectKey === activeProjectKey
      ? retainedFirstPage.data
      : null);
  const lastPage = loadedPages.at(-1) ?? firstPage;
  const lastPageResult = pageResults.at(-1) ?? null;

  const loadingFirst =
    selectedProject !== null &&
    firstPage === null &&
    (firstPageResult === null || firstPageResult._tag === "Initial" || firstPageResult.waiting);
  const firstError =
    firstPage === null && firstPageResult?._tag === "Failure"
      ? formatQueryError(firstPageResult.cause, m)
      : null;
  const loadingMore = skips.length > 1 && lastPageResult?.waiting === true;
  const moreError =
    skips.length > 1 && lastPageResult?._tag === "Failure"
      ? formatQueryError(lastPageResult.cause, m)
      : null;

  const commits = useMemo(
    () =>
      loadedPages.length > 0
        ? mergeGitGraphCommits(loadedPages)
        : firstPage !== null
          ? firstPage.commits
          : [],
    [firstPage, loadedPages],
  );
  const worktrees: ReadonlyArray<GitGraphWorktree> = firstPage?.worktrees ?? [];
  const refs: ReadonlyArray<GitGraphRef> = firstPage?.refs ?? [];
  const workingTreeSummary = firstPage?.workingTreeSummary ?? null;
  const isRepo = firstPage?.isRepo ?? true;
  const hasRemotes = firstPage?.hasRemotes ?? false;
  const showWorkingTreeRow =
    isRepo &&
    searchQuery.trim().length === 0 &&
    refFilter === null &&
    workingTreeSummary !== null &&
    workingTreeSummary.totalCount > 0;

  const layout = useMemo(
    () =>
      computeGitGraphLayout({
        commits,
        headSha: firstPage?.headSha ?? null,
        showWorkingTreeRow,
      }),
    [commits, firstPage?.headSha, showWorkingTreeRow],
  );

  const threadsByCommit = useMemo(() => {
    if (selectedProject === null || !isRepo) {
      return new Map<string, ReadonlyArray<GitGraphThreadBadge>>();
    }
    const projectThreads = allThreads
      .filter(
        (thread) =>
          thread.environmentId === selectedProject.environmentId &&
          thread.projectId === selectedProject.projectId &&
          thread.archivedAt == null,
      )
      .map((thread) => ({
        id: thread.id,
        title: thread.title || m(msg("Untitled thread")),
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      }));
    return matchThreadsToCommits({
      refs,
      worktrees,
      threads: projectThreads,
    });
  }, [allThreads, isRepo, m, refs, selectedProject, worktrees]);

  const branchOptions = useMemo(
    () => buildBranchFilterOptions({ refs, includeRemotes }),
    [includeRemotes, refs],
  );

  const selectProject = (key: string) => {
    setSelectedProjectKey(key);
    setSelectedWorktreePath(null);
    setRefFilter(null);
    setSkips([0]);
  };

  const selectWorktree = (path: string) => {
    setSelectedWorktreePath(path);
    setRefFilter(null);
    setSkips([0]);
  };

  const resetFilters = () => {
    setSearchQuery("");
    setRefFilter(null);
    setIncludeRemotes(true);
    setIncludeTags(true);
    setSkips([0]);
  };

  const refresh = () => {
    const headAtom = pageAtoms[0];
    if (!headAtom) return;
    setRefreshing(true);
    setSkips([0]);
    appAtomRegistry.refresh(headAtom);
    setTimeout(() => setRefreshing(false), 350);
  };

  const handleFetch = async () => {
    if (
      activeEnvironmentId === null ||
      activeCwd === null ||
      !canWrite ||
      !hasRemotes ||
      fetching
    ) {
      return;
    }
    setFetching(true);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      gitGraphEnvironment.fetch,
      { environmentId: activeEnvironmentId, input: { cwd: activeCwd } },
      { reportFailure: false },
    );
    setFetching(false);
    const failure = gitGraphCommandError(outcome, m);
    if (failure !== null) {
      alert(m(msg("Fetch failed")), failure.message);
      return;
    }
    bumpGitGraphRefresh();
    const headAtom = pageAtoms[0];
    if (headAtom) {
      setSkips([0]);
      appAtomRegistry.refresh(headAtom);
    }
    showToast({
      message: m(msg("Fetched remote updates")),
      actionTitle: "",
      onAction: () => {},
      onDismiss: () => {},
    });
    setTimeout(() => hideToast(), 2_200);
  };

  const handleCreateWorktree = async () => {
    if (activeEnvironmentId === null || selectedProject === null || !canWrite) return;
    const baseRef = firstPage?.currentBranch ?? firstPage?.headSha;
    if (!baseRef) return;
    const entered = await prompt({
      title: m(msg("Create worktree")),
      message: m(msg`New branch name starting from ${{ target: baseRef }}`),
      placeholder: "feat/my-worktree",
      initialValue: "",
      confirmText: m(msg("Create")),
    });
    const branchName = entered?.trim() ?? "";
    if (!branchName) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      vcsEnvironment.createWorktree,
      {
        environmentId: activeEnvironmentId,
        input: {
          cwd: selectedProject.workspaceRoot,
          refName: baseRef,
          newRefName: branchName,
          path: null,
        },
      },
      { reportFailure: false },
    );
    const failure = gitGraphCommandError(outcome, m);
    if (failure !== null) {
      alert(m(msg("Could not create worktree")), failure.message);
      return;
    }
    if (outcome._tag === "Success") {
      setSelectedWorktreePath(outcome.value.worktree.path);
    }
    bumpGitGraphRefresh();
    const headAtom = pageAtoms[0];
    if (headAtom) {
      setSkips([0]);
      appAtomRegistry.refresh(headAtom);
    }
    showToast({
      message: m(msg`Created worktree ${{ branch: branchName }}`),
      actionTitle: "",
      onAction: () => {},
      onDismiss: () => {},
    });
    setTimeout(() => hideToast(), 2_200);
  };

  const handleRemoveWorktree = async (worktree: GitGraphWorktree) => {
    if (activeEnvironmentId === null || selectedProject === null || !canWrite) return;
    const confirmed = await confirm({
      title: m(msg("Remove worktree")),
      message: m(
        msg`Remove linked worktree ${{ name: worktreeDisplayLabel(worktree, m) }} from disk? The Git branch itself is preserved.`,
      ),
      confirmText: m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      vcsEnvironment.removeWorktree,
      {
        environmentId: activeEnvironmentId,
        input: {
          cwd: selectedProject.workspaceRoot,
          path: worktree.path,
          force: false,
        },
      },
      { reportFailure: false },
    );
    const failure = gitGraphCommandError(outcome, m);
    if (failure !== null) {
      alert(m(msg("Could not remove worktree")), failure.message);
      return;
    }
    setSelectedWorktreePath(null);
    bumpGitGraphRefresh();
    const headAtom = pageAtoms[0];
    if (headAtom) {
      setSkips([0]);
      appAtomRegistry.refresh(headAtom);
    }
    showToast({
      message: m(msg("Removed worktree")),
      actionTitle: "",
      onAction: () => {},
      onDismiss: () => {},
    });
    setTimeout(() => hideToast(), 2_200);
  };

  const hasMore = lastPage?.hasMore === true && lastPage.nextSkip !== null;
  const nextSkip = lastPage?.nextSkip ?? null;

  const handlersRef = useRef<GitGraphRowHandlers>({
    openCommit: () => {},
    openWorkingTree: () => {},
    openThread: () => {},
    loadMore: () => {},
  });
  useLayoutEffect(() => {
    handlersRef.current = {
      openCommit: (row) => {
        if (selectedProject === null || activeCwd === null || row.commit === null) return;
        const matchingWorktreePaths = worktrees
          .filter((wt) => wt.headSha === row.commit!.sha)
          .map((wt) => wt.path);
        selectSplitDetail<DetailRoutes, "GitGraphCommitDetail">(
          navigation,
          splitRole,
          "GitGraphCommitDetail",
          {
            environmentId: selectedProject.environmentId,
            projectId: selectedProject.projectId,
            projectTitle: selectedProject.title,
            cwd: activeCwd,
            sha: row.commit.sha,
            shortSha: row.commit.shortSha,
            subject: row.commit.subject,
            ...(matchingWorktreePaths.length > 0 ? { worktreePaths: matchingWorktreePaths } : {}),
          },
        );
      },
      openWorkingTree: () => {
        if (selectedProject === null || activeCwd === null) return;
        selectSplitDetail<DetailRoutes, "GitGraphWorkingTreeDetail">(
          navigation,
          splitRole,
          "GitGraphWorkingTreeDetail",
          {
            environmentId: selectedProject.environmentId,
            projectId: selectedProject.projectId,
            projectTitle: selectedProject.title,
            cwd: activeCwd,
          },
        );
      },
      openThread: (threadId) => {
        if (selectedProject === null) return;
        openAppLink({
          kind: "thread",
          environmentId: selectedProject.environmentId,
          threadId,
        });
      },
      loadMore: () => {
        if (loadingMore || nextSkip === null) return;
        setSkips((current) => (current.includes(nextSkip) ? current : [...current, nextSkip]));
      },
    };
  });

  const selectedSplitDetail = useSelectedSplitDetail("GitGraphTab");
  const selectedCommitSha =
    splitRole === "sidebar" &&
    selectedSplitDetail?.name === "GitGraphCommitDetail" &&
    typeof selectedSplitDetail.params.sha === "string"
      ? selectedSplitDetail.params.sha
      : null;
  const selectedWorkingTree =
    splitRole === "sidebar" && selectedSplitDetail?.name === "GitGraphWorkingTreeDetail";

  const activeWorktree = worktrees.find((wt) => wt.path === activeCwd) ?? worktrees[0] ?? null;

  const filtersNode = (
    <View layout={{ flexDirection: "column" }}>
      <ChipRow>
        {projectOptions.length > 0 ? (
          <FilterMenuChip
            key="project"
            label={selectedProject?.title ?? m(msg({ context: "filter menu" })`Project`)}
            active={selectedProject !== null}
            accessibilityTitle={m(msg("Choose project"))}
            items={projectOptions.map((option) => ({
              id: option.key,
              title: option.title,
              group: option.environmentLabel,
              on: option.key === selectedProject?.key,
            }))}
            onSelect={selectProject}
          />
        ) : null}
        {isRepo && worktrees.length > 0 ? (
          <FilterMenuChip
            key="worktree"
            label={activeWorktree ? worktreeDisplayLabel(activeWorktree, m) : m(msg("Worktree"))}
            active={selectedWorktreePath !== null}
            accessibilityTitle={m(msg("Choose worktree"))}
            items={[
              ...worktrees.map((wt) => ({
                id: wt.path,
                title: worktreeDisplayLabel(wt, m),
                group: m(msg("Worktrees")),
                on: wt.path === (activeWorktree?.path ?? activeCwd),
              })),
              ...(canWrite
                ? [
                    {
                      id: "__create_worktree__",
                      title: m(msg("Create worktree…")),
                      group: m(msg("Actions")),
                      on: false,
                    },
                  ]
                : []),
              ...(canWrite &&
              activeWorktree &&
              !activeWorktree.isMain &&
              selectedProject &&
              activeWorktree.path !== selectedProject.workspaceRoot
                ? [
                    {
                      id: "__remove_worktree__",
                      title: m(msg("Remove current worktree")),
                      group: m(msg("Actions")),
                      on: false,
                    },
                  ]
                : []),
            ]}
            onSelect={(actionId) => {
              if (actionId === "__create_worktree__") {
                void handleCreateWorktree();
                return;
              }
              if (actionId === "__remove_worktree__" && activeWorktree) {
                void handleRemoveWorktree(activeWorktree);
                return;
              }
              selectWorktree(actionId);
            }}
          />
        ) : null}
        {isRepo && selectedProject !== null ? (
          <FilterMenuChip
            key="branch"
            label={refFilter ?? m(msg("All branches"))}
            active={refFilter !== null}
            accessibilityTitle={m(msg("Filter by branch"))}
            items={[
              {
                id: "__all__",
                title: m(msg("All branches")),
                group: m(msg("Branches")),
                on: refFilter === null,
              },
              ...branchOptions.map((option) => ({
                id: option.refName,
                title: option.label,
                group: option.isRemote ? m(msg("Remotes")) : m(msg("Local branches")),
                on: refFilter === option.refName,
              })),
            ]}
            onSelect={(id) => {
              setRefFilter(id === "__all__" ? null : id);
              setSkips([0]);
            }}
          />
        ) : null}
        {isRepo && selectedProject !== null ? (
          <ButtonChip
            key="remotes"
            chip={{
              id: "remotes",
              label: m(msg("Remotes")),
              icon: "globe",
              active: includeRemotes,
              onPress: () => {
                setIncludeRemotes((current) => !current);
                setSkips([0]);
              },
            }}
          />
        ) : null}
        {isRepo && selectedProject !== null ? (
          <ButtonChip
            key="tags"
            chip={{
              id: "tags",
              label: m(msg("Tags")),
              icon: "tag",
              active: includeTags,
              onPress: () => {
                setIncludeTags((current) => !current);
                setSkips([0]);
              },
            }}
          />
        ) : null}
        {isRepo && selectedProject !== null && hasRemotes && canWrite ? (
          <ButtonChip
            key="fetch"
            chip={{
              id: "fetch",
              label: fetching ? m(msg("Fetching…")) : m(msg("Fetch")),
              icon: "arrow.down.circle",
              active: fetching,
              onPress: () => void handleFetch(),
            }}
          />
        ) : null}
      </ChipRow>
      {isRepo && selectedProject !== null && worktrees.length > 0 ? (
        <View
          layout={{
            flexDirection: "column",
            marginHorizontal: 14,
            marginBottom: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            gap: 6,
            borderWidth: 1,
          }}
          style={{
            background: theme.card,
            cornerRadius: 10,
            borderColor: theme.separator,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Pressable
              onPress={() => setWorktreeTreeExpanded((open) => !open)}
              layout={{ flexDirection: "row", alignItems: "center", gap: 6, flexGrow: 1 }}
            >
              <Icon
                name={worktreeTreeExpanded ? "chevron.down" : "chevron.right"}
                size={12}
                color={theme.secondary}
              />
              <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                {m(msg`Worktrees (${{ count: worktrees.length }})`)}
              </Text>
            </Pressable>
            {canWrite ? (
              <Pressable
                onPress={() => void handleCreateWorktree()}
                layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
              >
                <Icon name="plus" size={13} color={theme.secondary} />
              </Pressable>
            ) : null}
          </View>
          {worktreeTreeExpanded ? (
            <View layout={{ flexDirection: "column", gap: 4 }}>
              {worktrees.map((wt) => {
                const isActive = wt.path === (activeWorktree?.path ?? activeCwd);
                const removable =
                  canWrite && !wt.isMain && wt.path !== selectedProject.workspaceRoot;
                return (
                  <View
                    key={wt.path}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 5,
                      marginLeft: wt.isMain ? 0 : 12,
                    }}
                    style={{
                      background: isActive ? colorWithAlpha(theme.working, 0.12) : "transparent",
                      cornerRadius: 8,
                    }}
                  >
                    {wt.isMain ? null : (
                      <View
                        layout={{ width: 1, alignSelf: "stretch" }}
                        style={{ background: theme.separator }}
                      />
                    )}
                    <Pressable
                      onPress={() => selectWorktree(wt.path)}
                      layout={{ flexDirection: "column", flexGrow: 1, flexShrink: 1, gap: 1 }}
                    >
                      <Text
                        fontSize={12}
                        fontWeight={isActive ? "semibold" : "medium"}
                        color={isActive ? theme.working : theme.foreground}
                        numberOfLines={1}
                        ellipsizeMode="tail"
                      >
                        {worktreeDisplayLabel(wt, m)}
                      </Text>
                      <Text
                        fontSize={10}
                        color={theme.tertiary}
                        numberOfLines={1}
                        ellipsizeMode="tail"
                      >
                        {wt.path}
                      </Text>
                    </Pressable>
                    {removable ? (
                      <Pressable
                        onPress={() => void handleRemoveWorktree(wt)}
                        layout={{ paddingHorizontal: 4, paddingVertical: 4 }}
                      >
                        <Icon name="trash" size={13} color={theme.secondary} />
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  const [rows] = useState(
    () =>
      new ListDataSource<Rows>({
        isContentEqualByType: {
          commit: (left, right) =>
            left.data.selected === right.data.selected &&
            left.data.maxLanes === right.data.maxLanes &&
            left.data.surfaceColor === right.data.surfaceColor &&
            left.data.row.id === right.data.row.id &&
            left.data.row.lane === right.data.row.lane &&
            left.data.row.isHead === right.data.row.isHead &&
            left.data.row.commit?.refs.length === right.data.row.commit?.refs.length &&
            left.data.threads.length === right.data.threads.length,
          workingTree: (left, right) =>
            left.data.selected === right.data.selected &&
            left.data.maxLanes === right.data.maxLanes &&
            left.data.surfaceColor === right.data.surfaceColor &&
            left.data.summary.totalCount === right.data.summary.totalCount &&
            left.data.summary.insertions === right.data.summary.insertions &&
            left.data.summary.deletions === right.data.summary.deletions,
        },
      }),
  );

  useEffect(() => {
    const items: Array<
      | { readonly type: "filters"; readonly key: string; readonly data: Rows["filters"] }
      | { readonly type: "workingTree"; readonly key: string; readonly data: Rows["workingTree"] }
      | { readonly type: "commit"; readonly key: string; readonly data: Rows["commit"] }
      | { readonly type: "skeleton"; readonly key: string; readonly data: Rows["skeleton"] }
      | { readonly type: "message"; readonly key: string; readonly data: Rows["message"] }
      | { readonly type: "more"; readonly key: string; readonly data: Rows["more"] }
    > = [{ type: "filters", key: "filters", data: { node: filtersNode } }];

    if (selectedProject === null) {
      items.push({
        type: "message",
        key: "no-project",
        data: {
          icon: environments.length === 0 ? "desktopcomputer" : "folder",
          title:
            environments.length === 0
              ? m(msg("No environments connected"))
              : m(msg("No projects available")),
          detail:
            environments.length === 0
              ? m(msg("Connect an environment in Settings to view Git commit graphs."))
              : m(msg("Add a project to browse its Git history.")),
        },
      });
    } else if (!selectedProject.environmentConnected && firstPage === null && !loadingFirst) {
      items.push({
        type: "message",
        key: "offline",
        data: {
          icon: "wifi.slash",
          title: m(msg("Environment offline")),
          detail: m(
            msg`Reconnect to ${{ environment: selectedProject.environmentLabel }} to load Git history.`,
          ),
        },
      });
    } else if (loadingFirst) {
      items.push(...FORGE_LIST_SKELETON_ROWS);
    } else if (firstError !== null) {
      items.push({
        type: "message",
        key: "error",
        data: {
          icon: "exclamationmark.triangle",
          title: m(msg("Couldn't load Git graph")),
          detail: firstError,
          actionLabel: m(msg("Try again")),
          onAction: refresh,
        },
      });
    } else if (!isRepo) {
      items.push({
        type: "message",
        key: "not-repo",
        data: {
          icon: "folder",
          title: m(msg("Not a Git repository")),
          detail: m(
            msg`${{ path: activeCwd ?? selectedProject.workspaceRoot }} is not inside a Git repository.`,
          ),
        },
      });
    } else if (layout.rows.length === 0) {
      const filtered = searchQuery.trim().length > 0 || refFilter !== null;
      items.push({
        type: "message",
        key: "empty",
        data: {
          icon: "git.commit",
          title: filtered ? m(msg("No matching commits")) : m(msg("No commits yet")),
          detail: filtered
            ? m(msg("Try clearing your search or branch filter."))
            : m(msg("Commits in this repository will appear here.")),
          ...(filtered ? { actionLabel: m(msg("Clear filters")), onAction: resetFilters } : {}),
        },
      });
    } else {
      for (const row of layout.rows) {
        if (row.kind === "working-tree" && workingTreeSummary !== null) {
          items.push({
            type: "workingTree",
            key: "__working_tree__",
            data: {
              row,
              maxLanes: layout.maxLanes,
              summary: workingTreeSummary,
              branch: firstPage?.currentBranch ?? null,
              selected: selectedWorkingTree,
              surfaceColor,
            },
          });
        } else if (row.commit !== null) {
          items.push({
            type: "commit",
            key: row.commit.sha,
            data: {
              row,
              maxLanes: layout.maxLanes,
              threads: threadsByCommit.get(row.commit.sha) ?? [],
              selected: selectedCommitSha === row.commit.sha,
              surfaceColor,
            },
          });
        }
      }
      if (hasMore && nextSkip !== null) {
        items.push({
          type: "more",
          key: `more:${commits.length}:${moreError === null ? "" : "error"}`,
          data: { loading: loadingMore, failure: moreError },
        });
      }
    }

    rows.replaceData(items);
  });

  const subtitle =
    selectedProject !== null
      ? firstPage?.currentBranch
        ? `${selectedProject.title} · ${firstPage.currentBranch}`
        : selectedProject.title
      : undefined;

  return (
    <RowHandlersContext.Provider value={handlersRef}>
      <View layout={{ flex: 1 }} style={{ background: surfaceColor }}>
        <NavigationBar
          title={{
            text: m(msg("Git graph")),
            ...(subtitle === undefined ? {} : { subtitle }),
          }}
          railCompose
          search={{
            debounceMs: 300,
            placeholder: m(msg("Search commits")),
            onChange: (text) => {
              setSearchQuery(text);
              setSkips([0]);
            },
          }}
          actions={{
            items: [
              ...(isRepo && hasRemotes && canWrite
                ? [
                    {
                      id: "fetch",
                      title: fetching ? m(msg("Fetching…")) : m(msg("Fetch")),
                      systemImage: "arrow.down.circle",
                    },
                  ]
                : []),
              {
                id: "refresh",
                title: m(msg("Refresh")),
                systemImage: "arrow.clockwise",
              },
            ],
            onSelect: (id) => {
              if (id === "fetch") void handleFetch();
              else if (id === "refresh") refresh();
            },
          }}
        />
        <List
          dataSource={rows}
          renderers={renderers}
          estimatedItemSize={68}
          contentPadding={{
            left: insets.left,
            right: insets.right,
            top: 0,
            bottom: listBottomPadding,
          }}
          refreshControl={{ refreshing, onRefresh: refresh }}
          layout={{ flex: 1 }}
        />
      </View>
    </RowHandlersContext.Provider>
  );
}
