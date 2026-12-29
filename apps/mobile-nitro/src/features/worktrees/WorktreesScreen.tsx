import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  buildWorktreesOverview,
  makeWorktreesOverviewProjectKey,
  type WorktreesOverviewDiskWorktree,
  type WorktreesOverviewFilter,
  type WorktreesOverviewProjectGroup,
} from "@t3tools/client-runtime/state/worktrees-overview";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural } from "gt-i18n";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useIsSplitExpanded, useSplitRole } from "../../navigation/splitView.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useThreadListNow, workspaceConnections } from "../../state/threadList.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { useListBottomPadding } from "../../ui/bottomInsets.ts";
import { Button } from "../../ui/Button.tsx";
import { useIOSChromePosture } from "../../ui/chromePosture.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ButtonChip, ChipRow, FilterMenuChip } from "../../ui/MenuChips.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { ProjectFavicon } from "../../ui/ProjectFavicon.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { WorktreeCheckoutCard } from "./worktreeUi.tsx";

type DiskWorktreesStore = Atom.Writable<
  ReadonlyMap<string, readonly WorktreesOverviewDiskWorktree[]>
>;

function sameDiskWorktrees(
  left: readonly WorktreesOverviewDiskWorktree[] | undefined,
  right: readonly WorktreesOverviewDiskWorktree[],
): boolean {
  if (left === undefined || left.length !== right.length) return false;
  for (let index = 0; index < right.length; index += 1) {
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

/** Lazily fetches `vcs.listWorktrees` for one project only while WorktreesScreen is mounted. */
const ProjectWorktreesFetcher = memo(function ProjectWorktreesFetcher(props: {
  readonly project: EnvironmentProject;
  readonly refreshRevision: number;
  readonly store: DiskWorktreesStore;
}) {
  const { project, refreshRevision, store } = props;
  const projectKey = makeWorktreesOverviewProjectKey(project.environmentId, project.id);
  const queryAtom = useMemo(
    () =>
      vcsEnvironment.listWorktrees({
        environmentId: project.environmentId,
        input: { cwd: project.workspaceRoot },
      }),
    [project.environmentId, project.workspaceRoot],
  );
  const result = useAtomValue(queryAtom);
  const lastRefreshRef = useRef(refreshRevision);

  useEffect(() => {
    if (refreshRevision !== lastRefreshRef.current) {
      lastRefreshRef.current = refreshRevision;
      appAtomRegistry.refresh(queryAtom);
    }
  }, [queryAtom, refreshRevision]);

  const worktrees = AsyncResult.getOrElse(result, () => null)?.worktrees;
  useEffect(() => {
    if (worktrees === undefined) return;
    const current = appAtomRegistry.get(store);
    if (sameDiskWorktrees(current.get(projectKey), worktrees)) return;
    const next = new Map(current);
    next.set(projectKey, worktrees);
    appAtomRegistry.set(store, next);
  }, [projectKey, store, worktrees]);

  return null;
});

function SummaryStatPill(props: {
  readonly label: string;
  readonly count: number;
  readonly tint?: string;
}) {
  const theme = useTheme();
  const color = props.tint ?? theme.secondary;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingLeft: 9,
        paddingRight: 9,
        paddingTop: 4,
        paddingBottom: 4,
        borderWidth: 1,
      }}
      style={{
        background: props.tint !== undefined ? colorWithAlpha(props.tint, 0.12) : theme.listCard,
        borderColor:
          props.tint !== undefined ? colorWithAlpha(props.tint, 0.3) : theme.borderSubtle,
        cornerRadius: 10,
      }}
    >
      <Text fontSize={12} fontWeight="bold" color={color}>
        {String(props.count)}
      </Text>
      <Text fontSize={12} fontWeight="medium" color={color}>
        {props.label}
      </Text>
    </View>
  );
}

const ProjectWorktreeGroupView = memo(function ProjectWorktreeGroupView(props: {
  readonly group: WorktreesOverviewProjectGroup;
  readonly environmentLabel?: string;
}) {
  const { group, environmentLabel } = props;
  const theme = useTheme();
  const m = useMessages();

  return (
    <View layout={{ gap: 8 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 2,
          paddingRight: 2,
        }}
      >
        <ProjectFavicon
          environmentId={group.project.environmentId}
          faviconPath={group.project.faviconPath}
          projectIcon={group.project.projectIcon}
          projectTitle={group.project.title}
          size={20}
          workspaceRoot={group.project.workspaceRoot}
        />
        <View layout={{ flex: 1, gap: 1 }}>
          <Text
            fontSize={15}
            fontWeight="semibold"
            color={theme.foreground}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {group.project.title}
          </Text>
          {environmentLabel !== undefined ? (
            <Text fontSize={11.5} color={theme.muted} numberOfLines={1}>
              {environmentLabel}
            </Text>
          ) : null}
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {group.linkedWorktreeCount > 0 ? (
            <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
              {m(
                msg`${plural(
                  { count: group.linkedWorktreeCount },
                  {
                    one: part`${{ count: group.linkedWorktreeCount }} worktree`,
                    other: part`${{ count: group.linkedWorktreeCount }} worktrees`,
                  },
                )}`,
              )}
            </Text>
          ) : null}
          {group.runningAgentCount > 0 ? (
            <View
              layout={{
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
              <Text fontSize={11} fontWeight="semibold" color={theme.working}>
                {m(msg`${{ count: group.runningAgentCount }} running`)}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <View layout={{ gap: 10 }}>
        {group.checkouts.map((checkout) => (
          <WorktreeCheckoutCard
            key={checkout.key}
            checkout={checkout}
            projectWorkspaceRoot={group.project.workspaceRoot}
          />
        ))}
      </View>
    </View>
  );
});

const ALL_ENVIRONMENTS_ID = "__all_environments__";

export function WorktreesScreen() {
  const theme = useTheme();
  const m = useMessages();
  const listBottomPadding = useListBottomPadding(24);
  const splitRole = useSplitRole();
  const splitExpanded = useIsSplitExpanded();
  const posture = useIOSChromePosture();
  const inSidebar = splitRole === "sidebar" && splitExpanded;
  const showsBrandHeader = inSidebar || posture === "duo-folded";

  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<WorktreesOverviewFilter>("all");
  const [showAllProjects, setShowAllProjects] = useState(false);
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [refreshRevision, setRefreshRevision] = useState(0);

  const [diskWorktreesStore] = useState<DiskWorktreesStore>(() =>
    Atom.make<ReadonlyMap<string, readonly WorktreesOverviewDiskWorktree[]>>(new Map()),
  );
  const diskWorktreesByProject = useAtomValue(diskWorktreesStore);

  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const workspaceEnvs = useAtomValue(workspaceConnections.environmentsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const now = useThreadListNow(threads);

  const environments = useMemo(() => {
    const byId = new Map(workspaceEnvs.map((env) => [env.environmentId, env]));
    const ordered: Array<(typeof workspaceEnvs)[number]> = [];
    for (const id of catalog.entries.keys()) {
      const entry = byId.get(id);
      if (entry !== undefined && entry.isEnabled) ordered.push(entry);
    }
    return ordered;
  }, [catalog.entries, workspaceEnvs]);

  const effectiveEnvironmentId = useMemo(() => {
    if (selectedEnvironmentId === null) return null;
    return environments.some((env) => env.environmentId === selectedEnvironmentId)
      ? selectedEnvironmentId
      : null;
  }, [environments, selectedEnvironmentId]);

  const environmentLabelById = useMemo(
    () => new Map(environments.map((env) => [env.environmentId, env.environmentLabel])),
    [environments],
  );
  const connectedEnvIds = useMemo(
    () =>
      new Set(
        environments
          .filter((env) => env.connectionState === "connected")
          .map((env) => env.environmentId),
      ),
    [environments],
  );

  const fetchProjects = useMemo(
    () =>
      projects.filter(
        (project) =>
          project.archivedAt == null &&
          project.isScratch !== true &&
          project.workspaceRoot.trim().length > 0 &&
          connectedEnvIds.has(project.environmentId) &&
          (effectiveEnvironmentId === null || project.environmentId === effectiveEnvironmentId),
      ),
    [connectedEnvIds, effectiveEnvironmentId, projects],
  );

  const overview = useMemo(
    () =>
      buildWorktreesOverview({
        projects,
        threads,
        diskWorktreesByProject,
        filter,
        showAllProjects,
        environmentId: effectiveEnvironmentId,
        searchQuery,
        now,
        resolve: m,
      }),
    [
      diskWorktreesByProject,
      effectiveEnvironmentId,
      filter,
      m,
      now,
      projects,
      searchQuery,
      showAllProjects,
      threads,
    ],
  );

  const triggerRefresh = () => setRefreshRevision((current) => current + 1);

  const filterOptions: ReadonlyArray<{
    readonly id: WorktreesOverviewFilter;
    readonly label: string;
  }> = [
    { id: "all", label: m(msg({ context: "worktrees filter, show all" })`All`) },
    { id: "running", label: m(msg("Running")) },
    { id: "attention", label: m(msg("Needs attention")) },
    { id: "idle_worktrees", label: m(msg({ context: "worktrees filter, idle worktrees" })`Idle`) },
  ];

  const environmentMenuItems = useMemo(
    () => [
      {
        id: ALL_ENVIRONMENTS_ID,
        title: m(msg("All machines")),
        group: "worktrees-env",
        on: effectiveEnvironmentId === null,
      },
      ...environments.map((env) => ({
        id: env.environmentId,
        title: env.environmentLabel,
        group: "worktrees-env",
        on: effectiveEnvironmentId === env.environmentId,
      })),
    ],
    [effectiveEnvironmentId, environments, m],
  );

  const selectedEnvLabel =
    effectiveEnvironmentId === null
      ? m(msg("All machines"))
      : (environmentLabelById.get(effectiveEnvironmentId) ?? m(msg("Machine")));

  const hasActiveFilters =
    filter !== "all" || searchQuery.trim().length > 0 || effectiveEnvironmentId !== null;
  const multiEnv = environments.length > 1;
  const { summary } = overview;

  return (
    <View layout={{ flex: 1 }} style={{ background: inSidebar ? theme.drawer : theme.screen }}>
      {fetchProjects.map((project) => (
        <ProjectWorktreesFetcher
          key={makeWorktreesOverviewProjectKey(project.environmentId, project.id)}
          project={project}
          refreshRevision={refreshRevision}
          store={diskWorktreesStore}
        />
      ))}
      <NavigationBar
        title={showsBrandHeader ? { text: "T3 Code", brand: true } : { text: m(msg("Worktrees")) }}
        railCompose
        search={{
          placeholder: m(msg("Search worktrees, branches, agents")),
          onChange: setSearchQuery,
        }}
        actions={{
          items: [
            {
              id: "refresh",
              title: m(msg("Refresh")),
              systemImage: "arrow.clockwise",
            },
          ],
          onSelect: (id) => {
            if (id === "refresh") triggerRefresh();
          },
        }}
      />
      <ScrollPage
        lazy
        gap={16}
        paddingTop={8}
        paddingBottom={listBottomPadding}
        paddingHorizontal={16}
        background={inSidebar ? theme.drawer : theme.screen}
      >
        <View key="controls" layout={{ gap: 10 }}>
          <ChipRow inset={0}>
            {multiEnv ? (
              <FilterMenuChip
                key="environment"
                label={selectedEnvLabel}
                active={effectiveEnvironmentId !== null}
                accessibilityTitle={m(msg("Filter by machine"))}
                items={environmentMenuItems}
                onSelect={(id) =>
                  setSelectedEnvironmentId(
                    id === ALL_ENVIRONMENTS_ID ? null : (id as EnvironmentId),
                  )
                }
              />
            ) : null}
            {filterOptions.map((option) => (
              <ButtonChip
                key={option.id}
                chip={{
                  id: option.id,
                  label: option.label,
                  active: filter === option.id,
                  icon:
                    option.id === "running"
                      ? "bolt.fill"
                      : option.id === "attention"
                        ? "exclamationmark.circle"
                        : option.id === "idle_worktrees"
                          ? "moon"
                          : "square.on.square",
                  onPress: () => setFilter(option.id),
                }}
              />
            ))}
            <ButtonChip
              key="show-all-projects"
              chip={{
                id: "show-all-projects",
                label: m(msg("Show all projects")),
                active: showAllProjects,
                icon: showAllProjects ? "eye" : "eye.slash",
                onPress: () => setShowAllProjects((prev) => !prev),
              }}
            />
          </ChipRow>

          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <SummaryStatPill label={m(msg("Worktrees"))} count={summary.linkedWorktrees} />
            <SummaryStatPill
              label={m(msg("Running"))}
              count={summary.runningAgents}
              {...(summary.runningAgents > 0 ? { tint: theme.working } : {})}
            />
            {summary.attentionAgents > 0 ? (
              <SummaryStatPill
                label={m(msg("Attention"))}
                count={summary.attentionAgents}
                tint={theme.warning}
              />
            ) : null}
            <SummaryStatPill
              label={m(msg({ context: "worktrees summary count, idle worktrees" })`Idle`)}
              count={summary.idleWorktrees}
            />
            {summary.contentionCheckouts > 0 ? (
              <SummaryStatPill
                label={m(msg("Shared"))}
                count={summary.contentionCheckouts}
                tint={theme.danger}
              />
            ) : null}
          </View>
        </View>

        {environments.length === 0 ? (
          <View
            key="no-env"
            layout={{ alignItems: "center", gap: 10, paddingTop: 48, paddingBottom: 48 }}
          >
            <Icon name="desktopcomputer" size={30} color={theme.iconMuted} />
            <Text fontSize={17} fontWeight="semibold" color={theme.foreground} textAlign="center">
              {m(msg("No environments connected"))}
            </Text>
            <Text fontSize={14} color={theme.secondary} textAlign="center" numberOfLines={0}>
              {m(msg("Connect a machine in Settings to inspect its worktrees and agents."))}
            </Text>
          </View>
        ) : overview.groups.length === 0 ? (
          <View
            key="empty"
            layout={{ alignItems: "center", gap: 12, paddingTop: 44, paddingBottom: 44 }}
          >
            <Icon name="square.on.square" size={30} color={theme.iconMuted} />
            <Text fontSize={17} fontWeight="semibold" color={theme.foreground} textAlign="center">
              {hasActiveFilters ? m(msg("No matching worktrees")) : m(msg("No active worktrees"))}
            </Text>
            <Text
              fontSize={14}
              color={theme.secondary}
              textAlign="center"
              numberOfLines={0}
              layout={{ maxWidth: 320 }}
            >
              {hasActiveFilters
                ? m(msg("Try clearing your search or switching to another filter."))
                : m(
                    msg(
                      "Projects with active agents or linked worktrees appear here. Turn on Show all projects to see idle repositories too.",
                    ),
                  )}
            </Text>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              {hasActiveFilters ? (
                <Button
                  label={m(msg("Reset filters"))}
                  tone="secondary"
                  onPress={() => {
                    setFilter("all");
                    setSearchQuery("");
                    setSelectedEnvironmentId(null);
                  }}
                />
              ) : null}
              {!showAllProjects && summary.totalProjects > 0 ? (
                <Button
                  label={m(msg("Show all projects"))}
                  tone="primary"
                  onPress={() => setShowAllProjects(true)}
                />
              ) : null}
            </View>
          </View>
        ) : (
          overview.groups.map((group) => (
            <ProjectWorktreeGroupView
              key={group.key}
              group={group}
              {...(multiEnv
                ? { environmentLabel: environmentLabelById.get(group.environmentId) }
                : {})}
            />
          ))
        )}
      </ScrollPage>
    </View>
  );
}
