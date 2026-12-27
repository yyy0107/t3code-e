import { useAtomValue } from "@effect/atom-react";
import { toggleThreadGroupCollapse } from "@t3tools/client-runtime/state/thread-groups";
import {
  isDefaultSidebarSectionOrder,
  isProjectFolderSidebarMode,
  normalizeSidebarSectionOrder,
  reorderSidebarSectionOrder,
  resolveSidebarLayoutMode,
  type ThreadListGroupHeading,
} from "@t3tools/client-runtime/state/thread-list";
import type { SidebarSectionId } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListShelfPreferences() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const workingShelfEnabled = loaded && preferencesResult.value.workingShelfEnabled !== false;
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;
  const sidebarLayoutMode = loaded
    ? resolveSidebarLayoutMode(preferencesResult.value)
    : ("timeline" as const);
  const boringSidebarEnabled = isProjectFolderSidebarMode(sidebarLayoutMode);
  const sectionsSidebarEnabled = sidebarLayoutMode === "sections";
  const rawSectionOrder = loaded ? preferencesResult.value.sidebarSectionOrder : undefined;
  const sidebarSectionOrder = useMemo(
    () => normalizeSidebarSectionOrder(rawSectionOrder),
    [rawSectionOrder],
  );
  const isDefaultSectionOrder = isDefaultSidebarSectionOrder(rawSectionOrder);
  const collapsedFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : null;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedFolders ?? []),
    [collapsedFolders],
  );
  const collapsedSections = loaded ? preferencesResult.value.threadListCollapsedSections : null;
  const collapsedSectionKeys = useMemo(
    () => new Set((collapsedSections ?? []) as ReadonlyArray<SidebarSectionId>),
    [collapsedSections],
  );
  const toggledGroups = loaded ? preferencesResult.value.threadListToggledGroups : null;
  const toggledGroupKeys = useMemo(() => new Set(toggledGroups ?? []), [toggledGroups]);

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };
  const toggleProjectFolder = (folderKey: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListCollapsedProjectFolders ?? []);
        if (!next.delete(folderKey)) next.add(folderKey);
        return { threadListCollapsedProjectFolders: [...next] };
      },
    });
  };
  const toggleSection = (section: SidebarSectionId) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.threadListCollapsedSections ?? []);
        if (!next.delete(section)) next.add(section);
        return { threadListCollapsedSections: [...next] };
      },
    });
  };
  const reorderSections = (draggedId: SidebarSectionId, targetId: SidebarSectionId) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        sidebarSectionOrder: [
          ...reorderSidebarSectionOrder(current.sidebarSectionOrder, draggedId, targetId),
        ],
      }),
    });
  };
  const resetSectionOrder = () => {
    if (!loaded) return;
    void savePreferences({ sidebarSectionOrder: [] });
  };

  const toggleThreadGroup = ({ section, group }: ThreadListGroupHeading) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListToggledGroups: toggleThreadGroupCollapse(
          current.threadListToggledGroups ?? [],
          section,
          group.id,
        ),
      }),
    });
  };

  return {
    loaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    sidebarLayoutMode,
    boringSidebarEnabled,
    sectionsSidebarEnabled,
    sidebarSectionOrder,
    isDefaultSectionOrder,
    collapsedProjectFolderKeys,
    collapsedSectionKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
    toggleSection,
    reorderSections,
    resetSectionOrder,
  } as const;
}
