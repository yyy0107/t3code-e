import {
  confirmReviewRebind,
  isCurrentReviewRebind,
  resolveReviewAnchors,
  selectReviewAnchor,
  stepReviewAnchor,
  type ReviewAnchorSection,
  type ReviewRebind,
} from "@t3tools/client-runtime/review-anchors";
import { reviewAnchorCopy as copy } from "@t3tools/client-runtime/review-anchor-copy";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { reviewCommentRangeText } from "~/lib/composerContextRecords";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { textDirection } from "~/textDirection";

const EMPTY_REVIEW_COMMENTS: readonly ReviewCommentContext[] = [];

export interface DraftTextStore {
  readonly get: (entryId: string) => string;
  readonly set: (entryId: string, text: string) => void;
  readonly clear: (entryId?: string) => void;
}

function createDraftTextStore(): DraftTextStore {
  let activeId: string | null = null;
  let activeText = "";
  return {
    get: (entryId) => (activeId === entryId ? activeText : ""),
    set: (entryId, text) => {
      activeId = entryId;
      activeText = text;
    },
    clear: (entryId) => {
      if (entryId === undefined || activeId === entryId) {
        activeId = null;
        activeText = "";
      }
    },
  };
}

export function useDiffReview(target: ScopedThreadRef | DraftId, section: ReviewAnchorSection) {
  const notes = useComposerDraftStore(
    (state) => state.getComposerDraft(target)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const [scopeKey, setScopeKey] = useState(section.scopeKey);
  const [editing, setEditing] = useState<{ scopeKey: string; note: ReviewCommentContext } | null>(
    null,
  );
  const draft = editing?.scopeKey === section.scopeKey ? editing.note : null;
  const setDraft = (note: ReviewCommentContext | null) => {
    setEditing(note ? { scopeKey: section.scopeKey, note } : null);
  };
  const [draftTextStore] = useState(createDraftTextStore);
  const [intent, setIntent] = useState<ReviewRebind<ReviewCommentContext> | null>(null);
  const [changed, setChanged] = useState(false);
  const anchors = resolveReviewAnchors(section, draft ? [...notes, draft] : notes);
  if (scopeKey !== section.scopeKey) {
    setScopeKey(section.scopeKey);
    setIntent(null);
    setChanged(false);
  } else if (intent && !isCurrentReviewRebind(section, anchors, intent)) {
    setChanged(true);
    setIntent(null);
  }

  const movedDraft = draft && anchors.changes.find(({ expected }) => expected.id === draft.id);
  if (movedDraft) setDraft(movedDraft.replacement);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh the existing composer chips after a verified move
  useEffect(() => {
    const changes = anchors.changes.filter(({ expected }) => expected.id !== draft?.id);
    if (changes.length) useComposerDraftStore.getState().replaceReviewComments(target, changes);
  }, [anchors.changes, draft?.id, target]);

  const confirm = () => {
    if (!intent) return;
    const change = confirmReviewRebind(section, anchors, intent);
    if (change && change.expected.id === draft?.id) setDraft(change.replacement);
    else if (!change || !useComposerDraftStore.getState().replaceReviewComments(target, [change]))
      setChanged(true);
    setIntent(null);
  };
  return {
    scopeKey: section.scopeKey,
    anchors,
    draft,
    setDraft,
    draftTextStore,
    intent,
    changed,
    confirm,
    begin: (next: ReviewRebind<ReviewCommentContext>) => {
      setChanged(false);
      setIntent(next);
    },
    clearTarget: () => {
      if (intent) setIntent({ issue: intent.issue });
    },
    step: (direction: 1 | -1, extend: boolean) => {
      if (intent) setIntent(stepReviewAnchor(section, intent, direction, extend));
    },
    select: (blockId: string, comment: ReviewCommentContext) => {
      if (intent)
        setIntent(selectReviewAnchor(section, intent.issue, blockId, comment, comment.selection));
    },
    cancel: () => {
      setIntent(null);
      setChanged(false);
    },
    remove: (note: ReviewCommentContext) => {
      if (note.id === draft?.id) {
        draftTextStore.clear(note.id);
        setDraft(null);
      } else useComposerDraftStore.getState().removeReviewComment(target, note.id);
    },
  };
}
export type DiffReview = ReturnType<typeof useDiffReview>;

export function DiffReviewChecks({
  review,
  reveal,
}: {
  review: DiffReview;
  reveal: (path: string) => void;
}) {
  const m = useMessages();
  const view = useOwnerWindow();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { intent, anchors, draft, changed } = review;
  const { issues } = anchors;
  const editing = issues.some(({ note }) => note.id === draft?.id);
  const open = (expanded ?? editing) || changed;
  if (!issues.length && expanded !== null) setExpanded(null);
  const close = () => {
    review.cancel();
    if (!intent) setExpanded(false);
    trigger.current?.focus();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape exits the local selection before the host closes Review
  useEffect(() => {
    if (!intent && !changed && !(issues.length && open)) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    view.addEventListener("keydown", escape, true);
    return () => view.removeEventListener("keydown", escape, true);
  }, [open, issues.length, changed, intent, view, close]);

  if (!issues.length && !changed) return null;
  const candidate = intent?.target?.replacement;
  return (
    <div className="max-h-[40%] shrink-0 overflow-auto border-b border-border bg-muted/25 px-3 py-1.5 text-xs">
      {issues.length ? (
        <Button
          ref={trigger}
          size="compact"
          variant="ghost"
          aria-expanded={open && !intent}
          aria-keyshortcuts={intent ? "ArrowUp ArrowDown Shift+ArrowUp Shift+ArrowDown" : undefined}
          onKeyDown={(event) => {
            if (!intent || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
            event.preventDefault();
            review.step(event.key === "ArrowDown" ? 1 : -1, event.shiftKey);
          }}
          onClick={() => {
            if (intent || changed) close();
            else setExpanded(!open);
          }}
        >
          {m(copy.count(issues.length))}
        </Button>
      ) : null}
      {intent ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 break-all font-mono" aria-live="polite">
            {intent.issue.targetPath}{" "}
            {candidate ? reviewCommentRangeText(candidate.rangeLabel, m) : null}
          </span>
          <Button size="compact" disabled={!candidate} onClick={review.confirm}>
            {m(copy.confirm)}
          </Button>
          <Button size="compact" variant="outline" onClick={close}>
            {m(copy.cancel)}
          </Button>
          <span className="w-full text-muted-foreground">
            {m(msg("Use ↑ or ↓ to select a line. Hold Shift to extend the selection."))}
          </span>
          {intent.target && !candidate ? <span role="alert">{m(copy.shorter)}</span> : null}
          {candidate ? <pre className="max-h-24 w-full overflow-auto">{candidate.diff}</pre> : null}
        </div>
      ) : (
        <>
          {changed ? (
            <div role="status">
              {m(copy.changed)}{" "}
              <Button size="compact" variant="ghost" onClick={close}>
                {m(copy.cancel)}
              </Button>
            </div>
          ) : null}
          {open ? (
            <div className="divide-y divide-border">
              {issues.some(({ note }) => note.id !== draft?.id) ? (
                <div className="py-1 text-muted-foreground">{m(copy.sending)}</div>
              ) : null}
              {issues.map((issue) => {
                const { note, targetPath } = issue;
                const isDraft = note.id === draft?.id;
                const text = isDraft ? review.draftTextStore.get(note.id) : note.text;
                return (
                  <div key={note.id} className="space-y-1.5 py-2">
                    <div className="break-all font-mono">
                      {note.filePath} {reviewCommentRangeText(note.rangeLabel, m)}
                      {targetPath && targetPath !== note.filePath ? (
                        <span> → {targetPath}</span>
                      ) : null}
                    </div>
                    <div className="text-muted-foreground">{m(copy.reason(issue.reason))}</div>
                    <pre className="max-h-32 overflow-auto rounded-md bg-muted p-2">
                      {note.diff}
                    </pre>
                    {text ? (
                      <div dir={textDirection(text)} className="whitespace-pre-wrap wrap-anywhere">
                        {text}
                      </div>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      {targetPath && (!draft || isDraft) ? (
                        <Button
                          size="compact"
                          variant="outline"
                          onClick={() => {
                            review.begin({ issue });
                            reveal(targetPath);
                            trigger.current?.focus();
                          }}
                        >
                          {m(copy.select)}
                        </Button>
                      ) : null}
                      <Button
                        size="compact"
                        variant="ghost-destructive"
                        onClick={() => review.remove(note)}
                      >
                        {m(isDraft ? copy.cancel : copy.remove)}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
