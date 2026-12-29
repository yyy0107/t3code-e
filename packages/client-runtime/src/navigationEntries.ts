import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = [
  "pullRequests",
  "issues",
  "usage",
  "gitGraph",
  "worktrees",
] as const;

export const FORGE_NAVIGATION_ENTRIES = ["pullRequests", "issues", "gitGraph"] as const;
export type ForgeNavigationEntry = (typeof FORGE_NAVIGATION_ENTRIES)[number];

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  usage: msg("Usage"),
  gitGraph: msg("Git graph"),
  worktrees: msg("Worktrees"),
};

export function resolveVisibleForgeNavigationEntries(options: {
  readonly hiddenEntries: readonly string[];
  readonly pullRequestsSupported: boolean;
  readonly issuesSupported: boolean;
  readonly include?: ForgeNavigationEntry;
}): readonly ForgeNavigationEntry[] {
  return FORGE_NAVIGATION_ENTRIES.filter((entry) => {
    if (entry === options.include) return true;
    if (options.hiddenEntries.includes(entry)) return false;
    if (entry === "pullRequests") return options.pullRequestsSupported;
    if (entry === "issues") return options.issuesSupported;
    return true;
  });
}

export function resolveActiveForgeNavigationEntry(
  lastEntry: ForgeNavigationEntry,
  visibleEntries: readonly ForgeNavigationEntry[],
): ForgeNavigationEntry | null {
  if (visibleEntries.length === 0) return null;
  return visibleEntries.includes(lastEntry) ? lastEntry : (visibleEntries[0] ?? null);
}
