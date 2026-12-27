import {
  DEFAULT_SIDEBAR_SECTION_ORDER,
  type SidebarLayoutMode,
  type SidebarSectionId,
} from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-i18n";

export const SIDEBAR_LAYOUT_MODES: readonly SidebarLayoutMode[] = [
  "timeline",
  "projects",
  "sections",
];

export const SIDEBAR_LAYOUT_MODE_LABELS: Record<SidebarLayoutMode, string | Msg> = {
  timeline: msg({ context: "sidebar layout mode" })`Timeline`,
  projects: msg({ context: "sidebar layout mode" })`Group by project`,
  sections: msg({ context: "sidebar layout mode" })`Pinned, Projects & Recent`,
};

export const SIDEBAR_SECTION_LABELS: Record<SidebarSectionId, string | Msg> = {
  pinned: msg({ context: "sidebar section" })`Pinned`,
  projects: msg({ context: "sidebar section" })`Projects`,
  recent: msg({ context: "sidebar section" })`Recent`,
};

const SIDEBAR_SECTION_ID_SET = new Set<string>(DEFAULT_SIDEBAR_SECTION_ORDER);

export function isSidebarLayoutMode(value: unknown): value is SidebarLayoutMode {
  return value === "timeline" || value === "projects" || value === "sections";
}

function isSidebarSectionId(value: unknown): value is SidebarSectionId {
  return typeof value === "string" && SIDEBAR_SECTION_ID_SET.has(value);
}

export function resolveSidebarLayoutMode(input: {
  readonly sidebarLayoutMode?: SidebarLayoutMode | null | undefined;
  readonly boringSidebarEnabled?: boolean | undefined;
}): SidebarLayoutMode {
  if (input.sidebarLayoutMode !== undefined && input.sidebarLayoutMode !== null) {
    return input.sidebarLayoutMode;
  }
  return input.boringSidebarEnabled === true ? "projects" : "timeline";
}

export function isProjectFolderSidebarMode(mode: SidebarLayoutMode): boolean {
  return mode === "projects" || mode === "sections";
}

/** Keeps legacy `boringSidebarEnabled` in sync for downgrades and older readers. */
export function sidebarLayoutModePatch(mode: SidebarLayoutMode): {
  readonly sidebarLayoutMode: SidebarLayoutMode;
  readonly boringSidebarEnabled: boolean;
} {
  return {
    sidebarLayoutMode: mode,
    boringSidebarEnabled: mode !== "timeline",
  };
}

export function normalizeSidebarSectionOrder(
  order: ReadonlyArray<string> | null | undefined,
): readonly SidebarSectionId[] {
  const seen = new Set<SidebarSectionId>();
  const normalized: SidebarSectionId[] = [];
  if (order) {
    for (const entry of order) {
      if (isSidebarSectionId(entry) && !seen.has(entry)) {
        seen.add(entry);
        normalized.push(entry);
      }
    }
  }
  for (const fallback of DEFAULT_SIDEBAR_SECTION_ORDER) {
    if (!seen.has(fallback)) {
      normalized.push(fallback);
    }
  }
  return normalized;
}

export function isDefaultSidebarSectionOrder(
  order: ReadonlyArray<string> | null | undefined,
): boolean {
  const normalized = normalizeSidebarSectionOrder(order);
  return DEFAULT_SIDEBAR_SECTION_ORDER.every((id, index) => normalized[index] === id);
}

export function reorderSidebarSectionOrder(
  order: ReadonlyArray<string> | null | undefined,
  draggedId: SidebarSectionId,
  targetId: SidebarSectionId,
): readonly SidebarSectionId[] {
  const current = [...normalizeSidebarSectionOrder(order)];
  const fromIndex = current.indexOf(draggedId);
  const toIndex = current.indexOf(targetId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return current;
  current.splice(fromIndex, 1);
  current.splice(toIndex, 0, draggedId);
  return current;
}

export function moveSidebarSectionOrder(
  order: ReadonlyArray<string> | null | undefined,
  sectionId: SidebarSectionId,
  direction: "up" | "down",
): readonly SidebarSectionId[] {
  const current = [...normalizeSidebarSectionOrder(order)];
  const index = current.indexOf(sectionId);
  const nextIndex = index + (direction === "up" ? -1 : 1);
  if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
  current.splice(index, 1);
  current.splice(nextIndex, 0, sectionId);
  return current;
}

export const PROJECTS_SECTION_PREVIEW_COUNT = 3;
export const PROJECTS_SECTION_PAGE_COUNT = 5;

export function sliceProjectsSectionFolders<T>(input: {
  readonly folders: ReadonlyArray<T>;
  readonly collapsed: boolean;
  readonly visibleLimit: number | undefined;
  readonly containsSelected: (folder: T) => boolean;
}): {
  readonly folders: T[];
  readonly hiddenFolders: T[];
  readonly canShowLess: boolean;
  readonly nextVisibleLimit: number;
} {
  if (input.collapsed) {
    return {
      folders: [],
      hiddenFolders: [...input.folders],
      canShowLess: false,
      nextVisibleLimit: PROJECTS_SECTION_PREVIEW_COUNT,
    };
  }
  const limit = Math.max(
    PROJECTS_SECTION_PREVIEW_COUNT,
    input.visibleLimit ?? PROJECTS_SECTION_PREVIEW_COUNT,
  );
  const head = input.folders.slice(0, limit);
  const tail = input.folders.slice(limit);
  const hiddenFolders = tail.filter((folder) => !input.containsSelected(folder));
  const shown =
    hiddenFolders.length === 0
      ? [...input.folders]
      : [...head, ...tail.filter(input.containsSelected)];
  const initialHidden = input.folders
    .slice(PROJECTS_SECTION_PREVIEW_COUNT)
    .some((folder) => !input.containsSelected(folder));
  const selectedInNextPage = tail
    .slice(0, PROJECTS_SECTION_PAGE_COUNT)
    .some(input.containsSelected);
  return {
    folders: shown,
    hiddenFolders,
    canShowLess:
      limit > PROJECTS_SECTION_PREVIEW_COUNT && hiddenFolders.length === 0 && initialHidden,
    nextVisibleLimit: limit + PROJECTS_SECTION_PAGE_COUNT + (selectedInNextPage ? 1 : 0),
  };
}

export function partitionProjectAndRecentThreads<
  TThread extends { readonly environmentId: string; readonly projectId: string },
>(
  threads: readonly TThread[],
  scratchProjectKeys: ReadonlySet<string>,
): { readonly projectThreads: TThread[]; readonly recentThreads: TThread[] } {
  const projectThreads: TThread[] = [];
  const recentThreads: TThread[] = [];
  for (const thread of threads) {
    if (scratchProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)) {
      recentThreads.push(thread);
    } else {
      projectThreads.push(thread);
    }
  }
  return { projectThreads, recentThreads };
}
