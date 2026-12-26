import type { GitGraphWorktree } from "@t3tools/contracts/gitGraph";
import { T, useGT, Var } from "gt-react";
import { FolderPlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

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
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { isValidGitBranchName } from "./gitGraphPreferences";

export function CreateWorktreeDialog({
  open,
  onOpenChange,
  baseLabel,
  canCreate,
  isPending,
  onSubmit,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly baseLabel: string;
  readonly canCreate: boolean;
  readonly isPending: boolean;
  readonly onSubmit: (branchName: string) => void;
}) {
  const gt = useGT();
  const [branchName, setBranchName] = useState("");
  const trimmed = branchName.trim();
  const isValid = isValidGitBranchName(trimmed);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setBranchName("");
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Create worktree</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Create a new managed worktree starting at{" "}
              <code className="font-mono text-foreground">
                <Var>{baseLabel}</Var>
              </code>
              .
            </T>
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!isValid || !canCreate || isPending) return;
            onSubmit(trimmed);
          }}
        >
          <DialogPanel>
            <div className="space-y-1.5">
              <label htmlFor="git-graph-new-worktree-branch" className="text-xs font-medium">
                <T>New branch name</T>
              </label>
              <Input
                id="git-graph-new-worktree-branch"
                font="mono"
                autoFocus
                placeholder={gt`feat/my-worktree`}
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
              {isPending ? <Spinner size="sm" aria-hidden /> : <FolderPlusIcon aria-hidden />}
              <span>
                <T>Create worktree</T>
              </span>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function RemoveWorktreeDialog({
  worktree,
  onOpenChange,
  canRemove,
  isPending,
  onConfirm,
}: {
  readonly worktree: GitGraphWorktree | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly canRemove: boolean;
  readonly isPending: boolean;
  readonly onConfirm: (force: boolean) => void;
}) {
  const [force, setForce] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setForce(false);
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={worktree !== null} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Remove worktree</T>
          </DialogTitle>
          <DialogDescription>
            {worktree ? (
              <T>
                Remove linked worktree{" "}
                <code className="font-mono text-foreground">
                  <Var>{worktree.branch ?? worktree.path}</Var>
                </code>{" "}
                from disk? The Git branch itself is preserved.
              </T>
            ) : null}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {worktree ? (
            <p
              dir="ltr"
              className="truncate rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 font-mono text-2xs text-muted-foreground"
            >
              {worktree.path}
            </p>
          ) : null}
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
            <Checkbox checked={force} onCheckedChange={(checked) => setForce(checked === true)} />
            <span>
              <T>Force remove even with uncommitted changes</T>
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
          <Button
            variant="destructive"
            size="sm"
            disabled={!canRemove || isPending}
            onClick={() => onConfirm(force)}
          >
            {isPending ? <Spinner size="sm" aria-hidden /> : <Trash2Icon aria-hidden />}
            <span>
              <T>Remove worktree</T>
            </span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
