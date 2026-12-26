import type { GitGraphRef, GitGraphWorktree } from "@t3tools/contracts/gitGraph";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  FolderTreeIcon,
  GitBranchIcon,
  MessageSquareIcon,
  TagIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { formatWorktreeLabel, normalizePath } from "./gitGraphPreferences";

function leafName(fullPath: string): string {
  const normalized = normalizePath(fullPath);
  const slashIndex = normalized.lastIndexOf("/");
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

interface GitGraphTreeSidebarProps {
  readonly projectTitle: string;
  readonly projectWorkspaceRoot: string;
  readonly worktrees: ReadonlyArray<GitGraphWorktree>;
  readonly effectiveCwd: string | null;
  readonly refs: ReadonlyArray<GitGraphRef>;
  readonly refFilter: string | undefined;
  readonly threadCountByWorktree: ReadonlyMap<string, number>;
  readonly canCreateWorktree: boolean;
  readonly canRemoveWorktree: boolean;
  readonly onSelectWorktree: (cwd: string) => void;
  readonly onCreateWorktree: () => void;
  readonly onRemoveWorktree: (worktree: GitGraphWorktree) => void;
  readonly onToggleRefFilter: (refName: string | undefined) => void;
}

export function GitGraphTreeSidebar(props: GitGraphTreeSidebarProps) {
  const gt = useGT();
  const messages = useMessages();
  const [worktreesExpanded, setWorktreesExpanded] = useState(true);
  const [branchesExpanded, setBranchesExpanded] = useState(true);
  const [tagsExpanded, setTagsExpanded] = useState(false);

  const normalizedEffectiveCwd = props.effectiveCwd ? normalizePath(props.effectiveCwd) : null;
  const normalizedProjectRoot = normalizePath(props.projectWorkspaceRoot);

  const mainWorktree = props.worktrees.find((wt) => wt.isMain) ?? null;
  const linkedWorktrees = props.worktrees.filter((wt) => !wt.isMain);
  const localRefs = props.refs.filter((ref) => ref.kind === "local").slice(0, 150);
  const tagRefs = props.refs.filter((ref) => ref.kind === "tag").slice(0, 100);

  const renderWorktreeRow = (worktree: GitGraphWorktree, isNested: boolean) => {
    const normalizedPath = normalizePath(worktree.path);
    const isActive = normalizedEffectiveCwd === normalizedPath;
    const isRemovable =
      props.canRemoveWorktree && !worktree.isMain && normalizedPath !== normalizedProjectRoot;
    const threadCount = props.threadCountByWorktree.get(normalizedPath) ?? 0;
    const branchLabel = worktree.branch
      ? worktree.branch
      : worktree.headSha
        ? worktree.headSha.slice(0, 7)
        : gt`Detached`;

    return (
      <div
        key={worktree.path}
        className={cn(
          "group flex items-center gap-1 rounded-md pr-1 transition-colors",
          isActive ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
        )}
      >
        <SharedTooltipTrigger
          label={worktree.path}
          render={
            <button
              type="button"
              onClick={() => props.onSelectWorktree(worktree.path)}
              className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            />
          }
        >
          <span
            aria-hidden
            className={cn(
              "mt-1 size-1.5 shrink-0 rounded-full",
              isActive ? "bg-primary" : "bg-muted-foreground/40",
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1">
              <span
                dir="ltr"
                className={cn(
                  "truncate text-xs",
                  isActive ? "font-semibold text-foreground" : "font-medium text-foreground",
                )}
              >
                {branchLabel}
              </span>
              {worktree.isMain ? (
                <Badge size="sm" variant="secondary" className="shrink-0">
                  <T>main</T>
                </Badge>
              ) : null}
              {threadCount > 0 ? (
                <Badge size="sm" variant="outline" className="shrink-0">
                  <MessageSquareIcon aria-hidden className="size-2.5" />
                  <span>{threadCount}</span>
                </Badge>
              ) : null}
            </span>
            <span dir="ltr" className="truncate font-mono text-2xs text-muted-foreground">
              {isNested ? leafName(worktree.path) : formatWorktreeLabel(worktree, messages)}
            </span>
          </span>
        </SharedTooltipTrigger>

        {isRemovable ? (
          <span className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <SharedTooltipTrigger
              label={gt`Remove worktree`}
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Remove worktree`}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onRemoveWorktree(worktree);
                  }}
                />
              }
            >
              <Trash2Icon aria-hidden className="size-3 text-muted-foreground" />
            </SharedTooltipTrigger>
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <aside
      aria-label={gt`Repository tree`}
      className="flex w-60 shrink-0 flex-col border-r border-border/60 bg-background/60"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-2">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <FolderGit2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{props.projectTitle}</span>
        </span>
        <Badge size="sm" variant="secondary" className="shrink-0">
          <span className="tabular-nums">{props.worktrees.length}</span>
        </Badge>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-2 p-2">
          <div>
            <div className="flex items-center justify-between gap-1 px-1 py-0.5">
              <button
                type="button"
                onClick={() => setWorktreesExpanded((open) => !open)}
                className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-2xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                {worktreesExpanded ? (
                  <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
                ) : (
                  <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
                )}
                <FolderTreeIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">
                  <T>Worktrees</T>
                </span>
                <span className="ml-auto font-mono text-2xs tabular-nums text-muted-foreground/80">
                  {props.worktrees.length}
                </span>
              </button>

              <SharedTooltipTrigger
                label={
                  props.canCreateWorktree
                    ? gt`Create worktree`
                    : gt`Source control write permission is required to manage worktrees`
                }
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Create worktree`}
                    disabled={!props.canCreateWorktree}
                    onClick={props.onCreateWorktree}
                  />
                }
              >
                <FolderPlusIcon aria-hidden className="size-3" />
              </SharedTooltipTrigger>
            </div>

            {worktreesExpanded ? (
              <div className="mt-0.5 space-y-0.5">
                {mainWorktree ? renderWorktreeRow(mainWorktree, false) : null}
                {linkedWorktrees.length > 0 ? (
                  <div className="ml-3 space-y-0.5 border-l border-border/60 pl-2">
                    {linkedWorktrees.map((wt) => renderWorktreeRow(wt, true))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {localRefs.length > 0 ? (
            <div>
              <button
                type="button"
                onClick={() => setBranchesExpanded((open) => !open)}
                className="flex w-full items-center gap-1 rounded px-2 py-1 text-2xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                {branchesExpanded ? (
                  <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
                ) : (
                  <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
                )}
                <GitBranchIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">
                  <T>Local branches</T>
                </span>
                <span className="ml-auto font-mono text-2xs tabular-nums text-muted-foreground/80">
                  {localRefs.length}
                </span>
              </button>

              {branchesExpanded ? (
                <div className="mt-0.5 ml-3 space-y-0.5 border-l border-border/60 pl-2">
                  {localRefs.map((ref) => {
                    const isFiltered = props.refFilter === ref.name;
                    return (
                      <button
                        key={ref.fullName}
                        type="button"
                        onClick={() => props.onToggleRefFilter(isFiltered ? undefined : ref.name)}
                        className={cn(
                          "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          isFiltered
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-foreground/90 hover:bg-accent/50",
                        )}
                      >
                        <GitBranchIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                        <span dir="ltr" className="min-w-0 flex-1 truncate">
                          {ref.name}
                        </span>
                        {ref.worktreePath ? (
                          <FolderTreeIcon
                            aria-hidden
                            className="size-3 shrink-0 text-muted-foreground/75"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {tagRefs.length > 0 ? (
            <div>
              <button
                type="button"
                onClick={() => setTagsExpanded((open) => !open)}
                className="flex w-full items-center gap-1 rounded px-2 py-1 text-2xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                {tagsExpanded ? (
                  <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
                ) : (
                  <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
                )}
                <TagIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">
                  <T>Tags</T>
                </span>
                <span className="ml-auto font-mono text-2xs tabular-nums text-muted-foreground/80">
                  {tagRefs.length}
                </span>
              </button>

              {tagsExpanded ? (
                <div className="mt-0.5 ml-3 space-y-0.5 border-l border-border/60 pl-2">
                  {tagRefs.map((ref) => {
                    const isFiltered = props.refFilter === ref.name;
                    return (
                      <button
                        key={ref.fullName}
                        type="button"
                        onClick={() => props.onToggleRefFilter(isFiltered ? undefined : ref.name)}
                        className={cn(
                          "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          isFiltered
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-foreground/90 hover:bg-accent/50",
                        )}
                      >
                        <TagIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                        <span dir="ltr" className="min-w-0 flex-1 truncate">
                          {ref.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </aside>
  );
}
