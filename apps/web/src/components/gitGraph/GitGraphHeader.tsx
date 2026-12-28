import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GitGraphRef, GitGraphWorktree } from "@t3tools/contracts/gitGraph";
import { T, useGT, useMessages } from "gt-react";
import {
  CloudDownloadIcon,
  Columns2Icon,
  FolderPlusIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  Maximize2Icon,
  Rows2Icon,
  SearchIcon,
  TagIcon,
  Trash2Icon,
  UserIcon,
  XIcon,
} from "lucide-react";

import { isElectron } from "../../env";
import { ForgeViewSwitcher } from "../ForgeViewSwitcher";
import { ProjectFavicon } from "../ProjectFavicon";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RefreshIcon } from "../ui/refresh-icon";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";
import { formatWorktreeLabel, type GitGraphLayoutMode } from "./gitGraphPreferences";

export interface GitGraphProjectGroup {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}

const ALL_REFS_VALUE = "__all__";

interface GitGraphHeaderProps {
  readonly projectGroups: ReadonlyArray<GitGraphProjectGroup>;
  readonly selectedProject: EnvironmentProject | null;
  readonly onSelectProject: (
    environmentId: EnvironmentId,
    projectId: EnvironmentProject["id"],
  ) => void;
  readonly worktrees: ReadonlyArray<GitGraphWorktree>;
  readonly effectiveCwd: string | null;
  readonly onSelectWorktree: (cwd: string) => void;
  readonly canCreateWorktree: boolean;
  readonly onCreateWorktree: () => void;
  readonly canRemoveWorktree: boolean;
  readonly onRemoveWorktree: (worktree: GitGraphWorktree) => void;
  readonly showTreeSidebar: boolean;
  readonly onToggleTreeSidebar: () => void;
  readonly refs: ReadonlyArray<GitGraphRef>;
  readonly refFilter: string | undefined;
  readonly onRefFilterChange: (refFilter: string | undefined) => void;
  readonly authorDraft: string;
  readonly onAuthorDraftChange: (author: string) => void;
  readonly searchDraft: string;
  readonly onSearchDraftChange: (search: string) => void;
  readonly includeRemotes: boolean;
  readonly onIncludeRemotesChange: (includeRemotes: boolean) => void;
  readonly includeTags: boolean;
  readonly onIncludeTagsChange: (includeTags: boolean) => void;
  readonly hasActiveFilters: boolean;
  readonly onClearFilters: () => void;
  readonly isRefreshing: boolean;
  readonly onRefresh: () => void;
  readonly hasRemotes: boolean;
  readonly canFetch: boolean;
  readonly isFetching: boolean;
  readonly onFetch: () => void;
  readonly hasSelection: boolean;
  readonly layoutMode: GitGraphLayoutMode;
  readonly onLayoutModeChange: (mode: GitGraphLayoutMode) => void;
  readonly showFilters: boolean;
}

export function GitGraphHeader(props: GitGraphHeaderProps) {
  const gt = useGT();
  const messages = useMessages();

  const selectedProjectKey = props.selectedProject
    ? `${props.selectedProject.environmentId}:${props.selectedProject.id}`
    : null;

  const selectedWorktree =
    props.effectiveCwd !== null
      ? (props.worktrees.find((wt) => wt.path === props.effectiveCwd) ?? null)
      : null;

  const localRefs = props.refs.filter((ref) => ref.kind === "local");
  const allRemoteRefs = props.refs.filter((ref) => ref.kind === "remote");
  const allTagRefs = props.refs.filter((ref) => ref.kind === "tag");
  const capRefs = (list: ReadonlyArray<GitGraphRef>) => {
    const sliced = list.slice(0, 150);
    if (props.refFilter && !sliced.some((ref) => ref.name === props.refFilter)) {
      const selected = list.find((ref) => ref.name === props.refFilter);
      if (selected) return [selected, ...sliced];
    }
    return sliced;
  };
  const remoteRefs = capRefs(allRemoteRefs);
  const tagRefs = capRefs(allTagRefs);

  const refSelectValue = props.refFilter ?? ALL_REFS_VALUE;
  const refSelectLabel = props.refFilter !== undefined ? props.refFilter : gt`All refs`;

  return (
    <div className="shrink-0 border-b border-border/70 bg-background">
      <WorkspacePageHeader electron={isElectron} className="justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
          <WorkspaceBreadcrumb ariaLabel={gt`Git graph breadcrumb`} className="shrink-0">
            <WorkspaceBreadcrumbItem current>
              <ForgeViewSwitcher current="gitGraph" compactIcon />
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          {props.projectGroups.length > 0 ? (
            <div className="min-w-0 max-w-64 flex-1 sm:flex-initial">
              <Select
                value={selectedProjectKey}
                onValueChange={(value) => {
                  if (!value) return;
                  const separatorIndex = value.indexOf(":");
                  if (separatorIndex < 0) return;
                  const envId = value.slice(0, separatorIndex) as EnvironmentId;
                  const projId = value.slice(separatorIndex + 1) as EnvironmentProject["id"];
                  props.onSelectProject(envId, projId);
                }}
              >
                <SelectTrigger size="compact" aria-label={gt`Select project`}>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    {props.selectedProject ? (
                      <ProjectFavicon
                        project={props.selectedProject}
                        className="size-3.5 shrink-0"
                      />
                    ) : null}
                    <SelectValue placeholder={gt`Select project`}>
                      {props.selectedProject?.title}
                    </SelectValue>
                  </span>
                </SelectTrigger>
                <SelectPopup align="start" matchTriggerWidth={false} className="min-w-56 max-w-80">
                  {props.projectGroups.length === 1
                    ? props.projectGroups[0]!.projects.map((project) => (
                        <SelectItem
                          key={`${project.environmentId}:${project.id}`}
                          value={`${project.environmentId}:${project.id}`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                            <span className="truncate">{project.title}</span>
                          </span>
                        </SelectItem>
                      ))
                    : props.projectGroups.map((group) => (
                        <SelectGroup key={group.environmentId}>
                          <SelectGroupLabel>{group.environmentLabel}</SelectGroupLabel>
                          {group.projects.map((project) => (
                            <SelectItem
                              key={`${project.environmentId}:${project.id}`}
                              value={`${project.environmentId}:${project.id}`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                                <span className="truncate">{project.title}</span>
                              </span>
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}

          {props.worktrees.length > 0 ? (
            <div className="flex min-w-0 items-center gap-1">
              <div className="min-w-0 max-w-56">
                <Select
                  value={props.effectiveCwd}
                  onValueChange={(value) => {
                    if (value) props.onSelectWorktree(value);
                  }}
                >
                  <SelectTrigger size="compact" aria-label={gt`Select worktree`}>
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <FolderTreeIcon aria-hidden className="size-3.5 shrink-0" />
                      <SelectValue placeholder={gt`Worktree`}>
                        <span dir="ltr" className="truncate">
                          {selectedWorktree
                            ? formatWorktreeLabel(selectedWorktree, messages)
                            : undefined}
                        </span>
                      </SelectValue>
                    </span>
                  </SelectTrigger>
                  <SelectPopup
                    align="start"
                    matchTriggerWidth={false}
                    className="min-w-56 max-w-80"
                  >
                    {props.worktrees.map((worktree) => (
                      <SelectItem key={worktree.path} value={worktree.path}>
                        <span className="flex min-w-0 flex-col">
                          <span dir="ltr" className="truncate text-xs font-medium">
                            {formatWorktreeLabel(worktree, messages)}
                          </span>
                          <span
                            dir="ltr"
                            className="truncate font-mono text-2xs text-muted-foreground"
                          >
                            {worktree.path}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <SharedTooltipTrigger
                label={props.showTreeSidebar ? gt`Hide repository tree` : gt`Show repository tree`}
                render={
                  <Toggle
                    size="sm"
                    variant="outline"
                    pressed={props.showTreeSidebar}
                    onPressedChange={() => props.onToggleTreeSidebar()}
                    aria-label={gt`Toggle repository tree`}
                  />
                }
              >
                <FolderTreeIcon aria-hidden className="size-3.5" />
                <span className="tabular-nums">{props.worktrees.length}</span>
              </SharedTooltipTrigger>

              <SharedTooltipTrigger
                label={
                  props.canCreateWorktree
                    ? gt`Create worktree`
                    : gt`Source control write permission is required to manage worktrees`
                }
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={gt`Create worktree`}
                    disabled={!props.canCreateWorktree}
                    onClick={props.onCreateWorktree}
                  />
                }
              >
                <FolderPlusIcon aria-hidden className="size-3.5" />
              </SharedTooltipTrigger>

              {selectedWorktree &&
              !selectedWorktree.isMain &&
              props.selectedProject !== null &&
              selectedWorktree.path !== props.selectedProject.workspaceRoot ? (
                <SharedTooltipTrigger
                  label={
                    props.canRemoveWorktree
                      ? gt`Remove current worktree`
                      : gt`Source control write permission is required to manage worktrees`
                  }
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={gt`Remove current worktree`}
                      disabled={!props.canRemoveWorktree}
                      onClick={() => props.onRemoveWorktree(selectedWorktree)}
                    />
                  }
                >
                  <Trash2Icon aria-hidden className="size-3.5 text-muted-foreground" />
                </SharedTooltipTrigger>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {props.showFilters ? (
            <>
              <SharedTooltipTrigger
                label={
                  !props.canFetch
                    ? gt`Source control write permission is required to fetch`
                    : !props.hasRemotes
                      ? gt`No remotes configured`
                      : gt`Fetch from remotes`
                }
                render={
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={!props.canFetch || !props.hasRemotes || props.isFetching}
                    onClick={props.onFetch}
                  />
                }
              >
                {props.isFetching ? (
                  <Spinner size="sm" aria-hidden />
                ) : (
                  <CloudDownloadIcon aria-hidden />
                )}
                <span>
                  <T>Fetch</T>
                </span>
              </SharedTooltipTrigger>

              <SharedTooltipTrigger
                label={gt`Refresh Git graph`}
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={gt`Refresh Git graph`}
                    onClick={props.onRefresh}
                  />
                }
              >
                <RefreshIcon refreshing={props.isRefreshing} size="sm" />
              </SharedTooltipTrigger>
            </>
          ) : null}

          {props.hasSelection ? (
            <ToggleGroup
              variant="segmented"
              value={[props.layoutMode]}
              onValueChange={(values) => {
                const next = values[0] as GitGraphLayoutMode | undefined;
                if (next) props.onLayoutModeChange(next);
              }}
              aria-label={gt`Detail pane layout`}
            >
              <SharedTooltipTrigger
                label={gt`Split right`}
                render={
                  <Toggle value="right" aria-label={gt`Split right`}>
                    <Columns2Icon aria-hidden className="size-3.5" />
                  </Toggle>
                }
              />
              <SharedTooltipTrigger
                label={gt`Split bottom`}
                render={
                  <Toggle value="bottom" aria-label={gt`Split bottom`}>
                    <Rows2Icon aria-hidden className="size-3.5" />
                  </Toggle>
                }
              />
              <SharedTooltipTrigger
                label={gt`Fullscreen diff`}
                render={
                  <Toggle value="fullscreen" aria-label={gt`Fullscreen diff`}>
                    <Maximize2Icon aria-hidden className="size-3.5" />
                  </Toggle>
                }
              />
            </ToggleGroup>
          ) : null}
        </div>
      </WorkspacePageHeader>

      {props.showFilters ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/50 px-3 py-1.5">
          <div className="min-w-36 max-w-52">
            <Select
              value={refSelectValue}
              onValueChange={(value) => {
                if (!value || value === ALL_REFS_VALUE) {
                  props.onRefFilterChange(undefined);
                } else {
                  props.onRefFilterChange(value);
                }
              }}
            >
              <SelectTrigger size="compact" aria-label={gt`Filter by branch or ref`}>
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
                  <SelectValue>
                    <span dir="ltr" className="truncate">
                      {refSelectLabel}
                    </span>
                  </SelectValue>
                </span>
              </SelectTrigger>
              <SelectPopup align="start" matchTriggerWidth={false} className="min-w-48 max-w-72">
                <SelectItem value={ALL_REFS_VALUE}>
                  <T>All refs</T>
                </SelectItem>
                {localRefs.length > 0 ? (
                  <SelectGroup>
                    <SelectGroupLabel>
                      <T>Local branches</T>
                    </SelectGroupLabel>
                    {localRefs.map((ref) => (
                      <SelectItem key={ref.fullName} value={ref.name}>
                        <span dir="ltr" className="truncate">
                          {ref.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ) : null}
                {remoteRefs.length > 0 ? (
                  <SelectGroup>
                    <SelectGroupLabel>
                      <T>Remote branches</T>
                    </SelectGroupLabel>
                    {remoteRefs.map((ref) => (
                      <SelectItem key={ref.fullName} value={ref.name}>
                        <span dir="ltr" className="truncate">
                          {ref.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ) : null}
                {tagRefs.length > 0 ? (
                  <SelectGroup>
                    <SelectGroupLabel>
                      <T>Tags</T>
                    </SelectGroupLabel>
                    {tagRefs.map((ref) => (
                      <SelectItem key={ref.fullName} value={ref.name}>
                        <span dir="ltr" className="truncate">
                          {ref.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ) : null}
              </SelectPopup>
            </Select>
          </div>

          <div className="relative min-w-44 max-w-64 flex-1">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              size="compact"
              type="search"
              className="w-full"
              aria-label={gt`Search commits by message or SHA`}
              placeholder={gt`Search message or SHA...`}
              value={props.searchDraft}
              onChange={(event) => props.onSearchDraftChange(event.target.value)}
              style={{ paddingLeft: 28, paddingRight: props.searchDraft ? 24 : undefined }}
            />
            {props.searchDraft ? (
              <Button
                variant="ghost-muted"
                size="icon-micro"
                aria-label={gt`Clear search`}
                className="absolute top-1/2 right-1.5 z-10 -translate-y-1/2"
                onClick={() => props.onSearchDraftChange("")}
              >
                <XIcon aria-hidden />
              </Button>
            ) : null}
          </div>

          <div className="relative min-w-36 max-w-48">
            <UserIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              size="compact"
              type="search"
              className="w-full"
              aria-label={gt`Filter by author`}
              placeholder={gt`Author...`}
              value={props.authorDraft}
              onChange={(event) => props.onAuthorDraftChange(event.target.value)}
              style={{ paddingLeft: 28, paddingRight: props.authorDraft ? 24 : undefined }}
            />
            {props.authorDraft ? (
              <Button
                variant="ghost-muted"
                size="icon-micro"
                aria-label={gt`Clear author filter`}
                className="absolute top-1/2 right-1.5 z-10 -translate-y-1/2"
                onClick={() => props.onAuthorDraftChange("")}
              >
                <XIcon aria-hidden />
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            <Toggle
              variant="outline"
              size="compact"
              pressed={props.includeRemotes}
              onPressedChange={props.onIncludeRemotesChange}
              aria-label={gt`Include remote branches`}
            >
              <GlobeIcon aria-hidden />
              <span>
                <T>Remotes</T>
              </span>
            </Toggle>
            <Toggle
              variant="outline"
              size="compact"
              pressed={props.includeTags}
              onPressedChange={props.onIncludeTagsChange}
              aria-label={gt`Include tags`}
            >
              <TagIcon aria-hidden />
              <span>
                <T>Tags</T>
              </span>
            </Toggle>
          </div>

          {props.hasActiveFilters ? (
            <Button variant="ghost-muted" size="xs" onClick={props.onClearFilters}>
              <XIcon aria-hidden />
              <span>
                <T>Clear filters</T>
              </span>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
