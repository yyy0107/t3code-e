import { msg, part, plural, type Msg, mSource } from "gt-i18n";
import type { ReviewAnchorIssue, ReviewAnchors } from "./reviewAnchors.ts";

export type ReviewMessageResolver = (message: string | Msg) => string;

export const reviewAnchorCopy = {
  title: msg("Review comments to check"),
  count: (count: number) =>
    msg`${plural(
      { count },
      {
        one: part`${{ count }} comment to check`,
        other: part`${{ count }} comments to check`,
      },
    )}`,
  sending: msg("Sending will include the original excerpt."),
  select: msg("Select new lines"),
  confirm: msg("Use new location"),
  remove: msg("Remove comment"),
  cancel: msg("Cancel"),
  changed: msg("The diff changed again. Select the lines again."),
  shorter: msg("Select fewer lines to fit the excerpt."),
  reason(reason: ReviewAnchorIssue["reason"]) {
    switch (reason) {
      case "ambiguous":
        return msg("Several ranges match this comment.");
      case "excerpt-missing":
        return msg("The quoted lines are no longer in this diff.");
      case "file-not-in-diff":
        return msg("This file is no longer in this diff.");
      case "renamed":
        return msg("The file was renamed.");
      case "pending":
        return msg("Waiting for the diff to load.");
      case "legacy":
        return msg("This excerpt cannot be verified.");
      default:
        return msg("The full diff is unavailable.");
    }
  },
};

/** A stored "12 to 18" range label in the UI language, as the web chip shows it. */
export function reviewCommentRangeText(rangeLabel: string, resolve: ReviewMessageResolver): string {
  const range = /^([+-]?L?\d+) to ([+-]?L?\d+)$/u.exec(rangeLabel);
  return range === null
    ? rangeLabel
    : resolve(
        msg({
          context: "a range of lines in a file or diff",
        })`${{ start: range[1]! }} to ${{ end: range[2]! }}`,
      );
}

/** The adapter also renders PR and file comments, whose positions have separate semantics. */
export function placedReviewComments(
  placements: ReviewAnchors["placements"],
  resolve: ReviewMessageResolver = mSource,
) {
  return Array.from(placements.values()).flatMap(({ blockId, comment }) =>
    comment.text.trim()
      ? [
          {
            ...comment,
            id: comment.contextId,
            blockId,
            rangeLabel: reviewCommentRangeText(comment.rangeLabel, resolve),
          },
        ]
      : [],
  );
}
