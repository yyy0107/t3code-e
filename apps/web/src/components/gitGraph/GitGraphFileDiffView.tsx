import { parseDiffFromFile } from "@pierre/diffs";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GitGraphFileDiffTarget } from "@t3tools/contracts/gitGraph";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, Columns2Icon, FileIcon, Rows2Icon } from "lucide-react";
import { useState } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import {
  buildFileDiffEntries,
  getRenderablePatch,
  useDiffThemeName,
} from "../../lib/diffRendering";
import { gitGraphEnvironment } from "../../state/gitGraph";
import { useEnvironmentQuery } from "../../state/query";
import { StyledDiffCodeView } from "../diffs/StyledDiffCodeView";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";

interface GitGraphFileDiffViewProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly target: GitGraphFileDiffTarget;
  readonly path: string;
  readonly previousPath: string | null;
}

export function GitGraphFileDiffView(props: GitGraphFileDiffViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const appearance = useRenderedAppearance();
  const diffTheme = useDiffThemeName(appearance);
  const [diffStyle, setDiffStyle] = useState<"unified" | "split">("unified");

  const diffQuery = useEnvironmentQuery(
    gitGraphEnvironment.fileDiff({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        target: props.target,
        path: props.path,
        ...(props.previousPath ? { previousPath: props.previousPath } : {}),
      },
    }),
  );

  const diff = diffQuery.data;
  const cacheScope =
    props.target.kind === "commit"
      ? `git-graph:${props.target.sha}:${props.path}`
      : `git-graph:wt:${props.target.section}:${props.path}`;

  const parsedPatch =
    diff && !diff.isBinary && diff.patch.trim().length > 0
      ? getRenderablePatch(diff.patch, cacheScope, {}, messages)
      : null;

  const fallbackDiffEntries =
    diff &&
    !diff.isBinary &&
    parsedPatch === null &&
    (diff.oldContents !== undefined || diff.newContents !== undefined)
      ? buildFileDiffEntries([
          parseDiffFromFile(
            { name: diff.previousPath ?? diff.path, contents: diff.oldContents ?? "" },
            { name: diff.path, contents: diff.newContents ?? "" },
          ),
        ])
      : null;

  const diffEntries =
    parsedPatch?.kind === "files" ? buildFileDiffEntries(parsedPatch.files) : fallbackDiffEntries;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <FileIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          {props.previousPath && props.previousPath !== props.path ? (
            <span dir="ltr" className="truncate font-mono text-muted-foreground">
              {props.previousPath} → <span className="text-foreground">{props.path}</span>
            </span>
          ) : (
            <span dir="ltr" className="truncate font-mono text-foreground">
              {props.path}
            </span>
          )}
          {diff ? (
            <span className="ml-2 flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums">
              {diff.additions > 0 ? (
                <span className="text-success-foreground">+{diff.additions}</span>
              ) : null}
              {diff.deletions > 0 ? (
                <span className="text-destructive-foreground">-{diff.deletions}</span>
              ) : null}
            </span>
          ) : null}
        </div>

        <ToggleGroup
          variant="segmented"
          value={[diffStyle]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "unified" || next === "split") {
              setDiffStyle(next);
            }
          }}
          aria-label={gt`Diff display mode`}
        >
          <SharedTooltipTrigger
            label={gt`Unified diff`}
            render={
              <Toggle value="unified" aria-label={gt`Unified diff`}>
                <Rows2Icon aria-hidden className="size-3.5" />
              </Toggle>
            }
          />
          <SharedTooltipTrigger
            label={gt`Split diff`}
            render={
              <Toggle value="split" aria-label={gt`Split diff`}>
                <Columns2Icon aria-hidden className="size-3.5" />
              </Toggle>
            }
          />
        </ToggleGroup>
      </div>

      {diff?.truncated ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-warning-foreground"
        >
          <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
          <span>
            <T>This diff was truncated because the file change is too large.</T>
          </span>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {diffQuery.isPending && !diff ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" aria-hidden />
            <T>Loading diff...</T>
          </div>
        ) : diffQuery.error && !diff ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>
                <T>Failed to load diff</T>
              </EmptyTitle>
              <EmptyDescription>{diffQuery.error}</EmptyDescription>
            </EmptyHeader>
            <Button variant="outline" size="xs" onClick={diffQuery.refresh}>
              <T>Retry</T>
            </Button>
          </Empty>
        ) : diff?.isBinary ? (
          <Empty size="compact">
            <EmptyMedia variant="icon">
              <FileIcon aria-hidden />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>Binary file</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Diff preview is unavailable for binary files.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : diffEntries && diffEntries.length > 0 ? (
          <StyledDiffCodeView
            className="min-h-0 flex-1 overflow-auto"
            items={diffEntries.map(({ fileDiff, fileKey, fileVersion }) => ({
              type: "diff",
              id: fileKey,
              fileDiff,
              version: fileVersion,
            }))}
            options={{
              theme: diffTheme,
              diffStyle,
            }}
          />
        ) : parsedPatch?.kind === "raw" ? (
          <div className="min-h-0 flex-1 overflow-auto p-3">
            <p className="mb-2 text-xs text-muted-foreground">{parsedPatch.reason}</p>
            <pre dir="ltr" className="font-mono text-xs leading-5 whitespace-pre text-foreground">
              {parsedPatch.text}
            </pre>
          </div>
        ) : (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>
                <T>No textual changes</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>This file has no text diff to display.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </div>
  );
}
