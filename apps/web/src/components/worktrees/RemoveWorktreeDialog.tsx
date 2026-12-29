import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { WorktreesOverviewCheckout } from "@t3tools/client-runtime/state/worktrees-overview";
import { T, useGT, useMessages } from "gt-react";
import { Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import { Alert, AlertDescription } from "../ui/alert";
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
import { toastManager } from "../ui/toast";

export function RemoveWorktreeDialog({
  checkout,
  cwd,
  dirty,
  canRemove,
  onClose,
}: {
  checkout: WorktreesOverviewCheckout;
  cwd: string;
  dirty: boolean | undefined;
  canRemove: boolean;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [force, setForce] = useState(false);
  const [pending, setPending] = useState(false);
  const remove = useAtomCommand(vcsEnvironment.removeWorktree, { reportFailure: false });
  const refresh = useAtomCommand(vcsEnvironment.refreshStatus);
  const disabled = pending || !canRemove || !checkout.canSafelyRemove || (dirty && !force);
  const confirm = async () => {
    if (disabled) return;
    setPending(true);
    const { environmentId, path } = checkout;
    const result = await remove({ environmentId, input: { cwd, path, force } });
    setPending(false);
    if (result._tag === "Success") {
      onClose();
      toastManager.add({ type: "success", title: gt`Removed worktree` });
      void refresh({ environmentId, input: { cwd, omitResult: true } });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not remove worktree`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Worktree removal failed.`,
      });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Remove worktree</T>
          </DialogTitle>
          <DialogDescription>
            <T>Remove this linked worktree from disk? The Git branch itself is preserved.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <p dir="ltr" className="rounded-md bg-muted px-3 py-2 font-mono text-xs break-all">
            {checkout.path}
          </p>
          {checkout.runningAgentCount > 0 ? (
            <Alert variant="warning" size="compact">
              <AlertDescription>
                <T>Stop running agents before removing this worktree.</T>
              </AlertDescription>
            </Alert>
          ) : (
            dirty !== false && (
              <Alert variant={dirty ? "error" : "warning"} size="compact">
                <TriangleAlertIcon aria-hidden />
                <AlertDescription>
                  {dirty
                    ? gt`This worktree has uncommitted changes. Force removal will permanently delete them.`
                    : gt`Changes could not be verified. Force removal may permanently delete uncommitted work.`}
                </AlertDescription>
              </Alert>
            )
          )}
          <label className="flex cursor-pointer items-center gap-2 text-xs">
            <Checkbox
              checked={force}
              disabled={pending}
              onCheckedChange={(checked) => setForce(checked === true)}
            />
            <T>Force remove even with uncommitted changes</T>
          </label>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" size="sm" disabled={pending} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={disabled}
            onClick={() => void confirm()}
          >
            <Trash2Icon aria-hidden />
            {force ? gt`Force remove` : gt`Remove worktree`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
