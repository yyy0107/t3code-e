import {
  isDefaultSidebarSectionOrder,
  isProjectFolderSidebarMode,
  isSidebarLayoutMode,
  moveSidebarSectionOrder,
  normalizeSidebarSectionOrder,
  reorderSidebarSectionOrder,
  resolveSidebarLayoutMode,
  SIDEBAR_LAYOUT_MODE_LABELS,
  SIDEBAR_LAYOUT_MODES,
  SIDEBAR_SECTION_LABELS,
  sidebarLayoutModePatch,
} from "@t3tools/client-runtime/state/thread-list";
import type { SidebarSectionId } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function BoringSidebarRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const layoutMode = resolveSidebarLayoutMode(settings);
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar")}
      devicePreference
      description={gt`Choose how the sidebar groups threads: Timeline, project folders, or drag-reorderable Pinned, Projects & Recent sections (where Recent holds threads without a project).`}
      resetAction={
        layoutMode !== "timeline" ? (
          <SettingResetButton
            ariaLabel={gt`Reset sidebar layout to default`}
            onClick={() => updateSettings(sidebarLayoutModePatch("timeline"))}
          />
        ) : null
      }
      control={
        <Select
          value={layoutMode}
          onValueChange={(value) => {
            if (isSidebarLayoutMode(value)) {
              updateSettings(sidebarLayoutModePatch(value));
            }
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-full sm:w-auto sm:min-w-48!"
            aria-label={gt`Sidebar layout`}
          >
            <SelectValue>{m(SIDEBAR_LAYOUT_MODE_LABELS[layoutMode])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {SIDEBAR_LAYOUT_MODES.map((mode) => (
              <SelectItem hideIndicator key={mode} value={mode}>
                {m(SIDEBAR_LAYOUT_MODE_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    >
      {isProjectFolderSidebarMode(layoutMode) ? (
        <div className="mt-2 mb-2 border-l-2 border-border/60 ps-3">
          {layoutMode === "sections" ? <SidebarSectionOrderRow /> : null}
          <BoringSidebarMultilineRow />
        </div>
      ) : null}
    </SettingsRow>
  );
}

const SETTINGS_SECTION_DRAG_TYPE = "application/x-t3-settings-sidebar-section";

function SidebarSectionOrderRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const order = normalizeSidebarSectionOrder(settings.sidebarSectionOrder);
  const isDefault = isDefaultSidebarSectionOrder(settings.sidebarSectionOrder);
  const [dragged, setDragged] = useState<SidebarSectionId | null>(null);
  const [dropTarget, setDropTarget] = useState<SidebarSectionId | null>(null);
  if (dropTarget !== null && (dragged === null || dragged === dropTarget)) {
    setDropTarget(null);
  }
  return (
    <SettingsRow
      {...searchableSetting("sidebar-section-order")}
      devicePreference
      className="px-0 py-2 sm:px-0"
      description={gt`Drag sections here or directly in the sidebar to customize the order of Pinned, Projects, and Recent.`}
      resetAction={
        !isDefault ? (
          <SettingResetButton
            ariaLabel={gt`Reset section order to default`}
            onClick={() => updateSettings({ sidebarSectionOrder: [] })}
          />
        ) : null
      }
      control={null}
    >
      <div className="mt-2 divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-background/40">
        {order.map((sectionId, index) => {
          const sectionLabel = m(SIDEBAR_SECTION_LABELS[sectionId]);
          const isOver = dropTarget === sectionId;
          return (
            <div
              key={sectionId}
              draggable
              data-section-drop-over={isOver ? "" : undefined}
              onDragStart={(event) => {
                event.dataTransfer.setData(SETTINGS_SECTION_DRAG_TYPE, sectionId);
                event.dataTransfer.effectAllowed = "move";
                setDragged(sectionId);
              }}
              onDragEnd={() => {
                setDragged(null);
                setDropTarget(null);
              }}
              onDragOver={(event) => {
                if (
                  dragged === null ||
                  dragged === sectionId ||
                  !event.dataTransfer.types.includes(SETTINGS_SECTION_DRAG_TYPE)
                ) {
                  return;
                }
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTarget(sectionId);
              }}
              onDragLeave={() => {
                if (dropTarget === sectionId) setDropTarget(null);
              }}
              onDrop={(event) => {
                if (
                  dragged === null ||
                  dragged === sectionId ||
                  !event.dataTransfer.types.includes(SETTINGS_SECTION_DRAG_TYPE)
                ) {
                  return;
                }
                event.preventDefault();
                updateSettings({
                  sidebarSectionOrder: reorderSidebarSectionOrder(order, dragged, sectionId),
                });
                setDragged(null);
                setDropTarget(null);
              }}
              className="flex cursor-grab items-center gap-2 px-2.5 py-1.5 text-sm active:cursor-grabbing data-section-drop-over:bg-accent/60"
            >
              <GripVerticalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{sectionLabel}</span>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={index === 0}
                  aria-label={gt`Move ${{ section: sectionLabel }} up`}
                  onClick={() =>
                    updateSettings({
                      sidebarSectionOrder: moveSidebarSectionOrder(order, sectionId, "up"),
                    })
                  }
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={index === order.length - 1}
                  aria-label={gt`Move ${{ section: sectionLabel }} down`}
                  onClick={() =>
                    updateSettings({
                      sidebarSectionOrder: moveSidebarSectionOrder(order, sectionId, "down"),
                    })
                  }
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </SettingsRow>
  );
}

function BoringSidebarMultilineRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("boring-sidebar-multiline")}
      devicePreference
      className="px-0 py-2 sm:px-0"
      description={gt`Show folder threads on two lines: title on top, Appearance details below.`}
      control={
        <Switch
          checked={settings.boringSidebarMultilineRows}
          onCheckedChange={(checked) =>
            updateSettings({ boringSidebarMultilineRows: Boolean(checked) })
          }
          aria-label={gt`Two-line folder rows`}
        />
      }
    />
  );
}
