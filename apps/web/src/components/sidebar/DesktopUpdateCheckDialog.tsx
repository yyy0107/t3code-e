import type {
  DesktopBridge,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@t3tools/contracts/ipc";
import { T, useGT } from "gt-react";
import { useRef } from "react";

import { resolveDesktopUpdateButtonAction } from "../desktopUpdate.logic";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarUpdateReleaseNotes } from "./SidebarUpdateReleaseNotes";

export function shouldOpenDesktopUpdateCheckDialog(result: DesktopUpdateCheckResult): boolean {
  if (!result.checked) return false;
  const { state } = result;
  if (
    state.status === "available" ||
    state.status === "downloaded" ||
    state.status === "downloading" ||
    state.status === "manual"
  ) {
    return true;
  }
  return state.status === "up-to-date" && (state.currentReleaseNotes?.length ?? 0) > 0;
}

export function DesktopUpdateCheckDialog({
  open,
  onOpenChange,
  state,
  shell,
  busy = false,
  onDownload,
  onInstall,
  onOpenDownloads,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly state: DesktopUpdateState | null;
  readonly shell: Pick<DesktopBridge, "openExternal"> | undefined;
  readonly busy?: boolean;
  readonly onDownload?: () => void;
  readonly onInstall?: () => void;
  readonly onOpenDownloads?: () => void;
}) {
  const gt = useGT();
  const closeRef = useRef<HTMLButtonElement>(null);

  if (!state) return null;

  const action = resolveDesktopUpdateButtonAction(state);
  const pendingNotes = state.releaseNotes;
  const currentNotes = state.currentReleaseNotes ?? [];
  const hasPendingNotes = pendingNotes.length > 0;
  const displayedNotes = hasPendingNotes ? pendingNotes : currentNotes;
  const targetVersion = state.downloadedVersion ?? state.availableVersion;

  const title =
    state.status === "downloaded"
      ? gt`Update ready`
      : state.status === "available" || state.status === "manual"
        ? gt`Update available`
        : state.status === "downloading"
          ? gt`Update downloading`
          : gt`You're up to date!`;

  const description =
    state.status === "downloaded"
      ? targetVersion
        ? gt`T3 Code ${{ version: targetVersion }} is ready to install.`
        : gt`A new version of T3 Code is ready to install.`
      : state.status === "available" || state.status === "manual"
        ? targetVersion
          ? gt`T3 Code ${{ version: targetVersion }} is available.`
          : gt`A new version of T3 Code is available.`
        : state.status === "downloading"
          ? targetVersion
            ? gt`T3 Code ${{ version: targetVersion }} is already downloading.`
            : gt`A new version of T3 Code is already downloading.`
          : gt`T3 Code ${{ version: state.currentVersion }} is currently the newest version available.`;

  const primaryAction =
    action === "download" && onDownload
      ? { label: gt`Download`, onClick: onDownload }
      : action === "install" && onInstall
        ? { label: gt`Install`, onClick: onInstall }
        : state.status === "manual" && onOpenDownloads
          ? { label: gt`Open downloads`, onClick: onOpenDownloads }
          : null;

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup
        className="sm:max-w-lg"
        initialFocus={closeRef}
        finalFocus={(closeType) => closeType === "keyboard"}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {displayedNotes.length > 0 ? (
          <ScrollArea scrollFade className="max-h-[min(24rem,calc(100vh-14rem))]">
            <div className="px-6 pb-4">
              <SidebarUpdateReleaseNotes
                embedded
                notes={displayedNotes}
                omittedReleaseCount={hasPendingNotes ? state.omittedReleaseCount : 0}
                shell={shell}
                state={state}
                {...(hasPendingNotes
                  ? {}
                  : {
                      title: gt`Release notes`,
                      version: state.currentVersion,
                    })}
              />
            </div>
          </ScrollArea>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose
            render={
              <Button ref={closeRef} variant="outline" disabled={busy}>
                {primaryAction ? <T>Later</T> : <T>OK</T>}
              </Button>
            }
          />
          {primaryAction ? (
            <Button
              disabled={busy}
              onClick={() => {
                onOpenChange(false);
                primaryAction.onClick();
              }}
            >
              {primaryAction.label}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
