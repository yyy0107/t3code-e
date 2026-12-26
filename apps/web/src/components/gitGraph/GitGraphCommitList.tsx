import {
  getGitGraphLaneColor,
  type GitGraphLayout,
  type GitGraphLayoutRow,
  type GitGraphThreadBadge,
} from "@t3tools/client-runtime/git-graph-layout";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GitGraphRef, GitGraphWorkingTreeSummary } from "@t3tools/contracts/gitGraph";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { T, useGT, useMessages, Var, part, plural } from "gt-react";
import { FolderTreeIcon, GitBranchIcon, GlobeIcon, MessageSquareIcon, TagIcon } from "lucide-react";
import { memo, useRef, type CSSProperties } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { GIT_GRAPH_ROW_HEIGHT, GitGraphSwimlane } from "./GitGraphSwimlane";

export type GitGraphSelection =
  | { readonly kind: "working-tree" }
  | { readonly kind: "commit"; readonly sha: string }
  | null;

interface GitGraphCommitListProps {
  readonly environmentId: EnvironmentId;
  readonly layout: GitGraphLayout;
  readonly workingTreeSummary: GitGraphWorkingTreeSummary | null;
  readonly threadsByCommit: ReadonlyMap<string, ReadonlyArray<GitGraphThreadBadge>>;
  readonly selection: GitGraphSelection;
  readonly onSelectWorkingTree: () => void;
  readonly onSelectCommit: (sha: string) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly hasMore: boolean;
  readonly isLoadingMore: boolean;
  readonly onLoadMore: () => void;
}

function visibleRefsForCommit(refs: ReadonlyArray<GitGraphRef>): ReadonlyArray<GitGraphRef> {
  // Collapse standalone HEAD when a current branch already carries the HEAD indicator.
  const hasCurrentBranch = refs.some((ref) => ref.kind === "local" && ref.isCurrent);
  return refs.filter((ref) => !(hasCurrentBranch && ref.kind === "head"));
}

const RefPill = memo(function RefPill({
  refItem,
  laneColor,
}: {
  readonly refItem: GitGraphRef;
  readonly laneColor: string;
}) {
  const gt = useGT();
  const isHead = refItem.kind === "head" || refItem.isCurrent;
  const variant = isHead
    ? "default"
    : refItem.kind === "tag"
      ? "warning"
      : refItem.kind === "remote"
        ? "outline"
        : "label";

  const pill = (
    <Badge
      size="sm"
      variant={variant}
      style={variant === "label" ? ({ "--label": laneColor } as CSSProperties) : undefined}
      className="max-w-36 shrink-0"
    >
      {refItem.kind === "tag" ? (
        <TagIcon aria-hidden className="size-2.5" />
      ) : refItem.kind === "remote" ? (
        <GlobeIcon aria-hidden className="size-2.5" />
      ) : (
        <GitBranchIcon aria-hidden className="size-2.5" />
      )}
      <span dir="ltr" className="truncate">
        {refItem.name}
      </span>
      {refItem.worktreePath ? <FolderTreeIcon aria-hidden className="size-2.5 opacity-80" /> : null}
    </Badge>
  );

  if (refItem.worktreePath) {
    return (
      <SharedTooltipTrigger label={gt`Worktree: ${{ path: refItem.worktreePath }}`} render={pill} />
    );
  }
  return pill;
});

const CommitRow = memo(function CommitRow({
  row,
  maxLanes,
  workingTreeSummary,
  threads,
  isSelected,
  nowMs,
  onSelectWorkingTree,
  onSelectCommit,
  onOpenThread,
}: {
  readonly row: GitGraphLayoutRow;
  readonly maxLanes: number;
  readonly workingTreeSummary: GitGraphWorkingTreeSummary | null;
  readonly threads: ReadonlyArray<GitGraphThreadBadge> | undefined;
  readonly isSelected: boolean;
  readonly nowMs: number;
  readonly onSelectWorkingTree: () => void;
  readonly onSelectCommit: (sha: string) => void;
  readonly onOpenThread: (threadId: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();

  if (row.kind === "working-tree") {
    const staged = workingTreeSummary?.stagedCount ?? 0;
    const unstaged = workingTreeSummary?.unstagedCount ?? 0;
    const untracked = workingTreeSummary?.untrackedCount ?? 0;
    const total = workingTreeSummary?.totalCount ?? 0;
    const insertions = workingTreeSummary?.insertions ?? 0;
    const deletions = workingTreeSummary?.deletions ?? 0;

    return (
      <div
        role="option"
        tabIndex={0}
        aria-selected={isSelected}
        onClick={onSelectWorkingTree}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelectWorkingTree();
          }
        }}
        className={cn(
          "flex h-[34px] cursor-pointer items-center gap-2 border-b border-border/40 pr-3 text-xs outline-none transition-colors select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isSelected ? "bg-accent text-accent-foreground" : "bg-warning/5 hover:bg-accent/50",
        )}
      >
        <GitGraphSwimlane row={row} maxLanes={maxLanes} />
        <span className="truncate font-medium text-warning-foreground">
          <T>Uncommitted changes</T>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {staged > 0 ? (
            <Badge size="sm" variant="success">
              {gt`${{ count: staged }} staged`}
            </Badge>
          ) : null}
          {unstaged > 0 ? (
            <Badge size="sm" variant="warning">
              {gt`${{ count: unstaged }} unstaged`}
            </Badge>
          ) : null}
          {untracked > 0 ? (
            <Badge size="sm" variant="secondary">
              {gt`${{ count: untracked }} untracked`}
            </Badge>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2 font-mono text-2xs tabular-nums">
          {insertions > 0 ? <span className="text-success-foreground">+{insertions}</span> : null}
          {deletions > 0 ? <span className="text-destructive-foreground">-{deletions}</span> : null}
          <span className="text-muted-foreground">
            {gt`${plural(
              { count: total },
              { one: part`${{ count: total }} file`, other: part`${{ count: total }} files` },
            )}`}
          </span>
        </div>
      </div>
    );
  }

  const commit = row.commit;
  if (!commit) return null;
  const laneColor = getGitGraphLaneColor(row.colorIndex);
  const refs = visibleRefsForCommit(commit.refs);
  const relativeTime = formatRelativeTimeLabel(commit.authorDate, messages, nowMs);

  return (
    <div
      role="option"
      tabIndex={0}
      aria-selected={isSelected}
      onClick={() => onSelectCommit(commit.sha)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelectCommit(commit.sha);
        }
      }}
      className={cn(
        "flex h-[34px] cursor-pointer items-center gap-2 pr-3 text-xs outline-none transition-colors select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        isSelected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
      )}
    >
      <GitGraphSwimlane row={row} maxLanes={maxLanes} />

      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        {refs.map((refItem) => (
          <RefPill key={refItem.fullName} refItem={refItem} laneColor={laneColor} />
        ))}

        {threads && threads.length > 0
          ? threads.slice(0, 2).map((thread) => (
              <SharedTooltipTrigger
                key={thread.threadId}
                label={gt`Open thread: ${{ title: thread.title }}`}
                render={
                  <Button
                    size="micro"
                    variant="secondary"
                    className="max-w-32 shrink-0"
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenThread(thread.threadId);
                    }}
                  />
                }
              >
                <MessageSquareIcon aria-hidden />
                <span dir="auto" className="truncate">
                  {thread.title}
                </span>
              </SharedTooltipTrigger>
            ))
          : null}

        {threads && threads.length > 2 ? (
          <Badge size="sm" variant="secondary">
            +<Var>{threads.length - 2}</Var>
          </Badge>
        ) : null}

        <span
          dir="auto"
          className={cn(
            "min-w-0 flex-1 truncate text-xs",
            row.isHead ? "font-semibold text-foreground" : "text-foreground",
          )}
        >
          {commit.subject}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-3 text-2xs text-muted-foreground">
        <span className="hidden max-w-28 truncate md:inline">{commit.authorName}</span>
        <span className="hidden w-14 shrink-0 text-right tabular-nums sm:inline">
          {relativeTime}
        </span>
        <span
          dir="ltr"
          className="w-15 shrink-0 text-right font-mono text-2xs tabular-nums text-muted-foreground/85"
        >
          {commit.shortSha}
        </span>
      </div>
    </div>
  );
});

export function GitGraphCommitList(props: GitGraphCommitListProps) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(nowMinute.endsWith("Z") ? nowMinute : `${nowMinute}:00Z`);
  const listRef = useRef<LegendListRef | null>(null);

  const onSelectWorkingTree = useStableCallback(props.onSelectWorkingTree);
  const onSelectCommit = useStableCallback(props.onSelectCommit);
  const onOpenThread = useStableCallback(props.onOpenThread);
  const onLoadMore = useStableCallback(props.onLoadMore);

  const selectedKey =
    props.selection?.kind === "working-tree"
      ? "__working_tree__"
      : props.selection?.kind === "commit"
        ? props.selection.sha
        : null;

  const extraData = {
    selectedKey,
    maxLanes: props.layout.maxLanes,
    workingTreeSummary: props.workingTreeSummary,
    threadsByCommit: props.threadsByCommit,
    nowMs,
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (props.layout.rows.length === 0) return;
    event.preventDefault();
    const currentIndex = selectedKey
      ? props.layout.rows.findIndex((row) => row.id === selectedKey)
      : -1;
    const nextIndex =
      event.key === "ArrowDown"
        ? Math.min(props.layout.rows.length - 1, currentIndex + 1)
        : Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1);
    const nextRow = props.layout.rows[nextIndex];
    if (!nextRow) return;
    if (nextRow.kind === "working-tree") {
      onSelectWorkingTree();
    } else if (nextRow.commit) {
      onSelectCommit(nextRow.commit.sha);
    }
    void listRef.current?.scrollIndexIntoView({ index: nextIndex, animated: false });
  };

  return (
    <div
      role="listbox"
      aria-label={gt`Commit history`}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onKeyDown={handleKeyDown}
    >
      <LegendList<GitGraphLayoutRow>
        ref={listRef}
        data={props.layout.rows}
        keyExtractor={(row) => row.id}
        extraData={extraData}
        estimatedItemSize={GIT_GRAPH_ROW_HEIGHT}
        drawDistance={480}
        onEndReachedThreshold={0.35}
        onEndReached={() => {
          if (props.hasMore && !props.isLoadingMore) {
            onLoadMore();
          }
        }}
        className="min-h-0 flex-1 overflow-x-hidden overscroll-y-contain"
        renderItem={({ item: row }) => (
          <CommitRow
            row={row}
            maxLanes={props.layout.maxLanes}
            workingTreeSummary={props.workingTreeSummary}
            threads={row.commit ? props.threadsByCommit.get(row.commit.sha) : undefined}
            isSelected={selectedKey === row.id}
            nowMs={nowMs}
            onSelectWorkingTree={onSelectWorkingTree}
            onSelectCommit={onSelectCommit}
            onOpenThread={onOpenThread}
          />
        )}
        ListFooterComponent={
          props.hasMore || props.isLoadingMore ? (
            <div className="flex items-center justify-center border-t border-border/40 py-2.5">
              {props.isLoadingMore ? (
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Spinner size="sm" aria-hidden />
                  <T>Loading more commits...</T>
                </span>
              ) : (
                <Button variant="outline" size="xs" onClick={onLoadMore}>
                  <T>Load more commits</T>
                </Button>
              )}
            </div>
          ) : null
        }
      />
    </div>
  );
}
