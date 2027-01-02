import { useDraggable } from "@dnd-kit/core";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  sideThreadKindOf,
  sideThreadOpenIntentOf,
  type SideThreadKind,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { attentionFilter } from "@t3tools/client-runtime/state/thread-list";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  attentionReasonLabels,
  type AttentionReason,
} from "@t3tools/client-runtime/state/thread-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowUpLeftIcon, BotIcon, MessageSquareIcon } from "lucide-react";
import {
  memo,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { createStore, useStore } from "zustand";

import { cn, isMacPlatform } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useQuietThreadShell, useQuietThreadShellSelector } from "../../state/entities";
import { textDirection } from "../../textDirection";
import { ActivityShimmerOverlay } from "../chat/TimelineRowParts";
import { makeWorkspaceFileDropHandlers } from "../chat/workspaceFileDrop";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  resolveSidebarRowAccessibility,
  setFileDragActive,
  useSidebarRowSubscriptionLease,
} from "../Sidebar.logic";
import { ThreadSearchMatchExcerpt } from "../ThreadSearchMatch";
import { ThreadSearchPullRequestNumber } from "../ThreadStatusIndicators";
import { SidebarMenuButton } from "../ui/sidebar";
import { RelativeTimeLabel, SidebarSearchResultRow } from "./SidebarThreadRow";

type RowProps = ComponentProps<typeof SidebarSearchResultRow>;
type ChildSearchResultKind = Exclude<SideThreadKind, "linked">;

const scrollHighlightedResultIntoView = (node: HTMLLIElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

const selectThreadTitle = (shell: EnvironmentThreadShell | null): string | null =>
  shell?.title ?? null;

function resolveSearchResultChildKind(
  thread: EnvironmentThreadShell,
): ChildSearchResultKind | null {
  const kind = sideThreadKindOf({
    lineage: thread.lineage,
    creationSource: thread.source?.creationSource,
  });
  if (kind !== null) return kind;
  if (thread.delegatedFrom != null) return "subagent";
  return null;
}

function resolveChildParentRef(thread: EnvironmentThreadShell): ScopedThreadRef | null {
  if (thread.lineage.parentThreadId !== null) {
    return scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId);
  }
  if (thread.delegatedFrom != null) {
    return scopeThreadRef(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId);
  }
  return null;
}

function resolveProvidedParentTitle(
  threadKey: string,
  parentRef: ScopedThreadRef | null,
  parentTitleByChildKey: ReadonlyMap<string, string> | undefined,
  threadsByKey: ReadonlyMap<string, Pick<EnvironmentThreadShell, "title">> | undefined,
): string | null {
  const explicit = parentTitleByChildKey?.get(threadKey)?.trim();
  if (explicit) return explicit;
  if (parentRef !== null) {
    const parentTitle = threadsByKey?.get(scopedThreadKey(parentRef))?.title.trim();
    if (parentTitle) return parentTitle;
  }
  return null;
}

function ChildThreadKindIcon(props: { kind: ChildSearchResultKind }) {
  const Icon = props.kind === "side-chat" ? MessageSquareIcon : BotIcon;
  return (
    <Icon
      aria-hidden
      data-slot="search-result-child-kind-icon"
      data-child-kind={props.kind}
      className="size-3.5 shrink-0 text-icon-muted"
    />
  );
}

interface ChildSearchRowProps extends Omit<RowProps, "thread" | "onSelect"> {
  thread: EnvironmentThreadShell;
  childKind: ChildSearchResultKind;
  parentTitle: string | null;
  onSelect: RowProps["onSelect"];
  onOpenChildThread?:
    | ((thread: EnvironmentThreadShell, intent: SideThreadOpenIntent) => void)
    | undefined;
}

function ChildParentLabel(props: { id: string; parentTitle: string }) {
  return (
    <span
      id={props.id}
      data-slot="search-result-parent"
      dir="auto"
      className="min-w-0 truncate text-xs text-muted-foreground/75"
    >
      <T context="parent thread label for a side-chat or subagent search result">
        in <Var>{props.parentTitle}</Var>
      </T>
    </span>
  );
}

function ChildSearchExcerpt(props: {
  searchMatch: RowProps["searchMatch"];
  searchMatchQuery: string;
  searchQuery: string;
}) {
  return props.searchMatch ? (
    <ThreadSearchMatchExcerpt
      match={{
        source: props.searchMatch.source,
        snippet: props.searchMatch.snippet,
        query: props.searchMatchQuery || props.searchQuery,
      }}
    />
  ) : null;
}

const SidebarChildSearchResultRow = memo(function SidebarChildSearchResultRow(
  props: ChildSearchRowProps,
) {
  const gt = useGT();
  const liveThread =
    useQuietThreadShell(scopeThreadRef(props.thread.environmentId, props.thread.id)) ??
    props.thread;
  const fallbackParentTitle = useQuietThreadShellSelector(
    props.parentTitle === null ? resolveChildParentRef(liveThread) : null,
    selectThreadTitle,
  );
  const parentTitle =
    props.parentTitle ??
    (fallbackParentTitle?.trim() || null) ??
    (liveThread.delegatedFrom?.title.trim() || null);
  const kindLabel =
    props.childKind === "side-chat"
      ? gt({ context: "thread kind" })`Side chat`
      : gt({ context: "thread kind" })`Subagent`;
  const threadRef = scopeThreadRef(liveThread.environmentId, liveThread.id);
  const handleOpen = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (props.onOpenChildThread) {
      const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
      props.onOpenChildThread(liveThread, sideThreadOpenIntentOf(event, isMac));
      return;
    }
    props.onSelect(liveThread);
  };
  const handleMouseDown = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.button === 1) event.preventDefault();
  };
  const handleAuxClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.button !== 1) return;
    event.preventDefault();
    handleOpen(event);
  };

  if (props.attentionLabel) {
    const accessibility = resolveSidebarRowAccessibility({
      title: liveThread.title,
      statusLabel: [kindLabel, props.attentionLabel].join(", "),
      projectDisplayName: props.projectDisplayName,
      isActive: props.isRouteActive,
    });
    const parentId = `${props.resultId}-parent`;
    const contextId = `${props.resultId}-context`;
    return (
      <li
        role="presentation"
        ref={props.scrollIntoView ? scrollHighlightedResultIntoView : undefined}
      >
        <button
          type="button"
          id={props.resultId}
          role="option"
          tabIndex={-1}
          aria-selected={props.isHighlighted}
          aria-current={accessibility.current}
          aria-label={accessibility.label}
          aria-describedby={parentTitle ? `${parentId} ${contextId}` : contextId}
          onMouseMove={() => props.onHighlight(props.resultIndex)}
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={handleMouseDown}
          onClick={handleOpen}
          onAuxClick={handleAuxClick}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onContextMenu(
              threadRef,
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            );
          }}
          className={cn(
            "flex w-full flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left text-sm text-sidebar-foreground hover:bg-sidebar-row-hover",
            (props.isHighlighted || props.isRouteActive) && "bg-sidebar-row-active",
            props.isKeyboardHighlighted && "ring-2 ring-inset ring-ring",
          )}
        >
          <span className="flex w-full items-center gap-1.5">
            <ChildThreadKindIcon kind={props.childKind} />
            <span
              dir={textDirection(liveThread.title)}
              className="min-w-0 flex-1 truncate font-medium"
            >
              {liveThread.title}
            </span>
            {props.jumpLabel ? (
              <kbd className="text-xs text-muted-foreground">{props.jumpLabel}</kbd>
            ) : null}
          </span>
          {parentTitle ? <ChildParentLabel id={parentId} parentTitle={parentTitle} /> : null}
          <span className="flex w-full items-center gap-2 text-xs">
            <span className="shrink-0 text-sidebar-foreground">{props.attentionLabel}</span>
            <span id={contextId} dir="auto" className="truncate text-sidebar-muted-foreground">
              {[props.projectDisplayName ?? props.project?.title, props.environmentLabel]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <ChildSearchExcerpt
            searchMatch={props.searchMatch}
            searchMatchQuery={props.searchMatchQuery ?? ""}
            searchQuery={props.searchQuery}
          />
        </button>
      </li>
    );
  }

  return (
    <LiveChildSearchResult
      {...props}
      thread={liveThread}
      parentTitle={parentTitle}
      kindLabel={kindLabel}
      onOpen={handleOpen}
      onMouseDown={handleMouseDown}
      onAuxClick={handleAuxClick}
    />
  );
});

function LiveChildSearchResult(
  props: Omit<ChildSearchRowProps, "parentTitle"> & {
    parentTitle: string | null;
    kindLabel: string;
    onOpen: (event: ReactMouseEvent<HTMLButtonElement>) => void;
    onMouseDown: (event: ReactMouseEvent<HTMLButtonElement>) => void;
    onAuxClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  },
) {
  const { thread, parentTitle } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const accessibility = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel: props.kindLabel,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isRouteActive,
  });
  const { listeners: dragListeners, setNodeRef: setDragNodeRef } = useDraggable({
    id: scopedThreadKey(threadRef),
  });
  const { leaseLiveStatus, rowRef: leaseRowRef } = useSidebarRowSubscriptionLease(
    props.isHighlighted || props.isRouteActive,
  );
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const rowRef = (row: HTMLElement | null) => {
    setDragNodeRef(row);
    return leaseRowRef(row);
  };
  const projectIconFallbacks = props.projectIconFallbacks ?? [];
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const onFileDropThreads = props.onFileDropThreads;
  const fileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: (active) => setFileDragActive(setIsFileDragOver, active),
    addFiles: (files) => {
      onFileDropThreads(threadRef, files);
    },
    addFolders: () => {},
  });
  const parentId = `${props.resultId}-parent`;
  const prId = `${props.resultId}-pr`;

  return (
    <li
      ref={props.scrollIntoView ? scrollHighlightedResultIntoView : undefined}
      role="presentation"
      className="list-none"
      {...fileDropHandlers}
    >
      <button
        ref={rowRef}
        id={props.resultId}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={props.isHighlighted}
        aria-current={accessibility.current}
        aria-describedby={parentTitle ? `${parentId} ${prId}` : prId}
        aria-label={accessibility.label}
        {...dragListeners}
        onMouseMove={() => props.onHighlight(props.resultIndex)}
        onPointerDown={(event) => {
          dragListeners?.onPointerDown?.(event);
          event.preventDefault();
        }}
        onMouseDown={props.onMouseDown}
        onClick={props.onOpen}
        onAuxClick={props.onAuxClick}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            threadRef,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className={cn(
          "group/sidebar-row flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none",
          props.isHighlighted || props.isRouteActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          props.isKeyboardHighlighted && "ring-2 ring-inset ring-ring",
          props.isHighlighted &&
            "forced-colors:outline-solid forced-colors:outline-2 forced-colors:-outline-offset-2",
          isFileDragOver && "ring-1 ring-inset ring-primary/70",
          isFileDragOver && !props.isRouteActive && "bg-sidebar-row-hover",
        )}
      >
        {props.project ? (
          <ProjectFavicon
            project={props.project}
            fallbackProjects={projectIconFallbacks}
            className={cn(
              "size-4 shrink-0 transition-opacity",
              props.isSettled &&
                !props.isRouteActive &&
                !props.isHighlighted &&
                "opacity-40 grayscale group-hover/sidebar-row:opacity-100 group-hover/sidebar-row:grayscale-0",
            )}
          />
        ) : null}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <ChildThreadKindIcon kind={props.childKind} />
            <span
              ref={isRegeneratingTitle ? observeVisibleAnimation : undefined}
              className={cn(
                "min-w-0 flex-1 truncate",
                props.isSettled ? "font-normal" : "font-medium",
                isRegeneratingTitle
                  ? "relative text-muted-foreground"
                  : props.isSettled && !props.isHighlighted && !props.isRouteActive
                    ? "text-secondary-label/70 group-hover/sidebar-row:text-foreground"
                    : "text-foreground",
              )}
              dir={textDirection(thread.title)}
            >
              {thread.title}
              {isRegeneratingTitle ? (
                <ActivityShimmerOverlay className="truncate">{thread.title}</ActivityShimmerOverlay>
              ) : null}
            </span>
            <span id={prId} className="contents">
              <ThreadSearchPullRequestNumber
                thread={thread}
                query={props.searchQuery}
                enabled={leaseLiveStatus}
                settled={props.isSettled}
              />
            </span>
            <span className="min-w-8 shrink-0 text-right text-xs text-muted-foreground/55 tabular-nums">
              <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
            </span>
          </span>
          {parentTitle ? <ChildParentLabel id={parentId} parentTitle={parentTitle} /> : null}
          <ChildSearchExcerpt
            searchMatch={props.searchMatch}
            searchMatchQuery={props.searchMatchQuery ?? ""}
            searchQuery={props.searchQuery}
          />
        </span>
      </button>
    </li>
  );
}

/** Kept outside React state so moving the highlight renders the results, not the whole sidebar. */
export const createSearchHighlight = () =>
  createStore(() => ({
    /** The highlighted result, by key so rows that arrive late do not move it under Enter. */
    key: null as string | null,
    isKeyboard: false,
    scrollIntoView: true,
  }));

export type SearchHighlight = ReturnType<typeof createSearchHighlight>;

/** The first thread result stands in for a missing highlight; recent searches have none. */
export const activeSearchResultIndex = (
  keys: ReadonlyArray<string>,
  key: string | null,
  isRecent: boolean,
) => {
  const index = key === null ? -1 : keys.indexOf(key);
  return isRecent ? index : Math.max(0, index);
};

export const searchResultElementId = (index: number) => `sidebar-thread-search-result-${index}`;

const scrollRecentSearchIntoView = (node: HTMLElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

export function SidebarRecentSearches(props: {
  queries: ReadonlyArray<string>;
  highlight: SearchHighlight;
  onHighlight: (index: number) => void;
  onSelect: (query: string) => void;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.queries, key, true),
  );
  const isKeyboard = useStore(props.highlight, (state) => state.isKeyboard);
  return (
    <ul
      id="sidebar-thread-search-results"
      role="listbox"
      aria-label={gt`Recent searches`}
      className="flex flex-col gap-px"
    >
      {props.queries.map((query, index) => (
        <li
          key={query}
          role="presentation"
          className="group/recent-search"
          ref={index === 0 ? scrollRecentSearchIntoView : undefined}
        >
          <SidebarMenuButton
            type="button"
            role="option"
            tabIndex={-1}
            id={searchResultElementId(index)}
            aria-selected={activeIndex === index}
            isActive={activeIndex === index}
            ref={activeIndex === index && isKeyboard ? scrollRecentSearchIntoView : undefined}
            onMouseMove={() => props.onHighlight(index)}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => props.onSelect(query)}
          >
            <span className="min-w-0 flex-1 truncate" dir={textDirection(query) ?? "auto"}>
              {query}
            </span>
            <ArrowUpLeftIcon
              aria-hidden
              className={cn(
                "size-3.5 rtl:-scale-x-100",
                activeIndex !== index && "opacity-60 group-hover/recent-search:opacity-100",
              )}
            />
          </SidebarMenuButton>
        </li>
      ))}
    </ul>
  );
}

const EMPTY_PROVIDER_ENTRIES: RowProps["providerEntryByInstanceId"] = new Map();

export function SidebarThreadSearchResults({
  listRef,
  ...props
}: {
  listRef: RefObject<HTMLUListElement | null>;
  results: ReadonlyArray<EnvironmentThreadShell>;
  attentionReasons: ReadonlyMap<string, AttentionReason> | null;
  jumpLabels: ReadonlyMap<string, string> | null;
  resultKeys: ReadonlyArray<string>;
  highlight: SearchHighlight;
  /** A highlight that left the results, which scrolls into view if it comes back. */
  lostHighlightKey: string | null;
  routeThreadKey: string | null;
  settledThreadKeys: ReadonlySet<string>;
  projectByKey: ReadonlyMap<string, NonNullable<RowProps["project"]>>;
  projectIconFallbacksByKey: ReadonlyMap<string, NonNullable<RowProps["projectIconFallbacks"]>>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  environmentLabelById: ReadonlyMap<string, string>;
  environmentMachineById: ReadonlyMap<string, RowProps["environmentMachine"]>;
  providerEntriesByEnvironment: ReadonlyMap<string, RowProps["providerEntryByInstanceId"]>;
  matchByKey: ReadonlyMap<string, NonNullable<RowProps["searchMatch"]>>;
  parentTitleByChildKey?: ReadonlyMap<string, string> | undefined;
  threadsByKey?: ReadonlyMap<string, Pick<EnvironmentThreadShell, "title">> | undefined;
  searchQuery: string;
  searchMatchQuery: string;
  /** The pointer moved over, pressed or scrolled the results, even on the highlighted one. */
  onInteract: (() => void) | undefined;
  onHighlight: RowProps["onHighlight"];
  onSelect: RowProps["onSelect"];
  onOpenChildThread?:
    | ((thread: EnvironmentThreadShell, intent: SideThreadOpenIntent) => void)
    | undefined;
  onContextMenu: RowProps["onContextMenu"];
  onFileDropThreads: RowProps["onFileDropThreads"];
}) {
  const gt = useGT();
  const messages = useMessages();
  const highlight = useStore(props.highlight);
  const activeIndex = activeSearchResultIndex(props.resultKeys, highlight.key, false);
  const scrollIntoView = highlight.scrollIntoView || highlight.key === props.lostHighlightKey;
  return (
    <ul
      ref={listRef}
      id="sidebar-thread-search-results"
      role="listbox"
      aria-label={
        props.attentionReasons ? messages(attentionFilter.label) : gt`Thread search results`
      }
      className="flex flex-col gap-px"
      onMouseMove={props.onInteract}
      onPointerDown={props.onInteract}
      onWheel={props.onInteract}
    >
      {props.results.map((thread, index) => {
        const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        const reason = props.attentionReasons?.get(threadKey);
        const projectKey = `${thread.environmentId}:${thread.projectId}`;
        const isHighlighted = activeIndex === index;
        const searchMatch =
          props.matchByKey.get(
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
          ) ?? null;
        const hasPullRequest =
          thread.linkedPullRequest != null ||
          thread.branchPullRequest != null ||
          (thread.pullRequests?.length ?? 0) > 0;
        const attentionLabel = reason ? messages(attentionReasonLabels[reason]) : null;
        const jumpLabel = props.jumpLabels?.get(threadKey) ?? null;
        const isSettled = props.settledThreadKeys.has(threadKey);
        const project = props.projectByKey.get(projectKey) ?? null;
        const projectIconFallbacks = props.projectIconFallbacksByKey.get(projectKey);
        const projectDisplayName = props.projectDisplayNameByKey.get(projectKey) ?? null;
        const environmentLabel = props.environmentLabelById.get(thread.environmentId) ?? null;
        const environmentMachine =
          props.environmentMachineById.get(thread.environmentId) ?? "server";
        const providerEntryByInstanceId =
          props.providerEntriesByEnvironment.get(thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES;
        const isKeyboardHighlighted = isHighlighted && highlight.isKeyboard;
        const rowScrollIntoView = isHighlighted && scrollIntoView;
        const isRouteActive = props.routeThreadKey === threadKey;
        const resultId = searchResultElementId(index);
        // Rows get only the queries they show, so typing does not render the others.
        const rowSearchQuery = hasPullRequest ? props.searchQuery : "";
        const rowSearchMatchQuery = searchMatch ? props.searchMatchQuery : "";
        const childKind = resolveSearchResultChildKind(thread);
        if (childKind !== null) {
          const parentTitle = resolveProvidedParentTitle(
            threadKey,
            resolveChildParentRef(thread),
            props.parentTitleByChildKey,
            props.threadsByKey,
          );
          return (
            <SidebarChildSearchResultRow
              key={threadKey}
              attentionLabel={attentionLabel}
              jumpLabel={jumpLabel}
              isSettled={isSettled}
              thread={thread}
              project={project}
              projectIconFallbacks={projectIconFallbacks}
              projectDisplayName={projectDisplayName}
              environmentLabel={environmentLabel}
              environmentMachine={environmentMachine}
              providerEntryByInstanceId={providerEntryByInstanceId}
              isHighlighted={isHighlighted}
              isKeyboardHighlighted={isKeyboardHighlighted}
              scrollIntoView={rowScrollIntoView}
              isRouteActive={isRouteActive}
              resultId={resultId}
              resultIndex={index}
              searchMatch={searchMatch}
              searchQuery={rowSearchQuery}
              searchMatchQuery={rowSearchMatchQuery}
              onHighlight={props.onHighlight}
              onSelect={props.onSelect}
              onContextMenu={props.onContextMenu}
              onFileDropThreads={props.onFileDropThreads}
              childKind={childKind}
              parentTitle={parentTitle}
              onOpenChildThread={props.onOpenChildThread}
            />
          );
        }
        return (
          <SidebarSearchResultRow
            key={threadKey}
            attentionLabel={attentionLabel}
            jumpLabel={jumpLabel}
            isSettled={isSettled}
            thread={thread}
            project={project}
            projectIconFallbacks={projectIconFallbacks}
            projectDisplayName={projectDisplayName}
            environmentLabel={environmentLabel}
            environmentMachine={environmentMachine}
            providerEntryByInstanceId={providerEntryByInstanceId}
            isHighlighted={isHighlighted}
            isKeyboardHighlighted={isKeyboardHighlighted}
            scrollIntoView={rowScrollIntoView}
            isRouteActive={isRouteActive}
            resultId={resultId}
            resultIndex={index}
            searchMatch={searchMatch}
            searchQuery={rowSearchQuery}
            searchMatchQuery={rowSearchMatchQuery}
            onHighlight={props.onHighlight}
            onSelect={props.onSelect}
            onContextMenu={props.onContextMenu}
            onFileDropThreads={props.onFileDropThreads}
          />
        );
      })}
    </ul>
  );
}
