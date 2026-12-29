import type { ReactNode } from "react";
import { type NavigationTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { GitGraphScreen } from "../../git-graph/GitGraphScreen";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { WorkflowsScreen } from "../../workflows/WorkflowsScreen";
import { WorktreesScreen } from "../../worktrees/WorktreesScreen";

export function WorkspaceExtraTab(props: {
  readonly tab: Extract<NavigationTab, "usage" | "workflows" | "gitGraph" | "worktrees">;
  readonly headerTrailing?: ReactNode;
}) {
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "workflows" ? (
        <WorkflowsScreen />
      ) : props.tab === "gitGraph" ? (
        <GitGraphScreen headerTrailing={props.headerTrailing} />
      ) : props.tab === "worktrees" ? (
        <WorktreesScreen headerTrailing={props.headerTrailing} />
      ) : (
        <UsageRouteScreen workspace headerTrailing={props.headerTrailing} />
      )}
    </>
  );
}
