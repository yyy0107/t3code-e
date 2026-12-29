import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { WorktreesPage } from "../components/worktrees/WorktreesPage";

interface WorktreesSearch {
  readonly project?: ProjectId | undefined;
  readonly env?: EnvironmentId | undefined;
  readonly path?: string | undefined;
}

const decodeProjectId = Schema.decodeUnknownOption(ProjectId);
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

export const Route = createFileRoute("/_chat/worktrees")({
  validateSearch: (raw: Record<string, unknown>): WorktreesSearch => ({
    project: Option.getOrUndefined(decodeProjectId(raw.project)),
    env: Option.getOrUndefined(decodeEnvironmentId(raw.env)),
    path: typeof raw.path === "string" && raw.path.length <= 4096 ? raw.path : undefined,
  }),
  component: WorktreesPage,
});
