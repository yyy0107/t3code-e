import {
  NAVIGATION_ENTRY_LABELS,
  resolveVisibleForgeNavigationEntries,
  type ForgeNavigationEntry,
} from "@t3tools/client-runtime/navigation-entries";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, GitGraphIcon } from "lucide-react";

import { useHiddenNavigationEntries } from "../hooks/useHiddenNavigationEntries";
import { useLastForgeNavigationEntry } from "../hooks/useLastForgeNavigationEntry";
import { cn } from "../lib/utils";
import { useIssuesSupported, usePullRequestsSupported } from "../state/environments";
import { WorkspaceBreadcrumbText } from "./WorkspaceBreadcrumb";
import { readIssueListPreferences } from "./issue/issueListPreferences";
import { IssueGlyph } from "./issue/issuePresentation";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "./pullRequest/pullRequestListPreferences";
import { InlineButton } from "./ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "./ui/menu";

export const FORGE_NAVIGATION_ICONS = {
  pullRequests: PullRequestGlyph.pullRequest,
  issues: IssueGlyph.issue,
  gitGraph: GitGraphIcon,
} as const;

export function navigateToForgeEntry(
  navigate: ReturnType<typeof useNavigate>,
  entry: ForgeNavigationEntry,
) {
  switch (entry) {
    case "pullRequests":
      void navigate({
        to: "/pull-requests",
        search: readPullRequestListPreferences(),
      });
      return;
    case "issues":
      void navigate({
        to: "/issues",
        search: readIssueListPreferences(),
      });
      return;
    case "gitGraph":
      void navigate({ to: "/git-graph" });
      return;
  }
}

export function ForgeViewSwitcher({
  current,
  compactIcon = false,
}: {
  readonly current: ForgeNavigationEntry;
  readonly compactIcon?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const [, setLastForgeEntry] = useLastForgeNavigationEntry();

  const entries = resolveVisibleForgeNavigationEntries({
    hiddenEntries,
    pullRequestsSupported,
    issuesSupported,
    include: current,
  });
  const currentLabel = m(NAVIGATION_ENTRY_LABELS[current]);
  const CurrentIcon = FORGE_NAVIGATION_ICONS[current];

  const labelContent = (
    <>
      {compactIcon ? (
        <CurrentIcon aria-hidden className="size-4 shrink-0 text-muted-foreground sm:hidden" />
      ) : null}
      <WorkspaceBreadcrumbText className={cn(compactIcon && "hidden sm:block")}>
        {currentLabel}
      </WorkspaceBreadcrumbText>
    </>
  );

  if (entries.length <= 1) {
    return <h1 className="flex min-w-0 items-center gap-1.5">{labelContent}</h1>;
  }

  const handleSelect = (next: string) => {
    const target = entries.find((entry) => entry === next);
    if (!target || target === current) return;
    setLastForgeEntry(target);
    navigateToForgeEntry(navigate, target);
  };

  return (
    <h1 className="flex min-w-0 items-center">
      <Menu>
        <MenuTrigger
          render={<InlineButton tone="picker" />}
          aria-label={gt`${{ list: currentLabel }}, switch list`}
          className="group/forge-view min-w-0 max-w-full [-webkit-app-region:no-drag]"
        >
          {labelContent}
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover/forge-view:opacity-100 group-focus-visible/forge-view:opacity-100 group-data-popup-open/forge-view:opacity-100"
          />
        </MenuTrigger>
        <MenuPopup align="start" side="bottom">
          <MenuRadioGroup value={current} onValueChange={handleSelect}>
            {entries.map((entry) => {
              const Icon = FORGE_NAVIGATION_ICONS[entry];
              return (
                <MenuRadioItem key={entry} value={entry} closeOnClick>
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {m(NAVIGATION_ENTRY_LABELS[entry])}
                    </span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </h1>
  );
}
