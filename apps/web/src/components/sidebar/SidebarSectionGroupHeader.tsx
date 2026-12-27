import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { SIDEBAR_SECTION_LABELS } from "@t3tools/client-runtime/state/thread-list";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { SidebarSectionId } from "@t3tools/contracts/settings";
import { ChevronDownIcon, GripVerticalIcon, PlusIcon } from "lucide-react";
import { msg, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const SIDEBAR_SECTION_DRAG_TYPE = "application/x-t3-sidebar-section";

const SECTION_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const SECTION_DOT_LABEL = {
  attention: msg({ context: "sidebar section status, read after its name" })`, needs you`,
  failed: msg({ context: "sidebar section status, read after its name" })`, failed`,
  unread: msg({ context: "sidebar section status, read after its name" })`, done`,
  working: msg({ context: "sidebar section status, read after its name" })`, working`,
} as const;

export function sidebarSectionRowId(section: SidebarSectionId) {
  return `section:${section}`;
}

export const SidebarSectionGroupHeader = memo(function SidebarSectionGroupHeader(props: {
  section: SidebarSectionId;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  draggedSection: SidebarSectionId | null;
  onDragSection: (section: SidebarSectionId | null) => void;
  onDropSection: (target: SidebarSectionId) => void;
  onToggle: (section: SidebarSectionId) => void;
  onNewThread?: (() => void) | undefined;
  newThreadLabel?: string | undefined;
  onContextMenu: (
    section: SidebarSectionId,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { section, collapsed, hiddenThreads, draggedSection } = props;
  const [dragOver, setDragOver] = useState(false);
  const canDrop = draggedSection !== null && draggedSection !== section;
  if (dragOver && !canDrop) setDragOver(false);
  const rowId = sidebarSectionRowId(section);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot =
    collapsed && hiddenThreads.length > 0
      ? resolveSidebarFolderDot(
          hiddenThreads.map((thread) => ({
            ...thread,
            lastVisitedAt: resolveThreadLastVisitedAt(
              thread.lastVisitedAt,
              localLastVisitedAtById[
                scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
              ],
            ),
          })),
        )
      : null;
  const hasCount = collapsed && hiddenThreads.length > 0;
  const hasNewThread = props.onNewThread !== undefined;
  const newThreadLabel = props.newThreadLabel ?? gt`New thread without project`;

  return (
    <li
      data-testid={`sidebar-section-header-${section}`}
      className="group/sidebar-section relative mt-3 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-sidebar-section-header={section}
        aria-expanded={!collapsed}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(SIDEBAR_SECTION_DRAG_TYPE, section);
          event.dataTransfer.effectAllowed = "move";
          props.onDragSection(section);
        }}
        onDragEnd={() => props.onDragSection(null)}
        onDragOver={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(SIDEBAR_SECTION_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }
          setDragOver(false);
        }}
        onDrop={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(SIDEBAR_SECTION_DRAG_TYPE)) return;
          event.preventDefault();
          setDragOver(false);
          props.onDropSection(section);
        }}
        data-section-drop-over={dragOver ? "" : undefined}
        onClick={() => props.onToggle(section)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            section,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="flex h-7 w-full cursor-grab items-center gap-1.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground/90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing data-section-drop-over:bg-sidebar-row-hover data-section-drop-over:ring-1 data-section-drop-over:ring-inset data-section-drop-over:ring-primary/70"
      >
        <span className="min-w-0 flex-1 truncate">{m(SIDEBAR_SECTION_LABELS[section])}</span>
        <GripVerticalIcon
          aria-hidden
          className="size-3 shrink-0 opacity-0 transition-opacity group-hover/sidebar-section:opacity-55 group-focus-within/sidebar-section:opacity-55"
        />
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", SECTION_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(SECTION_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end",
            hasNewThread &&
              "group-hover/sidebar-section:min-w-4 group-has-[[data-sidebar-action-for]:focus]/sidebar-section:min-w-4 pointer-coarse:min-w-4",
            !hasCount &&
              (hasNewThread
                ? "-ml-1.5 group-hover/sidebar-section:ml-0 group-has-[[data-sidebar-action-for]:focus]/sidebar-section:ml-0 pointer-coarse:ml-0"
                : "-ml-1.5"),
          )}
        >
          {hasCount ? (
            <span
              className={cn(
                "text-xs tabular-nums text-sidebar-muted-foreground",
                hasNewThread &&
                  "group-hover/sidebar-section:invisible group-has-[[data-sidebar-action-for]:focus]/sidebar-section:invisible pointer-coarse:invisible",
              )}
            >
              {hiddenThreads.length}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {hasNewThread ? (
        <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/sidebar-section:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                data-sidebar-action-for={rowId}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={newThreadLabel}
                onClick={props.onNewThread}
              />
            }
            label={newThreadLabel}
          >
            <PlusIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      ) : null}
    </li>
  );
});
