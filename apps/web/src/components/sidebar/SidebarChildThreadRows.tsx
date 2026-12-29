import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type ChildThreadContextAction,
  canPerformChildThreadAction,
} from "@t3tools/client-runtime/sidebar-child-selection";
import {
  type SideThreadOpenIntent,
  sideThreadOpenIntentOf,
} from "@t3tools/client-runtime/side-thread";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  SidebarChildThreadEntry,
  SidebarParentChildPresentation,
} from "@t3tools/client-runtime/state/sidebar-child-threads";
import {
  type ThreadListChildRowItem,
  buildParentChildRowItems,
} from "@t3tools/client-runtime/state/thread-list-child-rows";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, part, plural, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  BotIcon,
  ChevronDownIcon,
  CircleStopIcon,
  MessageSquareIcon,
  PanelRightIcon,
  PencilIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  memo,
  useRef,
  useState,
} from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn, isMacPlatform } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  RelativeTimeLabel,
  TopStatusIcon,
  resolveThreadStatusPresentation,
} from "./SidebarThreadRow";

export interface SidebarChildThreadRowsProps {
  readonly presentation: SidebarParentChildPresentation;
  readonly primaryHighlightKey: string | null;
  readonly secondaryHighlightKey: string | null;
  readonly revealChildKey?: string | null | undefined;
  readonly revealRef?:
    | ((row: HTMLElement | null, rowKey: string) => (() => void) | undefined)
    | undefined;
  readonly renamingThreadKey: string | null;
  readonly renamingTitle: string;
  readonly onRenameTitleChange: (title: string) => void;
  readonly onCommitRename: (ref: ScopedThreadRef, title: string) => void;
  readonly onCancelRename: () => void;
  readonly onOpenChild: (child: EnvironmentThreadShell, intent: SideThreadOpenIntent) => void;
  readonly onStartRename: (child: EnvironmentThreadShell) => void;
  readonly onStopChild: (child: EnvironmentThreadShell) => void;
  readonly onArchiveChild: (child: EnvironmentThreadShell) => void;
  readonly onToggleOverflow: (parentKey: string) => void;
  readonly onToggleCompleted: (parentKey: string) => void;
  readonly canOperate: boolean;
  readonly variant?: "slim" | "card" | "outline" | undefined;
}

function ChildTreeBranch(props: { readonly isLast: boolean }) {
  if (props.isLast) {
    return (
      <span
        aria-hidden
        className="pointer-events-none absolute start-0 top-0 h-1/2 w-2.5 rounded-es-sm border-s border-b border-sidebar-border/70"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 start-0 w-2.5 border-s border-sidebar-border/70"
    >
      <span className="absolute start-0 top-1/2 w-full border-t border-sidebar-border/70" />
    </span>
  );
}

function ChildThreadTypeIcon(props: {
  readonly entry: SidebarChildThreadEntry;
  readonly highlighted: boolean;
}) {
  const gt = useGT();
  const iconTone = props.highlighted ? "text-sidebar-foreground/75" : "text-icon-muted";

  if (props.entry.kind === "side-chat") {
    return <MessageSquareIcon aria-hidden className={cn("size-3 shrink-0", iconTone)} />;
  }

  if (props.entry.kind === "provider-subagent") {
    return (
      <SharedTooltipTrigger
        render={
          <span
            role="img"
            aria-label={gt`Read-only provider subagent`}
            className="inline-flex shrink-0 items-center"
          />
        }
        side="top"
        label={<T>Read-only provider subagent</T>}
      >
        <BotIcon aria-hidden className={cn("size-3.5 shrink-0 opacity-65", iconTone)} />
      </SharedTooltipTrigger>
    );
  }

  return <BotIcon aria-hidden className={cn("size-3.5 shrink-0", iconTone)} />;
}

function ChildThreadRenameInput(props: {
  readonly title: string;
  readonly onTitleChange: (title: string) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
}) {
  // Enter and Escape blur the input as it unmounts; that blur must not commit again.
  const settledRef = useRef(false);
  const gt = useGT();
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      settledRef.current = true;
      props.onCommit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      settledRef.current = true;
      props.onCancel();
    }
  };

  return (
    <input
      autoFocus
      value={props.title}
      dir="auto"
      aria-label={gt`Thread title`}
      onChange={(event) => props.onTitleChange(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleKeyDown}
      onBlur={() => {
        if (!settledRef.current) props.onCommit();
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onAuxClick={(event) => event.stopPropagation()}
      className="min-w-0 flex-1 rounded-sm bg-card px-1 text-xs font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
    />
  );
}

type ChildThreadItem = Extract<ThreadListChildRowItem, { readonly kind: "child-thread" }>;
type ChildOverflowToggleItem = Extract<
  ThreadListChildRowItem,
  { readonly kind: "child-overflow-toggle" }
>;
type ChildCompletedToggleItem = Extract<
  ThreadListChildRowItem,
  { readonly kind: "child-completed-toggle" }
>;

function SidebarChildThreadItemRow(props: {
  readonly item: ChildThreadItem;
  readonly revealRef?:
    | ((row: HTMLElement | null, rowKey: string) => (() => void) | undefined)
    | undefined;
  readonly isRenaming: boolean;
  readonly renamingTitle: string;
  readonly onRenameTitleChange: (title: string) => void;
  readonly onCommitRename: (ref: ScopedThreadRef, title: string) => void;
  readonly onCancelRename: () => void;
  readonly onOpenChild: (child: EnvironmentThreadShell, intent: SideThreadOpenIntent) => void;
  readonly onStartRename: (child: EnvironmentThreadShell) => void;
  readonly onStopChild: (child: EnvironmentThreadShell) => void;
  readonly onArchiveChild: (child: EnvironmentThreadShell) => void;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const workingIndicatorIconOnly = useClientSettings(
    (settings) => settings.workingIndicatorIconOnly,
  );
  const { item, isRenaming } = props;
  const { entry, highlight } = item;
  const child = entry.thread;
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPoint, setMenuPoint] = useState<{ readonly x: number; readonly y: number } | null>(
    null,
  );

  const canAction = (action: ChildThreadContextAction) =>
    canPerformChildThreadAction(child, action);
  const canOpenPanel = canAction("open-panel");
  const canOpenMain = canAction("open-main");
  const supportsRename = canAction("rename");
  const supportsStop = canAction("stop");
  const supportsArchive = canAction("archive");
  const canRename = props.canOperate && supportsRename;
  const canStop = props.canOperate && supportsStop;
  const canArchive = props.canOperate && supportsArchive;
  const hasSecondaryActions = supportsRename || canStop || supportsArchive;

  const statusPresentation = resolveThreadStatusPresentation(gt, {
    status: entry.status,
    goal: child.goal?.status === "active",
    woke: false,
    unread: false,
  });
  const hideStatusLabel = workingIndicatorIconOnly && statusPresentation?.icon === "working";
  const highlighted = highlight !== null;

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isRenaming) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    props.onOpenChild(child, sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)));
  };

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button === 1) {
      event.preventDefault();
    }
  };

  const handleAuxClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isRenaming || event.button !== 1) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    props.onOpenChild(child, sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)));
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (
      !canRename ||
      isRenaming ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if ((event.target as HTMLElement).closest("button, a, input")) return;
    event.preventDefault();
    props.onStartRename(child);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "F2" && !isRenaming && canRename) {
      event.preventDefault();
      props.onStartRename(child);
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onOpenChild(child, sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)));
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (isRenaming) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.currentTarget.contains(event.target as Node)) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    setMenuPoint(
      event.clientX === 0 && event.clientY === 0
        ? { x: bounds.left, y: bounds.bottom }
        : { x: event.clientX, y: event.clientY },
    );
    setMenuOpen(true);
  };

  const threadRef = scopeThreadRef(child.environmentId, child.id);

  const revealRef = props.revealRef;
  return (
    <li className="relative list-none ps-3">
      <ChildTreeBranch isLast={item.isLastInParent} />
      <div
        ref={revealRef ? (row) => revealRef(row, entry.key) : undefined}
        role="button"
        tabIndex={0}
        data-sidebar-row={entry.key}
        data-sidebar-parent={item.parentKey}
        data-sidebar-child-row={entry.key}
        data-child-kind={entry.kind}
        data-highlight={highlight ?? undefined}
        data-testid="sidebar-child-thread-row"
        aria-current={highlight === "primary" ? "page" : undefined}
        onClick={handleClick}
        onMouseDown={handleMouseDown}
        onAuxClick={handleAuxClick}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        className={cn(
          "group/sidebar-child-row relative flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 overflow-hidden rounded-md px-2 text-left text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          highlight === "primary"
            ? "bg-sidebar-row-active font-medium text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
            : highlight === "secondary"
              ? "bg-sidebar-row-active/60 font-medium text-sidebar-foreground ring-1 ring-inset ring-sidebar-border/70 before:pointer-events-none before:absolute before:inset-y-1 before:start-0 before:w-0.5 before:rounded-full before:bg-primary"
              : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <ChildThreadTypeIcon entry={entry} highlighted={highlighted} />
        {isRenaming ? (
          <ChildThreadRenameInput
            title={props.renamingTitle}
            onTitleChange={props.onRenameTitleChange}
            onCommit={() => props.onCommitRename(threadRef, props.renamingTitle)}
            onCancel={props.onCancelRename}
          />
        ) : (
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              entry.kind === "provider-subagent" && !highlighted && "opacity-75",
            )}
            dir={textDirection(child.title)}
          >
            {child.title}
          </span>
        )}
        {!isRenaming ? (
          <span className="ms-auto flex shrink-0 items-center gap-1 text-2xs tabular-nums">
            {statusPresentation !== null ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 font-medium",
                  statusPresentation.className,
                )}
              >
                <TopStatusIcon icon={statusPresentation.icon} className="size-3" />
                {hideStatusLabel ? (
                  <span className="sr-only">{statusPresentation.label}</span>
                ) : (
                  statusPresentation.label
                )}
              </span>
            ) : (
              <span className="text-secondary-label">
                <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(child)} />
              </span>
            )}
          </span>
        ) : null}
      </div>
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuPopup
          align="start"
          sideOffset={0}
          anchor={
            menuPoint
              ? {
                  getBoundingClientRect: () =>
                    DOMRect.fromRect({ x: menuPoint.x, y: menuPoint.y, width: 0, height: 0 }),
                }
              : undefined
          }
        >
          <MenuItem disabled={!canOpenPanel} onClick={() => props.onOpenChild(child, "panel")}>
            <PanelRightIcon />
            <T>Open in side panel</T>
          </MenuItem>
          <MenuItem disabled={!canOpenMain} onClick={() => props.onOpenChild(child, "main")}>
            <ArrowUpRightIcon />
            <T>Open in main view</T>
          </MenuItem>
          {hasSecondaryActions ? <MenuSeparator /> : null}
          {supportsRename ? (
            <MenuItem disabled={!canRename} onClick={() => props.onStartRename(child)}>
              <PencilIcon />
              {gt`Rename`}
            </MenuItem>
          ) : null}
          {canStop ? (
            <MenuItem onClick={() => props.onStopChild(child)}>
              <CircleStopIcon />
              {gt({ context: "verb, stops a running thread" })`Stop`}
            </MenuItem>
          ) : null}
          {supportsArchive ? (
            <MenuItem
              variant="destructive"
              disabled={!canArchive}
              onClick={() => props.onArchiveChild(child)}
            >
              <ArchiveIcon />
              {gt({ context: "verb, archive the thread" })`Archive`}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
    </li>
  );
}

function SidebarChildOverflowToggleRow(props: {
  readonly item: ChildOverflowToggleItem;
  readonly onToggleOverflow: (parentKey: string) => void;
}) {
  const gt = useGT();
  const { item } = props;
  return (
    <li className="relative list-none ps-3">
      <ChildTreeBranch isLast={item.isLastInParent} />
      <button
        type="button"
        data-sidebar-row={item.key}
        data-sidebar-parent={item.parentKey}
        data-testid="sidebar-child-overflow-toggle"
        aria-expanded={item.expanded}
        onClick={() => props.onToggleOverflow(item.parentKey)}
        className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs text-secondary-label outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="truncate">
          {item.expanded
            ? gt`Show fewer`
            : gt`${plural(
                { count: item.hiddenCount },
                {
                  one: part`+${{ count: item.hiddenCount }} more`,
                  other: part`+${{ count: item.hiddenCount }} more`,
                },
              )}`}
        </span>
      </button>
    </li>
  );
}

function SidebarChildCompletedToggleRow(props: {
  readonly item: ChildCompletedToggleItem;
  readonly onToggleCompleted: (parentKey: string) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const label = gt`${plural(
    { count: item.completedCount },
    {
      one: part`${{ count: item.completedCount }} completed subagent`,
      other: part`${{ count: item.completedCount }} completed subagents`,
    },
  )}`;
  return (
    <li className="relative list-none ps-3">
      <ChildTreeBranch isLast={item.isLastInParent} />
      <button
        type="button"
        data-sidebar-row={item.key}
        data-sidebar-parent={item.parentKey}
        data-testid="sidebar-child-completed-toggle"
        aria-expanded={item.expanded}
        onClick={() => props.onToggleCompleted(item.parentKey)}
        className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs text-secondary-label outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 text-icon-muted", !item.expanded && "-rotate-90")}
        />
        <span className="truncate">{label}</span>
      </button>
    </li>
  );
}

export const SidebarChildThreadRows = memo(function SidebarChildThreadRows(
  props: SidebarChildThreadRowsProps,
) {
  const gt = useGT();
  const { items } = buildParentChildRowItems({
    presentation: props.presentation,
    primaryHighlightKey: props.primaryHighlightKey,
    secondaryHighlightKey: props.secondaryHighlightKey,
  });

  if (items.length === 0) {
    return null;
  }

  return (
    <li
      data-child-threads-parent={props.presentation.parentKey}
      className={cn(
        "list-none",
        props.variant === "outline" ? "ps-8" : "ps-4",
        props.variant === "card" && "pb-1",
      )}
    >
      <ul role="group" aria-label={gt`Child threads`} className="m-0 flex flex-col p-0">
        {items.map((item) => {
          switch (item.kind) {
            case "child-thread":
              return (
                <SidebarChildThreadItemRow
                  key={item.key}
                  item={item}
                  revealRef={props.revealChildKey === item.entry.key ? props.revealRef : undefined}
                  isRenaming={props.renamingThreadKey === item.entry.key}
                  renamingTitle={
                    props.renamingThreadKey === item.entry.key ? props.renamingTitle : ""
                  }
                  onRenameTitleChange={props.onRenameTitleChange}
                  onCommitRename={props.onCommitRename}
                  onCancelRename={props.onCancelRename}
                  onOpenChild={props.onOpenChild}
                  onStartRename={props.onStartRename}
                  onStopChild={props.onStopChild}
                  onArchiveChild={props.onArchiveChild}
                  canOperate={props.canOperate}
                />
              );
            case "child-overflow-toggle":
              return (
                <SidebarChildOverflowToggleRow
                  key={item.key}
                  item={item}
                  onToggleOverflow={props.onToggleOverflow}
                />
              );
            case "child-completed-toggle":
              return (
                <SidebarChildCompletedToggleRow
                  key={item.key}
                  item={item}
                  onToggleCompleted={props.onToggleCompleted}
                />
              );
          }
        })}
      </ul>
    </li>
  );
});
