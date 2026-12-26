import type { GitGraphThreadBadge } from "@t3tools/client-runtime/git-graph-layout";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isGitGraphDirtyWorkingTreeError,
  type GitGraphChangedFile,
  type GitGraphCommit,
  type GitGraphFileDiffTarget,
  type GitGraphRef,
  type GitGraphWorkingTreeSection,
} from "@t3tools/contracts/gitGraph";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var, part, plural } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  FolderPlusIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GitBranchPlusIcon,
  GlobeIcon,
  MessageSquareIcon,
  Minimize2Icon,
  SquarePenIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { gitGraphEnvironment } from "../../state/gitGraph";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { GitGraphFileDiffView } from "./GitGraphFileDiffView";
import {
  clampDetailSplitPercent,
  copyTextToClipboard,
  gitGraphFileStatusMeta,
  isValidGitBranchName,
  normalizePath,
  readGitGraphPreferences,
  writeGitGraphPreferences,
  type GitGraphLayoutMode,
} from "./gitGraphPreferences";

const MAX_DETAIL_REF_PILLS = 24;

export type GitGraphDetailSelection =
  | { readonly kind: "working-tree" }
  | { readonly kind: "commit"; readonly sha: string };

interface SelectedDiffFile {
  readonly key: string;
  readonly path: string;
  readonly previousPath: string | null;
  readonly target: GitGraphFileDiffTarget;
}

interface GitGraphDetailPaneProps {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
  readonly cwd: string;
  readonly currentBranch: string | null;
  readonly selection: GitGraphDetailSelection;
  readonly threadsByCommit: ReadonlyMap<string, ReadonlyArray<GitGraphThreadBadge>>;
  readonly layoutMode: GitGraphLayoutMode;
  readonly onExitFullscreen: () => void;
  readonly onClose: () => void;
  readonly onSelectCommit: (sha: string) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly canCreateWorktree: boolean;
  readonly onCreateWorktreeFromCommit: (refName: string, label: string) => void;
  readonly onSelectWorktree: (cwd: string) => void;
  readonly onGraphMutated: () => void;
}

function ChangedFileRow({
  file,
  isSelected,
  onSelect,
}: {
  readonly file: GitGraphChangedFile;
  readonly isSelected: boolean;
  readonly onSelect: () => void;
}) {
  const statusMeta = gitGraphFileStatusMeta(file.status);
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        isSelected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
      )}
    >
      <Badge size="sm" variant={statusMeta.badgeVariant}>
        {statusMeta.code}
      </Badge>
      <span dir="ltr" className="min-w-0 flex-1 truncate font-mono text-xs">
        {file.previousPath && file.previousPath !== file.path
          ? `${file.previousPath} → ${file.path}`
          : file.path}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums">
        {file.isBinary ? (
          <span className="text-muted-foreground">
            <T>Binary</T>
          </span>
        ) : (
          <>
            {file.additions > 0 ? (
              <span className="text-success-foreground">+{file.additions}</span>
            ) : null}
            {file.deletions > 0 ? (
              <span className="text-destructive-foreground">-{file.deletions}</span>
            ) : null}
          </>
        )}
      </span>
    </button>
  );
}

function CreateBranchDialog({
  open,
  onOpenChange,
  commit,
  canCreate,
  isPending,
  onSubmit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly commit: GitGraphCommit | null;
  readonly canCreate: boolean;
  readonly isPending: boolean;
  readonly onSubmit: (branchName: string, checkout: boolean) => void;
}) {
  const gt = useGT();
  const [branchName, setBranchName] = useState("");
  const [checkoutImmediately, setCheckoutImmediately] = useState(true);
  const trimmed = branchName.trim();
  const isValid = isValidGitBranchName(trimmed);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setBranchName("");
      setCheckoutImmediately(true);
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Create branch</T>
          </DialogTitle>
          <DialogDescription>
            {commit ? (
              <T>
                Create a new branch starting at commit{" "}
                <code className="font-mono text-foreground">
                  <Var>{commit.shortSha}</Var>
                </code>
                .
              </T>
            ) : (
              <T>Create a new branch from this commit.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!isValid || !canCreate || isPending) return;
            onSubmit(trimmed, checkoutImmediately);
          }}
        >
          <DialogPanel>
            <div className="space-y-1.5">
              <label htmlFor="git-graph-new-branch-name" className="text-xs font-medium">
                <T>Branch name</T>
              </label>
              <Input
                id="git-graph-new-branch-name"
                font="mono"
                autoFocus
                placeholder={gt`feature/my-branch`}
                value={branchName}
                onChange={(event) => setBranchName(event.target.value)}
                aria-invalid={trimmed.length > 0 && !isValid}
              />
              {trimmed.length > 0 && !isValid ? (
                <p className="text-xs text-destructive">
                  <T>Enter a valid Git branch name without spaces or special ref characters.</T>
                </p>
              ) : null}
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
              <Checkbox
                checked={checkoutImmediately}
                onCheckedChange={(checked) => setCheckoutImmediately(checked === true)}
              />
              <span>
                <T>Checkout immediately</T>
              </span>
            </label>
          </DialogPanel>
          <DialogFooter variant="bare">
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleOpenChange(false)}
              disabled={isPending}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="sm" disabled={!isValid || !canCreate || isPending}>
              {isPending ? <Spinner size="sm" aria-hidden /> : <GitBranchPlusIcon aria-hidden />}
              <span>
                <T>Create branch</T>
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function GitGraphDetailPane(props: GitGraphDetailPaneProps) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const handleNewThread = useNewThreadHandler();

  const canCheckout = useAtomValue(
    gitGraphEnvironment.checkoutBranch.permissionAtom(props.environmentId),
  );
  const canCreateBranch = useAtomValue(
    gitGraphEnvironment.createBranch.permissionAtom(props.environmentId),
  );

  const runCheckoutBranch = useAtomCommand(gitGraphEnvironment.checkoutBranch, {
    reportFailure: false,
  });
  const runCreateBranch = useAtomCommand(gitGraphEnvironment.createBranch, {
    reportFailure: false,
  });

  const [selectedFileKey, setSelectedFileKey] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<"sha" | "message" | null>(null);
  const [isCreateBranchOpen, setIsCreateBranchOpen] = useState(false);
  const [isCreatingBranch, setIsCreatingBranch] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);

  const commitDetailQuery = useEnvironmentQuery(
    props.selection.kind === "commit"
      ? gitGraphEnvironment.commitDetail({
          environmentId: props.environmentId,
          input: { cwd: props.cwd, sha: props.selection.sha },
        })
      : null,
  );

  const workingTreeQuery = useEnvironmentQuery(
    props.selection.kind === "working-tree"
      ? gitGraphEnvironment.workingTree({
          environmentId: props.environmentId,
          input: { cwd: props.cwd },
        })
      : null,
  );

  const commitDetail = props.selection.kind === "commit" ? commitDetailQuery.data : null;
  const workingTree = props.selection.kind === "working-tree" ? workingTreeQuery.data : null;
  const commit = commitDetail?.commit ?? null;

  const availableFiles: ReadonlyArray<SelectedDiffFile> =
    props.selection.kind === "commit" && commitDetail
      ? commitDetail.files.map((file) => ({
          key: `commit:${commitDetail.commit.sha}:${file.path}`,
          path: file.path,
          previousPath: file.previousPath,
          target: { kind: "commit", sha: commitDetail.commit.sha },
        }))
      : props.selection.kind === "working-tree" && workingTree
        ? [
            ...workingTree.staged.map((file) => ({
              key: `wt:staged:${file.path}`,
              path: file.path,
              previousPath: file.previousPath,
              target: { kind: "working-tree" as const, section: "staged" as const },
            })),
            ...workingTree.unstaged.map((file) => ({
              key: `wt:unstaged:${file.path}`,
              path: file.path,
              previousPath: file.previousPath,
              target: { kind: "working-tree" as const, section: "unstaged" as const },
            })),
            ...workingTree.untracked.map((file) => ({
              key: `wt:untracked:${file.path}`,
              path: file.path,
              previousPath: file.previousPath,
              target: { kind: "working-tree" as const, section: "untracked" as const },
            })),
          ]
        : [];

  const activeFile =
    availableFiles.find((file) => file.key === selectedFileKey) ?? availableFiles[0] ?? null;

  const checkoutableRefs: ReadonlyArray<GitGraphRef> = commit
    ? commit.refs.filter((ref) => (ref.kind === "local" || ref.kind === "remote") && !ref.isCurrent)
    : [];

  const linkedThreads = commit ? (props.threadsByCommit.get(commit.sha) ?? []) : [];

  const handleCopy = (field: "sha" | "message", text: string) => {
    void copyTextToClipboard(text).then((copied) => {
      if (!copied) {
        toastManager.add({
          type: "error",
          title: gt`Could not copy to clipboard`,
        });
        return;
      }
      setCopiedField(field);
      toastManager.add({
        type: "success",
        title: field === "sha" ? gt`Commit SHA copied` : gt`Commit message copied`,
        timeout: 1800,
      });
    });
  };

  const handleCheckout = (ref: GitGraphRef) => {
    if (!canCheckout || isCheckingOut) return;
    setIsCheckingOut(true);
    void runCheckoutBranch({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        refName: ref.name,
        isRemote: ref.isRemote,
        ...(ref.remoteName ? { remoteName: ref.remoteName } : {}),
      },
    }).then((result) => {
      setIsCheckingOut(false);
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: gt`Checked out ${{ branch: result.value.branchName }}`,
        });
        props.onGraphMutated();
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      if (isGitGraphDirtyWorkingTreeError(error)) {
        toastManager.add({
          type: "error",
          title: gt`Uncommitted changes block checkout`,
          description: gt`${plural(
            { count: error.dirtyFileCount },
            {
              one: part`${{ count: error.dirtyFileCount }} uncommitted change in this worktree prevents switching branches. Commit or stash your changes first.`,
              other: part`${{ count: error.dirtyFileCount }} uncommitted changes in this worktree prevent switching branches. Commit or stash your changes first.`,
            },
          )}`,
        });
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Checkout failed`,
        description: thrownErrorMessage(error, messages) ?? gt`Could not switch branches.`,
      });
    });
  };

  const handleCreateBranchSubmit = (branchName: string, checkout: boolean) => {
    if (!commit || !canCreateBranch || isCreatingBranch) return;
    setIsCreatingBranch(true);
    void runCreateBranch({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        branchName,
        startPoint: commit.sha,
        checkout,
      },
    }).then((result) => {
      setIsCreatingBranch(false);
      if (result._tag === "Success") {
        setIsCreateBranchOpen(false);
        toastManager.add({
          type: "success",
          title: result.value.checkedOut
            ? gt`Created and checked out ${{ branch: result.value.branchName }}`
            : gt`Created branch ${{ branch: result.value.branchName }}`,
        });
        props.onGraphMutated();
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      if (isGitGraphDirtyWorkingTreeError(error)) {
        toastManager.add({
          type: "error",
          title: gt`Uncommitted changes block checkout`,
          description: gt`Commit or stash your changes before checking out the new branch.`,
        });
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Could not create branch`,
        description: thrownErrorMessage(error, messages) ?? gt`Branch creation failed.`,
      });
    });
  };

  const handleStartNewThread = () => {
    const projectRef = scopeProjectRef(props.environmentId, props.project.id);
    const isSecondaryWorktree =
      normalizePath(props.cwd) !== normalizePath(props.project.workspaceRoot);

    if (commit) {
      const preferredLocalRef =
        commit.refs.find((ref) => ref.kind === "local" && ref.isCurrent) ??
        commit.refs.find((ref) => ref.kind === "local") ??
        null;
      const branch = preferredLocalRef?.name ?? props.currentBranch ?? null;
      void handleNewThread(projectRef, {
        ...(branch ? { branch } : {}),
        ...(isSecondaryWorktree ? { worktreePath: props.cwd, envMode: "worktree" } : {}),
        ...(preferredLocalRef === null
          ? { prompt: `Commit ${commit.shortSha}: ${commit.subject}` }
          : {}),
      });
      return;
    }

    void handleNewThread(projectRef, {
      ...(props.currentBranch ? { branch: props.currentBranch } : {}),
      ...(isSecondaryWorktree ? { worktreePath: props.cwd, envMode: "worktree" } : {}),
    });
  };

  const renderWorkingTreeSection = (
    section: GitGraphWorkingTreeSection,
    title: string,
    files: ReadonlyArray<GitGraphChangedFile>,
  ) => {
    if (files.length === 0) return null;
    return (
      <div key={section} className="space-y-0.5">
        <div className="flex items-center justify-between px-2 py-1 text-2xs font-medium text-muted-foreground">
          <span>{title}</span>
          <span className="tabular-nums">{files.length}</span>
        </div>
        {files.map((file) => {
          const key = `wt:${section}:${file.path}`;
          return (
            <ChangedFileRow
              key={key}
              file={file}
              isSelected={activeFile?.key === key}
              onSelect={() => setSelectedFileKey(key)}
            />
          );
        })}
      </div>
    );
  };

  const isFullscreen = props.layoutMode === "fullscreen";
  const detailSplitRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [splitPrefs, setSplitPrefs] = useState(() => {
    const prefs = readGitGraphPreferences();
    return {
      vertical: prefs.detailVerticalSplitPercent,
      fullscreen: prefs.detailFullscreenSplitPercent,
    };
  });

  const activeDetailSplitPercent = isFullscreen ? splitPrefs.fullscreen : splitPrefs.vertical;

  const updateDetailSplitFromPointer = (clientX: number, clientY: number, persist: boolean) => {
    const container = detailSplitRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (isFullscreen) {
      if (rect.width <= 0) return;
      const next = clampDetailSplitPercent(((clientX - rect.left) / rect.width) * 100, 28);
      setSplitPrefs((current) => ({ ...current, fullscreen: next }));
      if (persist) {
        writeGitGraphPreferences({ detailFullscreenSplitPercent: next });
      }
      return;
    }
    if (rect.height <= 0) return;
    const next = clampDetailSplitPercent(((clientY - rect.top) / rect.height) * 100, 44);
    setSplitPrefs((current) => ({ ...current, vertical: next }));
    if (persist) {
      writeGitGraphPreferences({ detailVerticalSplitPercent: next });
    }
  };

  const handleDetailResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateDetailSplitFromPointer(event.clientX, event.clientY, false);
  };

  const handleDetailResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateDetailSplitFromPointer(event.clientX, event.clientY, false);
  };

  const handleDetailResizePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
    updateDetailSplitFromPointer(event.clientX, event.clientY, true);
  };

  const handleDetailResizeDoubleClick = () => {
    if (isFullscreen) {
      setSplitPrefs((current) => ({ ...current, fullscreen: 28 }));
      writeGitGraphPreferences({ detailFullscreenSplitPercent: 28 });
    } else {
      setSplitPrefs((current) => ({ ...current, vertical: 44 }));
      writeGitGraphPreferences({ detailVerticalSplitPercent: 44 });
    }
  };

  const detailFilesPaneStyle = isFullscreen
    ? { width: `${activeDetailSplitPercent}%`, flexShrink: 0 }
    : { height: `${activeDetailSplitPercent}%`, flexShrink: 0 };

  const detailResizeHandle = (
    <div
      role="separator"
      aria-orientation={isFullscreen ? "vertical" : "horizontal"}
      aria-label={gt`Resize files and diff pane`}
      onPointerDown={handleDetailResizePointerDown}
      onPointerMove={handleDetailResizePointerMove}
      onPointerUp={handleDetailResizePointerUp}
      onDoubleClick={handleDetailResizeDoubleClick}
      className={cn(
        "group relative shrink-0 touch-none select-none bg-border/70 transition-colors hover:bg-primary/50 active:bg-primary",
        isFullscreen ? "w-1 cursor-col-resize" : "h-1 cursor-row-resize",
      )}
    >
      <div
        aria-hidden
        className={cn(
          "absolute",
          isFullscreen ? "inset-y-0 -left-1 -right-1" : "inset-x-0 -top-1 -bottom-1",
        )}
      />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-semibold text-foreground">
            {props.selection.kind === "working-tree" ? (
              <T>Uncommitted changes</T>
            ) : (
              <T>Commit details</T>
            )}
          </span>
          {commit ? (
            <span dir="ltr" className="font-mono text-xs text-muted-foreground">
              {commit.shortSha}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {isFullscreen ? (
            <SharedTooltipTrigger
              label={gt`Exit fullscreen`}
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Exit fullscreen`}
                  onClick={props.onExitFullscreen}
                />
              }
            >
              <Minimize2Icon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
          <SharedTooltipTrigger
            label={gt`Close details`}
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Close details`}
                onClick={props.onClose}
              />
            }
          >
            <XIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
      </div>

      {props.selection.kind === "commit" ? (
        commitDetailQuery.isPending && !commitDetail ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" aria-hidden />
            <T>Loading commit details...</T>
          </div>
        ) : commitDetailQuery.error && !commitDetail ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>
                <T>Failed to load commit</T>
              </EmptyTitle>
              <EmptyDescription>{commitDetailQuery.error}</EmptyDescription>
            </EmptyHeader>
            <Button variant="outline" size="xs" onClick={commitDetailQuery.refresh}>
              <T>Retry</T>
            </Button>
          </Empty>
        ) : commit && commitDetail ? (
          <div
            ref={detailSplitRef}
            className={cn(
              "flex min-h-0 flex-1 overflow-hidden",
              isFullscreen ? "flex-row" : "flex-col",
            )}
          >
            <div
              className="flex min-h-0 min-w-0 flex-col overflow-hidden"
              style={detailFilesPaneStyle}
            >
              <ScrollArea className="min-h-0 flex-1">
                <div className="space-y-3 p-3">
                  <div className="space-y-1">
                    <h2 dir="auto" className="text-sm leading-snug font-semibold text-foreground">
                      {commit.subject}
                    </h2>
                    {commit.body && commit.body.trim().length > 0 ? (
                      <pre
                        dir="auto"
                        className="font-sans text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground"
                      >
                        {commit.body.trim()}
                      </pre>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => handleCopy("sha", commit.sha)}
                    >
                      {copiedField === "sha" ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                      <span>
                        <T>Copy SHA</T>
                      </span>
                    </Button>

                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        handleCopy(
                          "message",
                          commit.body && commit.body.trim().length > 0
                            ? `${commit.subject}\n\n${commit.body.trim()}`
                            : commit.subject,
                        )
                      }
                    >
                      {copiedField === "message" ? (
                        <CheckIcon aria-hidden />
                      ) : (
                        <CopyIcon aria-hidden />
                      )}
                      <span>
                        <T>Copy message</T>
                      </span>
                    </Button>

                    {checkoutableRefs.length === 1 ? (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={!canCheckout || isCheckingOut}
                        onClick={() => handleCheckout(checkoutableRefs[0]!)}
                      >
                        {isCheckingOut ? (
                          <Spinner size="sm" aria-hidden />
                        ) : (
                          <GitBranchIcon aria-hidden />
                        )}
                        <span dir="ltr" className="max-w-36 truncate">
                          {gt`Checkout ${{ branch: checkoutableRefs[0]!.name }}`}
                        </span>
                      </Button>
                    ) : checkoutableRefs.length > 1 ? (
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={!canCheckout || isCheckingOut}
                            />
                          }
                        >
                          {isCheckingOut ? (
                            <Spinner size="sm" aria-hidden />
                          ) : (
                            <GitBranchIcon aria-hidden />
                          )}
                          <span>
                            <T>Checkout branch</T>
                          </span>
                        </MenuTrigger>
                        <MenuPopup align="start">
                          {checkoutableRefs.map((ref) => (
                            <MenuItem key={ref.fullName} onClick={() => handleCheckout(ref)}>
                              {ref.isRemote ? (
                                <GlobeIcon aria-hidden />
                              ) : (
                                <GitBranchIcon aria-hidden />
                              )}
                              <MenuItemLabel>
                                <span dir="ltr">{ref.name}</span>
                              </MenuItemLabel>
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    ) : null}

                    <Button
                      variant="outline"
                      size="xs"
                      disabled={!canCreateBranch}
                      onClick={() => setIsCreateBranchOpen(true)}
                    >
                      <GitBranchPlusIcon aria-hidden />
                      <span>
                        <T>Create branch</T>
                      </span>
                    </Button>

                    <Button
                      variant="outline"
                      size="xs"
                      disabled={!props.canCreateWorktree}
                      onClick={() => {
                        const preferredLocal = commit.refs.find((ref) => ref.kind === "local");
                        props.onCreateWorktreeFromCommit(
                          preferredLocal?.name ?? commit.sha,
                          preferredLocal?.name ?? commit.shortSha,
                        );
                      }}
                    >
                      <FolderPlusIcon aria-hidden />
                      <span>
                        <T>New worktree</T>
                      </span>
                    </Button>

                    <Button variant="secondary" size="xs" onClick={handleStartNewThread}>
                      <SquarePenIcon aria-hidden />
                      <span>
                        <T>New thread</T>
                      </span>
                    </Button>
                  </div>

                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">
                      <T>Author</T>
                    </dt>
                    <dd className="min-w-0 truncate text-foreground">
                      {commit.authorName}{" "}
                      {commit.authorEmail ? (
                        <span className="text-muted-foreground">{`<${commit.authorEmail}>`}</span>
                      ) : null}
                    </dd>

                    <dt className="text-muted-foreground">
                      <T>Date</T>
                    </dt>
                    <dd className="text-foreground">
                      {formatDateTimeTimestamp(commit.authorDate, timestampFormat)}
                    </dd>

                    {commit.committerName && commit.committerName !== commit.authorName ? (
                      <>
                        <dt className="text-muted-foreground">
                          <T>Committer</T>
                        </dt>
                        <dd className="min-w-0 truncate text-foreground">
                          {commit.committerName}
                          {commit.committerDate
                            ? ` · ${formatDateTimeTimestamp(commit.committerDate, timestampFormat)}`
                            : ""}
                        </dd>
                      </>
                    ) : null}

                    <dt className="text-muted-foreground">
                      <T>SHA</T>
                    </dt>
                    <dd dir="ltr" className="truncate font-mono text-2xs text-foreground">
                      {commit.sha}
                    </dd>

                    {commit.parents.length > 0 ? (
                      <>
                        <dt className="text-muted-foreground">
                          <T>Parents</T>
                        </dt>
                        <dd className="flex flex-wrap items-center gap-1">
                          {commit.parents.map((parentSha) => (
                            <Button
                              key={parentSha}
                              variant="outline"
                              size="micro"
                              onClick={() => props.onSelectCommit(parentSha)}
                            >
                              <span dir="ltr" className="font-mono">
                                {parentSha.slice(0, 7)}
                              </span>
                            </Button>
                          ))}
                        </dd>
                      </>
                    ) : null}

                    {commit.refs.length > 0 ? (
                      <>
                        <dt className="text-muted-foreground">
                          <T>Refs</T>
                        </dt>
                        <dd className="flex flex-wrap items-center gap-1">
                          {commit.refs.slice(0, MAX_DETAIL_REF_PILLS).map((ref) =>
                            ref.worktreePath ? (
                              <SharedTooltipTrigger
                                key={ref.fullName}
                                label={gt`Switch to worktree: ${{ path: ref.worktreePath }}`}
                                render={
                                  <Button
                                    variant={
                                      ref.isCurrent || ref.kind === "head" ? "default" : "outline"
                                    }
                                    size="micro"
                                    onClick={() => props.onSelectWorktree(ref.worktreePath!)}
                                  />
                                }
                              >
                                <FolderTreeIcon aria-hidden className="size-2.5" />
                                <span dir="ltr">{ref.name}</span>
                              </SharedTooltipTrigger>
                            ) : (
                              <Badge
                                key={ref.fullName}
                                size="sm"
                                variant={
                                  ref.isCurrent || ref.kind === "head"
                                    ? "default"
                                    : ref.kind === "tag"
                                      ? "warning"
                                      : "outline"
                                }
                              >
                                {ref.kind === "tag" ? (
                                  <TagIcon aria-hidden className="size-2.5" />
                                ) : ref.kind === "remote" ? (
                                  <GlobeIcon aria-hidden className="size-2.5" />
                                ) : (
                                  <GitBranchIcon aria-hidden className="size-2.5" />
                                )}
                                <span dir="ltr">{ref.name}</span>
                              </Badge>
                            ),
                          )}
                          {commit.refs.length > MAX_DETAIL_REF_PILLS ? (
                            <Badge size="sm" variant="secondary">
                              {`+${commit.refs.length - MAX_DETAIL_REF_PILLS}`}
                            </Badge>
                          ) : null}
                        </dd>
                      </>
                    ) : null}

                    {linkedThreads.length > 0 ? (
                      <>
                        <dt className="text-muted-foreground">
                          <T>Threads</T>
                        </dt>
                        <dd className="flex flex-wrap items-center gap-1">
                          {linkedThreads.map((thread) => (
                            <Button
                              key={thread.threadId}
                              variant="secondary"
                              size="micro"
                              className="max-w-48"
                              onClick={() => props.onOpenThread(thread.threadId)}
                            >
                              <MessageSquareIcon aria-hidden />
                              <span dir="auto" className="truncate">
                                {thread.title}
                              </span>
                            </Button>
                          ))}
                        </dd>
                      </>
                    ) : null}
                  </dl>

                  <div className="space-y-1 border-t border-border/50 pt-2">
                    <div className="flex items-center justify-between px-1 text-xs">
                      <span className="font-medium text-foreground">
                        {gt`${plural(
                          { count: commitDetail.files.length },
                          {
                            one: part`${{ count: commitDetail.files.length }} changed file`,
                            other: part`${{ count: commitDetail.files.length }} changed files`,
                          },
                        )}`}
                      </span>
                      <span className="flex items-center gap-1.5 font-mono text-2xs tabular-nums">
                        {commitDetail.totalAdditions > 0 ? (
                          <span className="text-success-foreground">
                            +{commitDetail.totalAdditions}
                          </span>
                        ) : null}
                        {commitDetail.totalDeletions > 0 ? (
                          <span className="text-destructive-foreground">
                            -{commitDetail.totalDeletions}
                          </span>
                        ) : null}
                      </span>
                    </div>

                    {commitDetail.files.length === 0 ? (
                      <p className="px-2 py-2 text-xs text-muted-foreground">
                        <T>No changed files in this commit.</T>
                      </p>
                    ) : (
                      <div className="space-y-0.5">
                        {commitDetail.files.slice(0, 200).map((file) => {
                          const key = `commit:${commit.sha}:${file.path}`;
                          return (
                            <ChangedFileRow
                              key={key}
                              file={file}
                              isSelected={activeFile?.key === key}
                              onSelect={() => setSelectedFileKey(key)}
                            />
                          );
                        })}
                        {(commitDetail.totalFileCount ?? commitDetail.files.length) >
                        Math.min(200, commitDetail.files.length) ? (
                          <p className="px-2 py-1.5 text-2xs text-muted-foreground">
                            {gt`Showing first ${{ shown: Math.min(200, commitDetail.files.length) }} of ${{ total: commitDetail.totalFileCount ?? commitDetail.files.length }} changed files.`}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              </ScrollArea>
            </div>

            {detailResizeHandle}

            {activeFile ? (
              <GitGraphFileDiffView
                key={activeFile.key}
                environmentId={props.environmentId}
                cwd={props.cwd}
                target={activeFile.target}
                path={activeFile.path}
                previousPath={activeFile.previousPath}
              />
            ) : (
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyTitle>
                    <T>Select a file</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Choose a changed file to inspect its diff.</T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        ) : null
      ) : workingTreeQuery.isPending && !workingTree ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <Spinner size="sm" aria-hidden />
          <T>Loading uncommitted changes...</T>
        </div>
      ) : workingTreeQuery.error && !workingTree ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>
              <T>Failed to load working tree</T>
            </EmptyTitle>
            <EmptyDescription>{workingTreeQuery.error}</EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" size="xs" onClick={workingTreeQuery.refresh}>
            <T>Retry</T>
          </Button>
        </Empty>
      ) : workingTree ? (
        <div
          ref={detailSplitRef}
          className={cn(
            "flex min-h-0 flex-1 overflow-hidden",
            isFullscreen ? "flex-row" : "flex-col",
          )}
        >
          <div
            className="flex min-h-0 min-w-0 flex-col overflow-hidden"
            style={detailFilesPaneStyle}
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/40 px-3 py-2 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                {workingTree.branch ? (
                  <Badge size="sm" variant="outline">
                    <GitBranchIcon aria-hidden className="size-2.5" />
                    <span dir="ltr">{workingTree.branch}</span>
                  </Badge>
                ) : null}
                <span className="text-muted-foreground">
                  <T>Read-only preview</T>
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="flex items-center gap-1.5 font-mono text-2xs tabular-nums">
                  {workingTree.summary.insertions > 0 ? (
                    <span className="text-success-foreground">
                      +{workingTree.summary.insertions}
                    </span>
                  ) : null}
                  {workingTree.summary.deletions > 0 ? (
                    <span className="text-destructive-foreground">
                      -{workingTree.summary.deletions}
                    </span>
                  ) : null}
                </span>
                <Button variant="secondary" size="micro" onClick={handleStartNewThread}>
                  <SquarePenIcon aria-hidden />
                  <span>
                    <T>New thread</T>
                  </span>
                </Button>
              </div>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="space-y-2 p-2">
                {workingTree.summary.totalCount === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                    <T>Working tree is clean.</T>
                  </p>
                ) : (
                  <>
                    {renderWorkingTreeSection("staged", gt`Staged`, workingTree.staged)}
                    {renderWorkingTreeSection("unstaged", gt`Unstaged`, workingTree.unstaged)}
                    {renderWorkingTreeSection("untracked", gt`Untracked`, workingTree.untracked)}
                  </>
                )}
              </div>
            </ScrollArea>
          </div>

          {detailResizeHandle}

          {activeFile ? (
            <GitGraphFileDiffView
              key={activeFile.key}
              environmentId={props.environmentId}
              cwd={props.cwd}
              target={activeFile.target}
              path={activeFile.path}
              previousPath={activeFile.previousPath}
            />
          ) : (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyTitle>
                  <T>No uncommitted changes</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Select a modified or untracked file to preview its diff.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      ) : null}

      <CreateBranchDialog
        open={isCreateBranchOpen}
        onOpenChange={setIsCreateBranchOpen}
        commit={commit}
        canCreate={canCreateBranch}
        isPending={isCreatingBranch}
        onSubmit={handleCreateBranchSubmit}
      />
    </div>
  );
}
