import type { PullRequestReviewCommentDraft } from "@t3tools/contracts/pullRequest";

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

export interface DiffLineTarget {
  readonly side: "left" | "right";
  readonly line: number;
}

/**
 * Walks a single-file unified diff patch to resolve a 1-based Gitee diff `position` (counted
 * after the first `@@` hunk header) to its file line number and side.
 */
export function diffPositionToLine(patch: string, position: number): DiffLineTarget | null {
  if (!Number.isSafeInteger(position) || position < 1) return null;
  let oldLine = 0;
  let newLine = 0;
  let seenHunk = false;
  let currentPosition = 0;

  for (const rawLine of patch.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      if (seenHunk) {
        currentPosition += 1;
        if (currentPosition === position) return null;
      } else {
        seenHunk = true;
      }
      continue;
    }
    if (!seenHunk) continue;
    currentPosition += 1;
    if (line.startsWith("+")) {
      if (currentPosition === position) return { side: "right", line: newLine };
      newLine += 1;
    } else if (line.startsWith("-")) {
      if (currentPosition === position) return { side: "left", line: oldLine };
      oldLine += 1;
    } else if (line.startsWith("\\")) {
      // "\ No newline at end of file" advances position without advancing file lines.
      if (currentPosition === position) return null;
    } else {
      if (currentPosition === position) return { side: "right", line: newLine };
      oldLine += 1;
      newLine += 1;
    }
  }
  return null;
}

/**
 * Converts a review comment draft position into Gitee's 1-based diff `position` within a single
 * file's unified diff patch (counting lines after the first `@@` hunk header).
 */
export function lineToDiffPosition(
  patch: string,
  target: PullRequestReviewCommentDraft["position"],
): number | null {
  let oldLine = 0;
  let newLine = 0;
  let seenHunk = false;
  let currentPosition = 0;

  const targetSide =
    target.kind === "deleted" || (target.kind === "context" && target.side === "left")
      ? "LEFT"
      : "RIGHT";
  const targetLine =
    target.kind === "deleted"
      ? target.oldLine
      : target.kind === "added"
        ? target.newLine
        : target.side === "left"
          ? target.oldLine
          : target.newLine;

  for (const rawLine of patch.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      if (seenHunk) currentPosition += 1;
      else seenHunk = true;
      continue;
    }
    if (!seenHunk) continue;
    currentPosition += 1;
    if (line.startsWith("+")) {
      if (targetSide === "RIGHT" && newLine === targetLine) return currentPosition;
      newLine += 1;
    } else if (line.startsWith("-")) {
      if (targetSide === "LEFT" && oldLine === targetLine) return currentPosition;
      oldLine += 1;
    } else if (line.startsWith("\\")) {
      continue;
    } else {
      if (
        (targetSide === "RIGHT" && newLine === targetLine) ||
        (targetSide === "LEFT" && oldLine === targetLine)
      ) {
        return currentPosition;
      }
      oldLine += 1;
      newLine += 1;
    }
  }
  return null;
}
