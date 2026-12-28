import {
  buildGitGraphLogRefFilterInput,
  computeGitGraphLayout,
  GIT_GRAPH_ALL_REFS_VALUE,
  matchThreadsToCommits,
  normalizeGitGraphRefFilterSelection,
  resolveGitGraphRefFilterState,
} from "@t3tools/client-runtime/git-graph-layout";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  GitGraphCommit,
  GitGraphLogInput,
  GitGraphLogResult,
  GitGraphWorktree,
} from "@t3tools/contracts/gitGraph";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { FolderGit2Icon, GitGraphIcon, Plug2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { resolveThreadActionProjectRef } from "../../lib/chatThreadActions";
import { subscribeDocumentReturn } from "../../lib/documentActivity";
import { cn } from "../../lib/utils";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { gitGraphEnvironment } from "../../state/gitGraph";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { vcsEnvironment } from "../../state/vcs";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { GitGraphCommitList, type GitGraphSelection } from "./GitGraphCommitList";
import { GitGraphDetailPane } from "./GitGraphDetailPane";
import { GitGraphHeader, type GitGraphProjectGroup } from "./GitGraphHeader";
import { GitGraphTreeSidebar } from "./GitGraphTreeSidebar";
import { CreateWorktreeDialog, RemoveWorktreeDialog } from "./GitGraphWorktreeDialogs";
import {
  clampSplitPercent,
  mergeGitGraphCommits,
  normalizePath,
  readGitGraphPreferences,
  resolveEffectiveCwd,
  resolveSelectedGitGraphProject,
  writeGitGraphPreferences,
  type GitGraphLayoutMode,
  type GitGraphSearch,
} from "./gitGraphPreferences";

const PAGE_LIMIT = 150;
const FILTER_DEBOUNCE_MS = 240;
const AUTO_REFRESH_DEBOUNCE_MS = 300;

interface ExtraPagesState {
  readonly baseKey: string;
  readonly commits: ReadonlyArray<GitGraphCommit>;
  readonly nextSkip: number | null;
  readonly hasMore: boolean;
}

export function GitGraphPage() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/git-graph" });

  const projects = useProjects();
  const { environments } = useEnvironments();
  const visibleThreads = useVisibleThreadShells();
  const { activeDraftThread, activeThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();

  const [savedPreferences, setSavedPreferences] = useState(readGitGraphPreferences);
  const [authorDraft, setAuthorDraft] = useState(search.author ?? "");
  const [searchDraft, setSearchDraft] = useState(search.search ?? "");
  const [syncedSearchAuthor, setSyncedSearchAuthor] = useState(search.author ?? "");
  const [syncedSearchText, setSyncedSearchText] = useState(search.search ?? "");

  if (syncedSearchAuthor !== (search.author ?? "")) {
    setSyncedSearchAuthor(search.author ?? "");
    setAuthorDraft(search.author ?? "");
  }
  if (syncedSearchText !== (search.search ?? "")) {
    setSyncedSearchText(search.search ?? "");
    setSearchDraft(search.search ?? "");
  }

  const [extraPages, setExtraPages] = useState<ExtraPagesState | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  const [createWorktreeTarget, setCreateWorktreeTarget] = useState<{
    readonly refName: string;
    readonly label: string;
  } | null>(null);
  const [isCreatingWorktree, setIsCreatingWorktree] = useState(false);
  const [removeWorktreeTarget, setRemoveWorktreeTarget] = useState<GitGraphWorktree | null>(null);
  const [isRemovingWorktree, setIsRemovingWorktree] = useState(false);
  const [retainedLog, setRetainedLog] = useState<{
    readonly projectKey: string;
    readonly data: GitGraphLogResult;
  } | null>(null);

  const activeProjectRef = resolveThreadActionProjectRef({
    activeDraftThread,
    activeThread: activeThread ?? undefined,
    defaultProjectRef,
    handleNewThread,
  });

  const selectedProject = resolveSelectedGitGraphProject({
    projects,
    search,
    activeProjectRef,
    defaultProjectRef,
    savedPreferences,
  });

  const selectedEnvironmentId = selectedProject?.environmentId ?? null;
  const selectedEnvironment =
    selectedEnvironmentId !== null
      ? (environments.find((env) => env.environmentId === selectedEnvironmentId) ?? null)
      : null;
  const isEnvironmentConnected = selectedEnvironment?.connection.phase === "connected";

  const environmentLabelById = new Map(
    environments.map((env) => [env.environmentId, env.label] as const),
  );
  const projectGroups: GitGraphProjectGroup[] = (() => {
    const grouped = new Map<EnvironmentId, EnvironmentProject[]>();
    const liveProjects = projects.filter((project) => project.archivedAt == null);
    for (const project of liveProjects) {
      const list = grouped.get(project.environmentId);
      if (list) list.push(project);
      else grouped.set(project.environmentId, [project]);
    }
    return [...grouped.entries()].map(([environmentId, groupProjects]) => ({
      environmentId,
      environmentLabel: environmentLabelById.get(environmentId) ?? environmentId,
      projects: groupProjects,
    }));
  })();

  const includeRemotes = search.includeRemotes ?? true;
  const includeTags = search.includeTags ?? true;

  const queryCwd = selectedProject !== null ? (search.cwd ?? selectedProject.workspaceRoot) : null;

  const baseLogInput: GitGraphLogInput | null =
    queryCwd !== null
      ? {
          cwd: queryCwd,
          limit: PAGE_LIMIT,
          skip: 0,
          includeRemotes,
          includeTags,
          ...buildGitGraphLogRefFilterInput(search.refFilter),
          ...(search.author ? { author: search.author } : {}),
          ...(search.search ? { search: search.search } : {}),
        }
      : null;

  const baseQueryKey =
    selectedEnvironmentId && baseLogInput
      ? JSON.stringify([selectedEnvironmentId, baseLogInput])
      : "";

  const logQuery = useEnvironmentQuery(
    selectedEnvironmentId && isEnvironmentConnected && baseLogInput
      ? gitGraphEnvironment.log({
          environmentId: selectedEnvironmentId,
          input: baseLogInput,
        })
      : null,
  );

  const runLogQuery = useAtomQueryRunner(gitGraphEnvironment.log, {
    reportFailure: false,
    refresh: true,
  });

  const runFetch = useAtomCommand(gitGraphEnvironment.fetch, {
    reportFailure: false,
  });

  const runCreateWorktree = useAtomCommand(vcsEnvironment.createWorktree, {
    reportFailure: false,
  });

  const runRemoveWorktree = useAtomCommand(vcsEnvironment.removeWorktree, {
    reportFailure: false,
  });

  const canFetch = useAtomValue(gitGraphEnvironment.fetch.permissionAtom(selectedEnvironmentId));
  const canCreateWorktree = useAtomValue(
    vcsEnvironment.createWorktree.permissionAtom(selectedEnvironmentId),
  );
  const canRemoveWorktree = useAtomValue(
    vcsEnvironment.removeWorktree.permissionAtom(selectedEnvironmentId),
  );

  const selectedProjectKey =
    selectedProject !== null ? `${selectedProject.environmentId}:${selectedProject.id}` : null;
  if (
    selectedProjectKey !== null &&
    logQuery.data != null &&
    (retainedLog?.projectKey !== selectedProjectKey || retainedLog.data !== logQuery.data)
  ) {
    setRetainedLog({ projectKey: selectedProjectKey, data: logQuery.data });
  }

  const logData =
    logQuery.data ??
    (selectedProjectKey !== null && retainedLog?.projectKey === selectedProjectKey
      ? retainedLog.data
      : null);
  const refFilterState = resolveGitGraphRefFilterState({
    selectedRefFilter: search.refFilter,
    refs: logData?.refs ?? [],
  });
  const worktrees = logData?.worktrees ?? [];
  const effectiveCwd = resolveEffectiveCwd(selectedProject, worktrees, search.cwd);

  const vcsStatusQuery = useEnvironmentQuery(
    selectedEnvironmentId && isEnvironmentConnected && effectiveCwd
      ? vcsEnvironment.status({
          environmentId: selectedEnvironmentId,
          input: { cwd: effectiveCwd },
        })
      : null,
  );

  const activeExtra = extraPages?.baseKey === baseQueryKey ? extraPages : null;
  const allCommits = mergeGitGraphCommits(logData?.commits ?? [], activeExtra?.commits ?? []);
  const hasMore = activeExtra ? activeExtra.hasMore : (logData?.hasMore ?? false);
  const nextSkip = activeExtra ? activeExtra.nextSkip : (logData?.nextSkip ?? null);

  const workingTreeSummary = logData?.workingTreeSummary ?? null;
  const showWorkingTreeRow = (workingTreeSummary?.totalCount ?? 0) > 0;

  const layout = computeGitGraphLayout({
    commits: allCommits,
    headSha: logData?.headSha ?? null,
    showWorkingTreeRow,
  });

  const projectThreads =
    selectedProject !== null
      ? visibleThreads
          .filter(
            (thread) =>
              thread.environmentId === selectedProject.environmentId &&
              thread.projectId === selectedProject.id,
          )
          .map((thread) => ({
            id: thread.id,
            title: thread.title,
            branch: thread.branch,
            worktreePath: thread.worktreePath,
          }))
      : [];

  const threadsByCommit = matchThreadsToCommits({
    refs: logData?.refs ?? [],
    worktrees,
    threads: projectThreads,
  });

  const threadCountByWorktree = new Map<string, number>();
  for (const thread of projectThreads) {
    if (!thread.worktreePath) continue;
    const key = normalizePath(thread.worktreePath);
    threadCountByWorktree.set(key, (threadCountByWorktree.get(key) ?? 0) + 1);
  }

  const selection: GitGraphSelection = search.commit
    ? { kind: "commit", sha: search.commit }
    : search.workingTree
      ? { kind: "working-tree" }
      : null;

  const layoutMode: GitGraphLayoutMode = savedPreferences.layoutMode;

  const updateSearch = (patch: Partial<GitGraphSearch>) => {
    void navigate({
      to: "/git-graph",
      search: {
        ...search,
        ...patch,
      },
      replace: true,
    });
  };

  // Debounce free-text filter inputs into URL search params.
  const applyTextFilters = useEffectEvent((nextAuthor: string, nextSearch: string) => {
    const trimmedAuthor = nextAuthor.trim() || undefined;
    const trimmedSearch = nextSearch.trim() || undefined;
    if (trimmedAuthor === search.author && trimmedSearch === search.search) return;
    updateSearch({
      author: trimmedAuthor,
      search: trimmedSearch,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces author/search text inputs into the route query without firing a git log RPC on every keystroke
  useEffect(() => {
    const timer = window.setTimeout(() => {
      applyTextFilters(authorDraft, searchDraft);
    }, FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [authorDraft, searchDraft]);

  const refreshTimerRef = useRef<number | null>(null);
  const triggerRefresh = useEffectEvent(() => {
    setExtraPages(null);
    logQuery.refresh();
  });

  const scheduleDebouncedRefresh = useEffectEvent(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      triggerRefresh();
    }, AUTO_REFRESH_DEBOUNCE_MS);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the commit graph when the user returns focus to the window
  useEffect(() => {
    if (!selectedEnvironmentId || !isEnvironmentConnected || !effectiveCwd) return;
    const unsubscribe = subscribeDocumentReturn(() => {
      scheduleDebouncedRefresh();
    });
    return () => {
      unsubscribe();
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [effectiveCwd, isEnvironmentConnected, selectedEnvironmentId]);

  const vcsStatusSignature = vcsStatusQuery.data
    ? [
        vcsStatusQuery.data.headSha ?? "",
        vcsStatusQuery.data.refName ?? "",
        vcsStatusQuery.data.hasWorkingTreeChanges ? "1" : "0",
        vcsStatusQuery.data.aheadCount,
        vcsStatusQuery.data.behindCount,
      ].join(":")
    : null;
  const lastVcsSignatureRef = useRef<{ readonly key: string; readonly signature: string } | null>(
    null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the commit graph when the checkout's live VCS status changes
  useEffect(() => {
    if (!vcsStatusSignature || !selectedEnvironmentId || !effectiveCwd) return;
    const key = `${selectedEnvironmentId}:${effectiveCwd}`;
    const previous = lastVcsSignatureRef.current;
    lastVcsSignatureRef.current = { key, signature: vcsStatusSignature };
    if (previous && previous.key === key && previous.signature !== vcsStatusSignature) {
      scheduleDebouncedRefresh();
    }
  }, [effectiveCwd, selectedEnvironmentId, vcsStatusSignature]);

  const handleSelectProject = (
    environmentId: EnvironmentId,
    projectId: EnvironmentProject["id"],
  ) => {
    const nextPrefs = writeGitGraphPreferences({ environmentId, projectId });
    setSavedPreferences(nextPrefs);
    setExtraPages(null);
    updateSearch({
      environmentId,
      projectId,
      cwd: undefined,
      refFilter: undefined,
      commit: undefined,
      workingTree: undefined,
    });
  };

  const handleSelectWorktree = (cwd: string) => {
    setExtraPages(null);
    updateSearch({
      cwd,
      commit: undefined,
      workingTree: undefined,
    });
  };

  const handleLayoutModeChange = (nextMode: GitGraphLayoutMode) => {
    const nextPrefs = writeGitGraphPreferences({ layoutMode: nextMode });
    setSavedPreferences(nextPrefs);
  };

  const handleLoadMore = () => {
    if (!selectedEnvironmentId || !baseLogInput || !hasMore || nextSkip === null || isLoadingMore) {
      return;
    }
    const targetBaseKey = baseQueryKey;
    setIsLoadingMore(true);
    void runLogQuery({
      environmentId: selectedEnvironmentId,
      input: {
        ...baseLogInput,
        skip: nextSkip,
      },
    }).then((result) => {
      setIsLoadingMore(false);
      if (result._tag !== "Success") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt`Could not load more commits`,
            description: thrownErrorMessage(error, messages) ?? undefined,
          });
        }
        return;
      }
      setExtraPages((current) => {
        const previousCommits = current?.baseKey === targetBaseKey ? current.commits : [];
        return {
          baseKey: targetBaseKey,
          commits: mergeGitGraphCommits(previousCommits, result.value.commits),
          nextSkip: result.value.nextSkip,
          hasMore: result.value.hasMore,
        };
      });
    });
  };

  const handleFetch = () => {
    if (!selectedEnvironmentId || !effectiveCwd || !canFetch || isFetching) return;
    setIsFetching(true);
    void runFetch({
      environmentId: selectedEnvironmentId,
      input: { cwd: effectiveCwd },
    }).then((result) => {
      setIsFetching(false);
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: gt`Fetched latest refs`,
          timeout: 2000,
        });
        setExtraPages(null);
        logQuery.refresh();
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Fetch failed`,
        description: thrownErrorMessage(error, messages) ?? gt`Could not fetch from remote.`,
      });
    });
  };

  const hasActiveFilters =
    refFilterState.isCustomRefFilter ||
    authorDraft.trim().length > 0 ||
    searchDraft.trim().length > 0 ||
    !includeRemotes ||
    !includeTags;

  const handleCreateWorktreeSubmit = (branchName: string) => {
    if (
      !selectedEnvironmentId ||
      !selectedProject ||
      !createWorktreeTarget ||
      !canCreateWorktree ||
      isCreatingWorktree
    ) {
      return;
    }
    setIsCreatingWorktree(true);
    void runCreateWorktree({
      environmentId: selectedEnvironmentId,
      input: {
        cwd: selectedProject.workspaceRoot,
        refName: createWorktreeTarget.refName,
        newRefName: branchName,
        path: null,
      },
    }).then((result) => {
      setIsCreatingWorktree(false);
      if (result._tag === "Success") {
        setCreateWorktreeTarget(null);
        setExtraPages(null);
        toastManager.add({
          type: "success",
          title: gt`Created worktree ${{ branch: result.value.worktree.refName }}`,
        });
        updateSearch({
          cwd: result.value.worktree.path,
          commit: undefined,
          workingTree: undefined,
        });
        logQuery.refresh();
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not create worktree`,
        description: thrownErrorMessage(error, messages) ?? gt`Worktree creation failed.`,
      });
    });
  };

  const handleRemoveWorktreeConfirm = (force: boolean) => {
    if (
      !selectedEnvironmentId ||
      !selectedProject ||
      !removeWorktreeTarget ||
      !canRemoveWorktree ||
      isRemovingWorktree
    ) {
      return;
    }
    const targetPath = removeWorktreeTarget.path;
    setIsRemovingWorktree(true);
    void runRemoveWorktree({
      environmentId: selectedEnvironmentId,
      input: {
        cwd: selectedProject.workspaceRoot,
        path: targetPath,
        force,
      },
    }).then((result) => {
      setIsRemovingWorktree(false);
      if (result._tag === "Success") {
        setRemoveWorktreeTarget(null);
        setExtraPages(null);
        toastManager.add({
          type: "success",
          title: gt`Removed worktree`,
        });
        updateSearch({
          cwd: selectedProject.workspaceRoot,
          commit: undefined,
          workingTree: undefined,
        });
        logQuery.refresh();
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not remove worktree`,
        description: thrownErrorMessage(error, messages) ?? gt`Worktree removal failed.`,
      });
    });
  };

  const handleClearFilters = () => {
    setAuthorDraft("");
    setSearchDraft("");
    setExtraPages(null);
    updateSearch({
      refFilter: undefined,
      author: undefined,
      search: undefined,
      includeRemotes: undefined,
      includeTags: undefined,
    });
  };

  // Resizable split divider state using pointer capture.
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [draggingSplitPercent, setDraggingSplitPercent] = useState<number | null>(null);
  const splitPercent =
    draggingSplitPercent ??
    (layoutMode === "bottom"
      ? savedPreferences.bottomSplitPercent
      : savedPreferences.rightSplitPercent);

  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const container = splitContainerRef.current;
    if (!container) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = container.getBoundingClientRect();
    const computePercent = (clientX: number, clientY: number) => {
      if (layoutMode === "bottom") {
        return clampSplitPercent(((clientY - rect.top) / Math.max(1, rect.height)) * 100);
      }
      return clampSplitPercent(((clientX - rect.left) / Math.max(1, rect.width)) * 100);
    };
    setDraggingSplitPercent(computePercent(event.clientX, event.clientY));
  };

  const handleResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSplitPercent === null) return;
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const next =
      layoutMode === "bottom"
        ? clampSplitPercent(((event.clientY - rect.top) / Math.max(1, rect.height)) * 100)
        : clampSplitPercent(((event.clientX - rect.left) / Math.max(1, rect.width)) * 100);
    setDraggingSplitPercent(next);
  };

  const handleResizePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSplitPercent === null) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const finalPercent = draggingSplitPercent;
    setDraggingSplitPercent(null);
    const nextPrefs = writeGitGraphPreferences(
      layoutMode === "bottom"
        ? { bottomSplitPercent: finalPercent }
        : { rightSplitPercent: finalPercent },
    );
    setSavedPreferences(nextPrefs);
  };

  const isRepo = logData?.isRepo ?? true;
  const showFilters = selectedProject !== null && isEnvironmentConnected && isRepo;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
        <GitGraphHeader
          projectGroups={projectGroups}
          selectedProject={selectedProject}
          onSelectProject={handleSelectProject}
          worktrees={worktrees}
          effectiveCwd={effectiveCwd}
          onSelectWorktree={handleSelectWorktree}
          canCreateWorktree={canCreateWorktree}
          onCreateWorktree={() => {
            const baseRef = logData?.currentBranch ?? logData?.headSha;
            if (!baseRef) return;
            setCreateWorktreeTarget({
              refName: baseRef,
              label: logData?.currentBranch ?? baseRef.slice(0, 7),
            });
          }}
          canRemoveWorktree={canRemoveWorktree}
          onRemoveWorktree={(worktree) => setRemoveWorktreeTarget(worktree)}
          showTreeSidebar={savedPreferences.showTreeSidebar}
          onToggleTreeSidebar={() => {
            const nextPrefs = writeGitGraphPreferences({
              showTreeSidebar: !savedPreferences.showTreeSidebar,
            });
            setSavedPreferences(nextPrefs);
          }}
          refs={logData?.refs ?? []}
          refFilter={refFilterState.displayedRefFilter}
          onRefFilterChange={(refFilter) => {
            setExtraPages(null);
            updateSearch({
              refFilter: normalizeGitGraphRefFilterSelection(refFilter, refFilterState.defaultRef),
            });
          }}
          authorDraft={authorDraft}
          onAuthorDraftChange={setAuthorDraft}
          searchDraft={searchDraft}
          onSearchDraftChange={setSearchDraft}
          includeRemotes={includeRemotes}
          onIncludeRemotesChange={(next) => {
            setExtraPages(null);
            updateSearch({ includeRemotes: next ? undefined : false });
          }}
          includeTags={includeTags}
          onIncludeTagsChange={(next) => {
            setExtraPages(null);
            updateSearch({ includeTags: next ? undefined : false });
          }}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={handleClearFilters}
          isRefreshing={logQuery.isPending}
          onRefresh={() => {
            setExtraPages(null);
            logQuery.refresh();
          }}
          hasRemotes={logData?.hasRemotes ?? false}
          canFetch={canFetch}
          isFetching={isFetching}
          onFetch={handleFetch}
          hasSelection={selection !== null}
          layoutMode={layoutMode}
          onLayoutModeChange={handleLayoutModeChange}
          showFilters={showFilters}
        />

        {selectedProject === null ? (
          <Empty>
            <EmptyMedia variant="icon">
              <GitGraphIcon aria-hidden />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>No projects available</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Add a Git project first to inspect its commit graph and branches.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : !isEnvironmentConnected ? (
          <Empty>
            <EmptyMedia variant="icon">
              <Plug2Icon aria-hidden />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>Environment offline</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Reconnect to this project&apos;s environment to load its Git graph.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : logQuery.isPending && !logData ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner size="sm" aria-hidden />
            <T>Loading commit graph...</T>
          </div>
        ) : logQuery.error && !logData ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>Could not load Git graph</T>
              </EmptyTitle>
              <EmptyDescription>{logQuery.error}</EmptyDescription>
            </EmptyHeader>
            <Button variant="outline" size="sm" onClick={logQuery.refresh}>
              <T>Retry</T>
            </Button>
          </Empty>
        ) : logData && !logData.isRepo ? (
          <Empty>
            <EmptyMedia variant="icon">
              <FolderGit2Icon aria-hidden />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>Not a Git repository</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  The selected project folder does not contain a Git repository. Choose another
                  project to inspect its commit history.
                </T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {savedPreferences.showTreeSidebar &&
            worktrees.length > 0 &&
            !(selection !== null && layoutMode === "fullscreen") ? (
              <GitGraphTreeSidebar
                projectTitle={selectedProject.title}
                projectWorkspaceRoot={selectedProject.workspaceRoot}
                worktrees={worktrees}
                effectiveCwd={effectiveCwd}
                refs={logData?.refs ?? []}
                refFilter={refFilterState.displayedRefFilter}
                threadCountByWorktree={threadCountByWorktree}
                canCreateWorktree={canCreateWorktree}
                canRemoveWorktree={canRemoveWorktree}
                onSelectWorktree={handleSelectWorktree}
                onCreateWorktree={() => {
                  const baseRef = logData?.currentBranch ?? logData?.headSha;
                  if (!baseRef) return;
                  setCreateWorktreeTarget({
                    refName: baseRef,
                    label: logData?.currentBranch ?? baseRef.slice(0, 7),
                  });
                }}
                onRemoveWorktree={(worktree) => setRemoveWorktreeTarget(worktree)}
                onToggleRefFilter={(nextRef) => {
                  setExtraPages(null);
                  updateSearch({
                    refFilter: normalizeGitGraphRefFilterSelection(
                      nextRef ?? GIT_GRAPH_ALL_REFS_VALUE,
                      refFilterState.defaultRef,
                    ),
                  });
                }}
              />
            ) : null}

            <div
              ref={splitContainerRef}
              className={cn(
                "flex min-h-0 min-w-0 flex-1 overflow-hidden",
                layoutMode === "bottom" ? "flex-col" : "flex-row",
              )}
            >
              {!(selection !== null && layoutMode === "fullscreen") ? (
                <div
                  className="flex min-h-0 min-w-0 flex-col overflow-hidden"
                  style={
                    selection !== null
                      ? layoutMode === "bottom"
                        ? { height: `${splitPercent}%`, flexShrink: 0 }
                        : { width: `${splitPercent}%`, flexShrink: 0 }
                      : { flex: "1 1 0%" }
                  }
                >
                  {layout.rows.length === 0 ? (
                    <Empty>
                      <EmptyMedia variant="icon">
                        <GitGraphIcon aria-hidden />
                      </EmptyMedia>
                      <EmptyHeader>
                        <EmptyTitle>
                          <T>No commits found</T>
                        </EmptyTitle>
                        <EmptyDescription>
                          {hasActiveFilters ? (
                            <T>No commits match your current filters.</T>
                          ) : (
                            <T>This repository does not have any commits yet.</T>
                          )}
                        </EmptyDescription>
                      </EmptyHeader>
                      {hasActiveFilters ? (
                        <Button variant="outline" size="xs" onClick={handleClearFilters}>
                          <T>Clear filters</T>
                        </Button>
                      ) : null}
                    </Empty>
                  ) : (
                    <GitGraphCommitList
                      environmentId={selectedProject.environmentId}
                      layout={layout}
                      workingTreeSummary={workingTreeSummary}
                      threadsByCommit={threadsByCommit}
                      selection={selection}
                      onSelectWorkingTree={() =>
                        updateSearch({ workingTree: true, commit: undefined })
                      }
                      onSelectCommit={(sha) =>
                        updateSearch({ commit: sha, workingTree: undefined })
                      }
                      onOpenThread={(threadId) => {
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: {
                            environmentId: selectedProject.environmentId,
                            threadId,
                          },
                        });
                      }}
                      hasMore={hasMore}
                      isLoadingMore={isLoadingMore}
                      onLoadMore={handleLoadMore}
                    />
                  )}
                </div>
              ) : null}

              {selection !== null && layoutMode !== "fullscreen" ? (
                <div
                  role="separator"
                  aria-orientation={layoutMode === "bottom" ? "horizontal" : "vertical"}
                  aria-label={gt`Resize commit details pane`}
                  onPointerDown={handleResizePointerDown}
                  onPointerMove={handleResizePointerMove}
                  onPointerUp={handleResizePointerUp}
                  className={cn(
                    "shrink-0 bg-border/70 transition-colors hover:bg-primary/50 active:bg-primary",
                    layoutMode === "bottom"
                      ? "h-1 w-full cursor-row-resize"
                      : "h-full w-1 cursor-col-resize",
                  )}
                />
              ) : null}

              {selection !== null && effectiveCwd !== null ? (
                <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                  <GitGraphDetailPane
                    environmentId={selectedProject.environmentId}
                    project={selectedProject}
                    cwd={effectiveCwd}
                    currentBranch={logData?.currentBranch ?? null}
                    selection={selection}
                    threadsByCommit={threadsByCommit}
                    layoutMode={layoutMode}
                    onExitFullscreen={() => handleLayoutModeChange("right")}
                    onClose={() => updateSearch({ commit: undefined, workingTree: undefined })}
                    onSelectCommit={(sha) => updateSearch({ commit: sha, workingTree: undefined })}
                    onOpenThread={(threadId) => {
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: {
                          environmentId: selectedProject.environmentId,
                          threadId,
                        },
                      });
                    }}
                    canCreateWorktree={canCreateWorktree}
                    onCreateWorktreeFromCommit={(refName, label) =>
                      setCreateWorktreeTarget({ refName, label })
                    }
                    onSelectWorktree={handleSelectWorktree}
                    onGraphMutated={() => {
                      setExtraPages(null);
                      logQuery.refresh();
                    }}
                  />
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <CreateWorktreeDialog
        open={createWorktreeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setCreateWorktreeTarget(null);
        }}
        baseLabel={createWorktreeTarget?.label ?? "HEAD"}
        canCreate={canCreateWorktree}
        isPending={isCreatingWorktree}
        onSubmit={handleCreateWorktreeSubmit}
      />

      <RemoveWorktreeDialog
        worktree={removeWorktreeTarget}
        onOpenChange={(open) => {
          if (!open) setRemoveWorktreeTarget(null);
        }}
        canRemove={canRemoveWorktree}
        isPending={isRemovingWorktree}
        onConfirm={handleRemoveWorktreeConfirm}
      />
    </SidebarInset>
  );
}
