import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  buildWorktreesOverview,
  makeWorktreesOverviewProjectKey,
  type WorktreesOverviewAgentRow,
  type WorktreesOverviewCheckout,
  type WorktreesOverviewDiskWorktree,
  type WorktreesOverviewFilter,
  type WorktreesOverviewProjectGroup,
} from "@t3tools/client-runtime/state/worktrees-overview";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { useFocusEffect } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import type { MenuProps } from "../../components/ui/Menu.types";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { SearchField } from "../../components/ui/SearchField";
import { useContentBottomInset, useContentTopInset } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { useProjectsInSidebarOrder } from "../home/projects-in-sidebar-order";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { WorktreeAgentRowView } from "./WorktreeAgentRowView";

const ALL_ENVIRONMENTS_ACTION_ID = "__all_environments__";

function looksLikeDirtyWorktreeFailure(detail: string): boolean {
  return /uncommitted|modified or untracked|contains modified|contains untracked|--force/i.test(
    detail,
  );
}

type WorktreesMenuAction = MenuProps["actions"][number];

function sameDiskWorktrees(
  left: readonly WorktreesOverviewDiskWorktree[] | undefined,
  right: readonly WorktreesOverviewDiskWorktree[],
): boolean {
  if (left === undefined || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.path !== b.path ||
      a.branch !== b.branch ||
      a.headSha !== b.headSha ||
      a.isMain !== b.isMain ||
      a.isBare !== b.isBare ||
      a.isDetached !== b.isDetached
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Isolated per-project subscriber so each project manages its own `vcsEnvironment.listWorktrees`
 * query lifecycle independently and refreshes on demand.
 */
function ProjectDiskWorktreesSubscriber(props: {
  readonly project: EnvironmentProject;
  readonly enabled: boolean;
  readonly onWorktrees: (
    projectKey: string,
    worktrees: readonly WorktreesOverviewDiskWorktree[],
  ) => void;
  readonly registerRefresh: (projectKey: string, refresh: () => void) => () => void;
}) {
  const projectKey = makeWorktreesOverviewProjectKey(props.project.environmentId, props.project.id);
  const query = useEnvironmentQuery(
    props.enabled
      ? vcsEnvironment.listWorktrees({
          environmentId: props.project.environmentId,
          input: { cwd: props.project.workspaceRoot },
        })
      : null,
  );
  const worktrees = query.data?.worktrees ?? null;
  const { onWorktrees, registerRefresh } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards this project's disk worktrees query result into the overview's aggregated map
  useEffect(() => {
    if (worktrees === null) return;
    onWorktrees(projectKey, worktrees);
  }, [onWorktrees, projectKey, worktrees]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this project's query refresh handle with the overview pull-to-refresh controller
  useEffect(
    () => registerRefresh(projectKey, query.refresh),
    [projectKey, query.refresh, registerRefresh],
  );

  return null;
}

function WorktreeCheckoutCard(props: {
  readonly project: EnvironmentProject;
  readonly checkout: WorktreesOverviewCheckout;
  readonly tabActive: boolean;
  readonly stoppingThreadKey: string | null;
  readonly onSelectThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onNewThread: (checkout: WorktreesOverviewCheckout) => void;
  readonly onStopAgent: (row: WorktreesOverviewAgentRow) => void;
  readonly onRemovedWorktree: (projectKey: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { checkout, project, tabActive } = props;
  const navigateToPullRequest = useNavigateToPullRequest();
  const [settledExpanded, setSettledExpanded] = useState(false);
  const [removing, setRemoving] = useState(false);

  const canOperate = useEnvironmentScope(checkout.environmentId, AuthOrchestrationOperateScope);
  const canRemoveWorktree = useAtomValue(
    vcsEnvironment.removeWorktree.permissionAtom(checkout.environmentId),
  );
  const runRemoveWorktree = useAtomCommand(vcsEnvironment.removeWorktree, {
    label: "worktrees:remove",
    reportFailure: false,
  });

  // Gate VCS status streams on tab activity so background iOS tabs do not retain streams.
  const statusQuery = useEnvironmentQuery(
    tabActive && checkout.existsOnDisk
      ? vcsEnvironment.status({
          environmentId: checkout.environmentId,
          input: { cwd: checkout.path, omitWorkingTreeFiles: true },
        })
      : null,
  );
  const status = statusQuery.data;
  const isDirty = status?.hasWorkingTreeChanges === true;
  const dirtyFileCount = status?.workingTree.fileCount ?? status?.workingTree.files.length ?? 0;
  const aheadCount = status?.aheadCount ?? 0;
  const behindCount = status?.behindCount ?? 0;

  const projectKey = makeWorktreesOverviewProjectKey(project.environmentId, project.id);
  const executeRemoval = async (force: boolean) => {
    setRemoving(true);
    const result = await runRemoveWorktree({
      environmentId: checkout.environmentId,
      input: {
        cwd: project.workspaceRoot,
        path: checkout.path,
        force,
      },
    });
    setRemoving(false);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      props.onRemovedWorktree(projectKey);
      return;
    }

    const error = squashAtomCommandFailure(result);
    const detail = errorDisplayMessage(error, m) ?? gt`Could not remove worktree.`;
    if (!force && looksLikeDirtyWorktreeFailure(detail)) {
      void Dialog.confirm({
        title: gt`Worktree has local changes`,
        message: gt`${{ detail }} Force remove ${{ name: checkout.displayName }} anyway? Uncommitted changes in this worktree will be lost.`,
        confirmText: gt`Force remove`,
        destructive: true,
        onConfirm: () => {
          void executeRemoval(true);
        },
      });
      return;
    }
    Dialog.alert(gt`Could not remove worktree`, detail);
  };

  const handleRemovePress = () => {
    if (removing || !checkout.canSafelyRemove) return;
    if (isDirty) {
      void Dialog.confirm({
        title: gt`Remove dirty worktree?`,
        message: gt`${{ name: checkout.displayName }} has uncommitted changes. Removing it will permanently discard those local edits. The Git branch itself is preserved.`,
        confirmText: gt`Force remove`,
        destructive: true,
        onConfirm: () => {
          void executeRemoval(true);
        },
      });
      return;
    }
    void Dialog.confirm({
      title: gt`Remove worktree`,
      message: gt`Remove linked worktree ${{ name: checkout.displayName }} from disk? The Git branch itself is preserved.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        void executeRemoval(false);
      },
    });
  };

  const canStart = canOperate && checkout.existsOnDisk;
  const showRemoveButton =
    !checkout.isMain && !checkout.isGitPrimary && checkout.existsOnDisk && canRemoveWorktree;
  const removeDisabled = removing || !checkout.canSafelyRemove;
  const contentionHighlight = checkout.hasSharedCheckoutContention;

  return (
    <View
      className={cn(
        "overflow-hidden rounded-2xl border bg-card",
        contentionHighlight
          ? checkout.contentionLevel === "running"
            ? "border-amber-500/55"
            : "border-amber-500/35"
          : "border-border",
      )}
    >
      {/* Checkout Header */}
      <View
        className={cn(
          "gap-1.5 border-b border-border-subtle px-3 py-2.5",
          contentionHighlight && "bg-amber-500/8",
        )}
      >
        <View className="flex-row items-center gap-2">
          <View
            className={cn(
              "flex-row items-center gap-1 rounded-full px-2 py-0.5",
              checkout.isMain ? "bg-subtle" : "bg-primary/12",
            )}
          >
            <SymbolView
              name={checkout.isMain ? "folder" : "square.stack.3d.up"}
              size={11}
              tintColorClassName={checkout.isMain ? "accent-foreground-muted" : "accent-primary"}
            />
            <Text
              className={cn(
                "text-2xs font-t3-medium",
                checkout.isMain ? "text-foreground-muted" : "text-primary",
              )}
            >
              {checkout.isMain
                ? gt({ context: "main repository checkout badge" })`Local`
                : gt({ context: "linked git worktree badge" })`Worktree`}
            </Text>
          </View>

          {!checkout.isMain ? (
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 text-sm font-t3-semibold text-foreground"
            >
              {checkout.displayName}
            </Text>
          ) : (
            <View className="flex-1" />
          )}

          {/* Direct checkout actions */}
          <View className="flex-row items-center gap-1">
            {canStart ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`New thread in ${{ name: checkout.displayName }}`}
                hitSlop={6}
                onPress={() => props.onNewThread(checkout)}
                className="size-7 items-center justify-center rounded-full bg-subtle active:opacity-70"
              >
                <SymbolView name="plus" size={13} tintColorClassName="accent-foreground" />
              </Pressable>
            ) : null}

            {showRemoveButton ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Remove worktree ${{ name: checkout.displayName }}`}
                accessibilityState={{ disabled: removeDisabled }}
                hitSlop={6}
                disabled={removeDisabled}
                onPress={handleRemovePress}
                className={cn(
                  "size-7 items-center justify-center rounded-full bg-subtle active:opacity-70",
                  removeDisabled && "opacity-35",
                )}
              >
                {removing ? (
                  <AppActivityIndicator size={12} colorClassName="accent-destructive" />
                ) : (
                  <SymbolView
                    name="trash"
                    size={13}
                    tintColorClassName={
                      removeDisabled ? "accent-foreground-muted" : "accent-destructive"
                    }
                  />
                )}
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Branch, VCS status, and linked PR pills */}
        <View className="flex-row flex-wrap items-center gap-1.5">
          {checkout.branch !== null ? (
            <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
              <SymbolView
                name="arrow.triangle.branch"
                size={10}
                tintColorClassName="accent-foreground-muted"
              />
              <Text numberOfLines={1} className="max-w-[180px] font-mono text-2xs text-foreground">
                {checkout.branch}
              </Text>
            </View>
          ) : checkout.isDetached ? (
            <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
              <SymbolView
                name="git.commit"
                size={10}
                tintColorClassName="accent-foreground-muted"
              />
              <Text className="font-mono text-2xs text-foreground-muted">
                {checkout.headSha
                  ? gt`Detached ${{ sha: checkout.headSha.slice(0, 7) }}`
                  : gt`Detached HEAD`}
              </Text>
            </View>
          ) : null}

          {!checkout.existsOnDisk ? (
            <View className="rounded-full bg-rose-500/12 px-2 py-0.5">
              <Text className="text-2xs font-t3-medium text-adaptive-rose-600-400">
                {gt({ context: "worktree missing from disk" })`Missing on disk`}
              </Text>
            </View>
          ) : null}

          {isDirty ? (
            <View className="rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
              <Text className="text-2xs font-t3-medium text-adaptive-amber-700-300 tabular-nums">
                {dirtyFileCount > 0
                  ? gt`${plural(
                      { count: dirtyFileCount },
                      {
                        one: part`${{ count: dirtyFileCount }} changed`,
                        other: part`${{ count: dirtyFileCount }} changed`,
                      },
                    )}`
                  : gt({ context: "working tree has uncommitted edits" })`Dirty`}
              </Text>
            </View>
          ) : null}

          {aheadCount > 0 || behindCount > 0 ? (
            <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
              {aheadCount > 0 ? (
                <Text className="font-mono text-2xs text-adaptive-emerald-600-400 tabular-nums">
                  ↑{aheadCount}
                </Text>
              ) : null}
              {behindCount > 0 ? (
                <Text className="font-mono text-2xs text-adaptive-amber-700-300 tabular-nums">
                  ↓{behindCount}
                </Text>
              ) : null}
            </View>
          ) : null}

          {checkout.linkedPullRequests.map((pr) => (
            <Pressable
              key={pr.key}
              accessibilityRole="button"
              accessibilityLabel={gt`Open pull request #${{ number: pr.number }}`}
              hitSlop={4}
              onPress={() =>
                void navigateToPullRequest(pr.url, {
                  environmentId: String(checkout.environmentId),
                  projectId: String(checkout.projectId),
                })
              }
              className="flex-row items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 active:opacity-70"
            >
              <SymbolView
                name={
                  pr.state === "merged"
                    ? PullRequestGlyph.merged
                    : pr.state === "closed"
                      ? PullRequestGlyph.closed
                      : pr.isDraft
                        ? PullRequestGlyph.draft
                        : PullRequestGlyph.pullRequest
                }
                size={10}
                tintColorClassName="accent-primary"
              />
              <Text className="font-mono text-2xs font-t3-medium text-primary tabular-nums">
                #{pr.number}
              </Text>
            </Pressable>
          ))}
        </View>

        {contentionHighlight ? (
          <View className="mt-0.5 flex-row items-center gap-1.5 rounded-xl bg-amber-500/12 px-2.5 py-1">
            <SymbolView
              name="exclamationmark.triangle"
              size={12}
              tintColorClassName="accent-warning-foreground"
            />
            <Text className="min-w-0 flex-1 text-2xs font-t3-medium text-adaptive-amber-700-300">
              {checkout.contentionLevel === "running"
                ? gt`${{ count: checkout.runningAgentCount }} running agents share this checkout`
                : gt`${{ count: checkout.activeAgentCount }} active agents share this checkout`}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Agent rows */}
      <View className="gap-0.5 px-1.5 py-1.5">
        {checkout.activeAgents.length > 0 ? (
          checkout.activeAgents.map((row) => (
            <WorktreeAgentRowView
              key={`${row.thread.environmentId}:${row.thread.id}`}
              row={row}
              stoppingThreadKey={props.stoppingThreadKey}
              onSelectThread={props.onSelectThread}
              onStopAgent={props.onStopAgent}
              canOperate={canOperate}
            />
          ))
        ) : (
          <View className="flex-row items-center justify-between px-2.5 py-1.5">
            <Text className="text-xs text-foreground-muted">
              {gt`No active agents in this checkout`}
            </Text>
            {canStart ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => props.onNewThread(checkout)}
                className="rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
              >
                <Text className="text-2xs font-t3-medium text-foreground">{gt`Start thread`}</Text>
              </Pressable>
            ) : null}
          </View>
        )}

        {checkout.settledAgents.length > 0 ? (
          <View className="mt-0.5 border-t border-border-subtle pt-1">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: settledExpanded }}
              onPress={() => setSettledExpanded((current) => !current)}
              className="flex-row items-center gap-1.5 rounded-xl px-2.5 py-1.5 active:opacity-70"
            >
              <SymbolView
                name={settledExpanded ? "chevron.down" : "chevron.right"}
                size={10}
                tintColorClassName="accent-foreground-muted"
              />
              <Text className="text-xs font-t3-medium text-foreground-muted tabular-nums">
                {settledExpanded
                  ? gt`Hide settled (${{ count: checkout.settledAgents.length }})`
                  : gt`+${{ count: checkout.settledAgents.length }} settled`}
              </Text>
            </Pressable>
            {settledExpanded ? (
              <View className="gap-0.5 pt-0.5">
                {checkout.settledAgents.map((row) => (
                  <WorktreeAgentRowView
                    key={`${row.thread.environmentId}:${row.thread.id}`}
                    row={row}
                    stoppingThreadKey={props.stoppingThreadKey}
                    onSelectThread={props.onSelectThread}
                    onStopAgent={props.onStopAgent}
                    canOperate={canOperate}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

function ProjectWorktreesSection(props: {
  readonly group: WorktreesOverviewProjectGroup;
  readonly tabActive: boolean;
  readonly environmentLabel: string | null;
  readonly stoppingThreadKey: string | null;
  readonly onSelectThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onNewThread: (checkout: WorktreesOverviewCheckout) => void;
  readonly onStopAgent: (row: WorktreesOverviewAgentRow) => void;
  readonly onRemovedWorktree: (projectKey: string) => void;
}) {
  const gt = useGT();
  const { group } = props;
  return (
    <View className="gap-2.5">
      <View className="flex-row items-center gap-2 px-1">
        <ProjectFavicon
          environmentId={group.project.environmentId}
          faviconPath={group.project.faviconPath}
          projectIcon={group.project.projectIcon}
          projectTitle={group.project.title}
          size={18}
          workspaceRoot={group.project.workspaceRoot}
        />
        <Text numberOfLines={1} className="min-w-0 shrink text-sm font-t3-semibold text-foreground">
          {group.project.title}
        </Text>
        {props.environmentLabel !== null ? (
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            · {props.environmentLabel}
          </Text>
        ) : null}
        <View className="flex-1" />
        <Text className="text-2xs text-foreground-muted tabular-nums">
          {gt`${plural(
            { count: group.checkouts.length },
            {
              one: part`${{ count: group.checkouts.length }} checkout`,
              other: part`${{ count: group.checkouts.length }} checkouts`,
            },
          )}`}
        </Text>
      </View>

      <View className="gap-2.5">
        {group.checkouts.map((checkout) => (
          <WorktreeCheckoutCard
            key={checkout.key}
            project={group.project}
            checkout={checkout}
            tabActive={props.tabActive}
            stoppingThreadKey={props.stoppingThreadKey}
            onSelectThread={props.onSelectThread}
            onNewThread={props.onNewThread}
            onStopAgent={props.onStopAgent}
            onRemovedWorktree={props.onRemovedWorktree}
          />
        ))}
      </View>
    </View>
  );
}

export function WorktreesScreen(props: { readonly headerTrailing?: ReactNode } = {}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const contentBottomInset = useContentBottomInset();
  const workspace = useWorkspaceTabControls();
  const selectDetail = useSelectWorkspaceDetail();
  const { themeAppearance } = useAppearancePreferences();
  const tabActivity = use(NativeWorkspaceTabActivityContext);
  const headerOnly = tabActivity?.headerOnly === true;
  const tabActive = tabActivity?.active ?? true;

  const { environments, isReady: environmentsReady } = useEnvironments();
  const workspaceEnvironments = useWorkspaceEnvironments();
  const rawProjects = useProjects();
  const orderedProjects = useProjectsInSidebarOrder(rawProjects);
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const now = useThreadListNow(threads);

  const [filter, setFilter] = useState<WorktreesOverviewFilter>("all");
  const [showAllProjects, setShowAllProjects] = useState(false);
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [searchText, setSearchText] = useState("");
  const debouncedSearch = useDebouncedValue(searchText.trim(), 200);
  const searchInputRef = useRef<TextInputInstance>(null);

  const [diskWorktreesByProject, setDiskWorktreesByProject] = useState<
    ReadonlyMap<string, readonly WorktreesOverviewDiskWorktree[]>
  >(() => new Map());
  const [refreshing, setRefreshing] = useState(false);
  const [stoppingThreadKey, setStoppingThreadKey] = useState<string | null>(null);

  const refreshersRef = useRef(new Map<string, () => void>());
  const registerRefresh = useCallback((projectKey: string, refresh: () => void) => {
    refreshersRef.current.set(projectKey, refresh);
    return () => {
      if (refreshersRef.current.get(projectKey) === refresh) {
        refreshersRef.current.delete(projectKey);
      }
    };
  }, []);

  const handleProjectWorktrees = useCallback(
    (projectKey: string, worktrees: readonly WorktreesOverviewDiskWorktree[]) => {
      setDiskWorktreesByProject((current) => {
        if (sameDiskWorktrees(current.get(projectKey), worktrees)) return current;
        const next = new Map(current);
        next.set(projectKey, worktrees);
        return next;
      });
    },
    [],
  );

  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    label: "worktrees:stop-agent",
    reportFailure: false,
  });

  const activeEnvironmentId = useMemo(
    () =>
      selectedEnvironmentId !== null &&
      environments.some((env) => env.environmentId === selectedEnvironmentId)
        ? selectedEnvironmentId
        : null,
    [environments, selectedEnvironmentId],
  );

  const connectedEnvironmentIds = useMemo(
    () =>
      new Set(
        workspaceEnvironments
          .filter((env) => env.connectionState === "connected")
          .map((env) => env.environmentId),
      ),
    [workspaceEnvironments],
  );

  const environmentLabels = useMemo(
    () => new Map(environments.map((env) => [env.environmentId, env.label])),
    [environments],
  );

  const subscribedProjects = useMemo(
    () =>
      orderedProjects.filter(
        (project) =>
          project.archivedAt == null &&
          !project.isScratch &&
          (activeEnvironmentId === null || project.environmentId === activeEnvironmentId),
      ),
    [activeEnvironmentId, orderedProjects],
  );

  const overview = useMemo(
    () =>
      buildWorktreesOverview({
        projects: orderedProjects,
        threads,
        diskWorktreesByProject,
        filter,
        showAllProjects,
        environmentId: activeEnvironmentId,
        searchQuery: debouncedSearch,
        now,
        resolve: m,
      }),
    [
      activeEnvironmentId,
      debouncedSearch,
      diskWorktreesByProject,
      filter,
      m,
      now,
      orderedProjects,
      showAllProjects,
      threads,
    ],
  );

  const handleRefreshAll = useCallback(() => {
    setRefreshing(true);
    for (const refresh of refreshersRef.current.values()) {
      refresh();
    }
    setTimeout(() => setRefreshing(false), 350);
  }, []);

  const hasFocusedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (hasFocusedRef.current) {
        for (const refresh of refreshersRef.current.values()) {
          refresh();
        }
      } else {
        hasFocusedRef.current = true;
      }
    }, []),
  );

  const handleSelectThread = useCallback(
    (environmentId: EnvironmentId, threadId: ThreadId) => {
      selectDetail({
        name: "Thread",
        params: { environmentId: String(environmentId), threadId: String(threadId) },
      });
    },
    [selectDetail],
  );

  const handleNewThreadInWorktree = useCallback(
    (checkout: WorktreesOverviewCheckout) => {
      if (!checkout.existsOnDisk) return;
      selectDetail({
        name: "Thread",
        params: {
          draft: {
            requestId: uuidv4(),
            environmentId: String(checkout.environmentId),
            projectId: String(checkout.projectId),
            branch: checkout.branch,
            worktreePath: checkout.isMain ? null : checkout.path,
            existingCheckout: true,
          },
        },
      });
    },
    [selectDetail],
  );

  const handleStopAgent = useCallback(
    (row: WorktreesOverviewAgentRow) => {
      const label = row.thread.title.trim() || gt`Untitled thread`;
      const key = `${row.thread.environmentId}:${row.thread.id}`;
      void Dialog.confirm({
        title: gt`Stop agent?`,
        message: gt`Stop ${{ label }}?`,
        confirmText: gt({ context: "verb, confirm button" })`Stop`,
        destructive: true,
        onConfirm: () => {
          setStoppingThreadKey(key);
          void interruptTurn({
            environmentId: row.thread.environmentId,
            input: { threadId: row.thread.id },
          }).then((result) => {
            setStoppingThreadKey((current) => (current === key ? null : current));
            if (result._tag === "Failure") {
              Dialog.alert(gt`Could not stop agent`);
            } else {
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            }
          });
        },
      });
    },
    [gt, interruptTurn],
  );

  const handleRemovedWorktree = useCallback((projectKey: string) => {
    refreshersRef.current.get(projectKey)?.();
  }, []);

  const environmentMenuActions: WorktreesMenuAction[] = useMemo(
    () => [
      {
        id: ALL_ENVIRONMENTS_ACTION_ID,
        title: gt`All machines`,
        state: activeEnvironmentId === null ? "on" : "off",
      },
      ...environments.map((env) => ({
        id: String(env.environmentId),
        title: env.label,
        state: activeEnvironmentId === env.environmentId ? ("on" as const) : ("off" as const),
      })),
    ],
    [activeEnvironmentId, environments, gt],
  );

  const bottomClearance = Math.max(
    Platform.OS === "ios" ? contentBottomInset : insets.bottom,
    workspace?.bottomClearance ?? 0,
  );

  const headerActions = [
    {
      accessibilityLabel: gt`Refresh worktrees`,
      icon: "arrow.clockwise" as const,
      disabled: refreshing,
      onPress: handleRefreshAll,
    },
  ];

  if (headerOnly) {
    return (
      <SettingsScreen title={gt`Worktrees`} trailing={props.headerTrailing} workspaceRoot>
        <View className="flex-1" />
      </SettingsScreen>
    );
  }

  const filterChips: ReadonlyArray<{
    readonly id: WorktreesOverviewFilter;
    readonly label: string;
    readonly count?: number;
  }> = [
    { id: "all", label: gt({ context: "filter chip, show all worktrees" })`All` },
    {
      id: "running",
      label: gt({ context: "filter chip, running agents" })`Running`,
      count: overview.summary.runningAgents,
    },
    {
      id: "attention",
      label: gt({ context: "filter chip, agents needing attention" })`Needs attention`,
      count: overview.summary.attentionAgents,
    },
    {
      id: "idle_worktrees",
      label: gt({ context: "filter chip, idle worktrees with no active agents" })`Idle`,
      count: overview.summary.idleWorktrees,
    },
  ];

  const hasActiveFilter = filter !== "all" || searchText.trim().length > 0;
  const multiEnv = environments.length > 1;

  return (
    <SettingsScreen
      title={gt`Worktrees`}
      actions={headerActions}
      trailing={props.headerTrailing}
      workspaceRoot
    >
      {/* Isolated per-project disk worktree subscriptions */}
      {subscribedProjects.map((project) => (
        <ProjectDiskWorktreesSubscriber
          key={makeWorktreesOverviewProjectKey(project.environmentId, project.id)}
          project={project}
          enabled={tabActive && connectedEnvironmentIds.has(project.environmentId)}
          onWorktrees={handleProjectWorktrees}
          registerRefresh={registerRefresh}
        />
      ))}

      <NativeScrollView
        className="flex-1"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefreshAll} />}
        contentContainerStyle={{
          paddingTop: contentTopInset + 8,
          paddingBottom: bottomClearance + 24,
        }}
      >
        {/* Summary counts strip */}
        <View className="flex-row flex-wrap items-center gap-2 px-4 pb-2.5">
          <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1">
            <SymbolView
              name="square.stack.3d.up"
              size={11}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="text-2xs font-t3-medium text-foreground-muted tabular-nums">
              {gt`${plural(
                { count: overview.summary.linkedWorktrees },
                {
                  one: part`${{ count: overview.summary.linkedWorktrees }} worktree`,
                  other: part`${{ count: overview.summary.linkedWorktrees }} worktrees`,
                },
              )}`}
            </Text>
          </View>

          <View className="flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1">
            <View
              className={cn(
                "size-1.5 rounded-full",
                overview.summary.runningAgents > 0 ? "bg-emerald-500" : "bg-foreground-muted/35",
              )}
            />
            <Text className="text-2xs font-t3-medium text-foreground-muted tabular-nums">
              {gt`${{ count: overview.summary.runningAgents }} running`}
            </Text>
          </View>

          {overview.summary.attentionAgents > 0 ? (
            <View className="flex-row items-center gap-1.5 rounded-full bg-adaptive-amber-500-a12-a16 px-2.5 py-1">
              <View className="size-1.5 rounded-full bg-amber-500" />
              <Text className="text-2xs font-t3-medium text-adaptive-amber-700-300 tabular-nums">
                {gt`${{ count: overview.summary.attentionAgents }} attention`}
              </Text>
            </View>
          ) : null}

          {overview.summary.contentionCheckouts > 0 ? (
            <View className="flex-row items-center gap-1 rounded-full bg-adaptive-amber-500-a12-a16 px-2.5 py-1">
              <SymbolView
                name="exclamationmark.triangle"
                size={11}
                tintColorClassName="accent-warning-foreground"
              />
              <Text className="text-2xs font-t3-medium text-adaptive-amber-700-300 tabular-nums">
                {gt`${{ count: overview.summary.contentionCheckouts }} shared`}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Search field */}
        <View className="px-4 pb-2.5">
          <SearchField
            autoFocus={false}
            inputRef={searchInputRef}
            accessibilityLabel={gt`Search worktrees`}
            clearAccessibilityLabel={gt`Clear search`}
            placeholder={gt`Search projects, worktrees, branches, threads…`}
            value={searchText}
            onChangeText={setSearchText}
          />
        </View>

        {/* Filter chips + Show all projects + Multi-env selector */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingBottom: 12 }}
        >
          {filterChips.map((chip) => (
            <Chip
              key={chip.id}
              label={
                chip.count !== undefined && chip.count > 0
                  ? `${chip.label} (${chip.count})`
                  : chip.label
              }
              selected={filter === chip.id}
              glass
              colorScheme={themeAppearance}
              onPress={() => setFilter(chip.id)}
            />
          ))}

          <Chip
            label={gt`Show all projects`}
            selected={showAllProjects}
            icon="folder"
            glass
            colorScheme={themeAppearance}
            onPress={() => setShowAllProjects((current) => !current)}
          />

          {multiEnv ? (
            <ListFilterMenu
              label={
                activeEnvironmentId !== null
                  ? (environmentLabels.get(activeEnvironmentId) ?? String(activeEnvironmentId))
                  : gt`All machines`
              }
              accessibilityLabel={gt`Filter by machine`}
              selectionIcon="desktopcomputer"
              active={activeEnvironmentId !== null}
              actions={environmentMenuActions}
              onSelect={(id) =>
                setSelectedEnvironmentId(
                  id === ALL_ENVIRONMENTS_ACTION_ID ? null : EnvironmentId.make(id),
                )
              }
            />
          ) : null}
        </ScrollView>

        {/* Project groups or empty state */}
        {!environmentsReady ? (
          <View className="items-center justify-center py-16">
            <AppActivityIndicator size={24} />
          </View>
        ) : overview.groups.length === 0 ? (
          <View className="px-4 py-10">
            <EmptyState
              title={
                hasActiveFilter
                  ? gt`No matching worktrees`
                  : orderedProjects.length === 0
                    ? gt`No projects yet`
                    : gt`No active worktrees`
              }
              detail={
                hasActiveFilter
                  ? gt`Try adjusting your search or filter selection.`
                  : orderedProjects.length === 0
                    ? gt`Add a project to view its checkouts, linked worktrees, and active agents.`
                    : gt`Start a thread or turn on "Show all projects" to see idle repositories.`
              }
              actionLabel={
                hasActiveFilter
                  ? gt`Reset filters`
                  : !showAllProjects && orderedProjects.length > 0
                    ? gt`Show all projects`
                    : undefined
              }
              onAction={
                hasActiveFilter
                  ? () => {
                      setFilter("all");
                      setSearchText("");
                    }
                  : !showAllProjects && orderedProjects.length > 0
                    ? () => setShowAllProjects(true)
                    : undefined
              }
            />
          </View>
        ) : (
          <View className="gap-5 px-4 pt-1">
            {overview.groups.map((group) => (
              <ProjectWorktreesSection
                key={group.key}
                group={group}
                tabActive={tabActive}
                environmentLabel={
                  multiEnv ? (environmentLabels.get(group.environmentId) ?? null) : null
                }
                stoppingThreadKey={stoppingThreadKey}
                onSelectThread={handleSelectThread}
                onNewThread={handleNewThreadInWorktree}
                onStopAgent={handleStopAgent}
                onRemovedWorktree={handleRemovedWorktree}
              />
            ))}
          </View>
        )}
      </NativeScrollView>
    </SettingsScreen>
  );
}
