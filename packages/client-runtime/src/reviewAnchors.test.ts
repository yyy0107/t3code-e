import { COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS } from "@t3tools/contracts/composerContext";
import {
  formatComposerContextReference,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import { DIFF_EXCERPT_TRUNCATION_MARKER, type DiffExcerptLine } from "@t3tools/shared/diffExcerpt";
import { buildReviewCommentContextRecord } from "@t3tools/shared/reviewCommentFormat";
import { expect, it } from "vite-plus/test";
import { placedReviewComments } from "./reviewAnchorCopy.ts";
import {
  confirmReviewRebind,
  nativeReviewAnchorSection,
  nativeReviewRebindRows,
  resolveReviewAnchors,
  selectNativeReviewAnchor,
  selectReviewAnchor,
  updateReviewDraft,
  type ReviewAnchorBlock,
  type ReviewAnchorSection,
} from "./reviewAnchors.ts";

function add(n: number, content = "keep"): DiffExcerptLine {
  return {
    change: "add",
    newLineNumber: n,
    newPosition: n,
    oldLineNumber: null,
    oldPosition: 1,
    content,
  };
}

const note = buildReviewCommentContextRecord(
  {
    sectionId: "git:working-tree",
    sectionTitle: "Working tree",
    filePath: "src/test.ts",
    lines: [add(1, "first"), add(2)],
    startIndex: 1,
    endIndex: 1,
  },
  "check this",
);
const file: ReviewAnchorBlock = {
  blockId: "first",
  path: note.filePath,
  previousPath: null,
  revision: 1,
  expandedContext: false,
  coverage: "ready",
  lines: [add(1, "first"), add(2, "other")],
};
function section(...blocks: ReviewAnchorBlock[]): ReviewAnchorSection {
  return { sectionId: note.sectionId, scopeKey: "owner", listing: "complete", blocks };
}

it("prefers the quoted coordinates across blocks, then follows only a unique complete copy", () => {
  const moved = { ...file, lines: [add(1), add(2, "other")] };
  const original = { ...file, blockId: "second", lines: [add(2), add(3)] };
  const matched = resolveReviewAnchors(section(moved, original), [note]);
  expect(matched.issues).toEqual([]);
  expect(matched.placements.get(note.contextId)).toMatchObject({
    blockId: "second",
    comment: { startIndex: 0, diff: note.diff },
  });
  expect(matched.changes).toHaveLength(1);
  const quote = { ...note, text: "", diff: note.diff.replace("\n", "\r\n") };
  const shifted = resolveReviewAnchors(
    section({ ...file, coverage: "pending", path: "other.ts" }, moved),
    [quote],
  );
  expect(shifted.changes[0]?.replacement).toMatchObject({
    contextId: note.contextId,
    text: "",
    rangeLabel: "+1",
    diff: "@@ -0,0 +1,1 @@\n+keep",
  });
  expect(placedReviewComments(shifted.placements)).toEqual([]);
});

it("keeps one unresolved issue and never rewrites a draft on missing or inconclusive evidence", () => {
  const exact = { ...file, lines: [add(2)] };
  const context = { ...note, diff: "@@ -5,1 +5,1 @@\n keep" };
  const cases = [
    [section(file), note, "excerpt-missing"],
    [section(), note, "file-not-in-diff"],
    [section({ ...file, path: "src/Test.ts" }), note, "file-not-in-diff"],
    [
      section({
        ...file,
        lines: [{ ...add(2), change: "delete", oldLineNumber: 2, newLineNumber: null }],
      }),
      note,
      "excerpt-missing",
    ],
    [section({ ...file, lines: [add(1), add(2, "other"), add(3)] }), note, "ambiguous"],
    [section(exact, { ...exact, blockId: "second" }), note, "ambiguous"],
    [section({ ...file, coverage: "pending" }, exact), note, "pending"],
    [section({ ...file, coverage: "error" }), note, "error"],
    [section({ ...file, coverage: "non-text" }), note, "non-text"],
    [{ ...section(exact), listing: "partial" }, note, "limited"],
    [{ ...section(), listing: "loading" }, note, "pending"],
    [section({ ...exact, visibleLineCount: 0 }), note, "limited"],
    [section(exact), { ...note, diff: note.diff + DIFF_EXCERPT_TRUNCATION_MARKER }, "limited"],
    [section(file), context, "limited"],
    [section(file), { ...note, diff: "" }, "legacy"],
    [
      section({ ...file, lines: [add(1), add(2)] }),
      { ...note, diff: "@@ -0,0 +1,1 @@\n+keep\n@@ -0,0 +5,1 @@\n+keep" },
      "limited",
    ],
  ] as const;
  for (const [snapshot, expected, reason] of cases) {
    const result = resolveReviewAnchors(snapshot, [expected]);
    expect(result.placements.size, reason).toBe(0);
    expect(result.changes).toEqual([]);
    expect(result.issues).toMatchObject([{ note: expected, reason }]);
  }
});

it("does not read lines for other sections or non-diff context", () => {
  const snapshot = section({
    ...file,
    get lines(): readonly DiffExcerptLine[] {
      throw new Error("unexpected line projection");
    },
  });
  for (const item of [
    { ...note, sectionId: "file:src/test.ts" },
    { ...note, sectionId: "pull-request:7" },
    { ...note, fenceLanguage: "ts" },
  ]) {
    expect(resolveReviewAnchors({ ...snapshot, sectionId: item.sectionId }, [item])).toBe(
      resolveReviewAnchors(snapshot, []),
    );
  }
  expect(resolveReviewAnchors(snapshot, [{ ...note, sectionId: "turn:2" }]).issues).toEqual([]);
  const folders = ["", "src", "src/nested"];
  expect(
    resolveReviewAnchors({ ...snapshot, repository: { selected: "", folders } }, [note]).issues,
  ).toEqual([]);
  expect(
    resolveReviewAnchors(
      { ...snapshot, repository: { selected: null, folders: [...folders, "src"] } },
      [note],
    ).issues,
  ).toMatchObject([{ reason: "ambiguous" }]);
});

it("preserves separate runs when an excerpt spanning two hunks moves", () => {
  const diff = "@@ -0,0 +1,1 @@\n+keep\n@@ -0,0 +5,1 @@\n+also";
  const { changes } = resolveReviewAnchors(section({ ...file, lines: [add(3), add(7, "also")] }), [
    { ...note, startIndex: 0, diff },
  ]);
  expect(changes[0]?.replacement.diff).toBe("@@ -0,0 +3,1 @@\n+keep\n@@ -0,0 +7,1 @@\n+also");
});

it("expires a candidate when hydration replaces rows in place, even if their contents match", () => {
  let lines = file.lines;
  const snapshot = section({
    ...file,
    get lines() {
      return lines;
    },
  });
  const anchors = resolveReviewAnchors(snapshot, [note]);
  const intent = selectReviewAnchor(snapshot, anchors.issues[0]!, file.blockId, {
    startIndex: 0,
    endIndex: 0,
  });
  expect(confirmReviewRebind(snapshot, anchors, intent)?.replacement.rangeLabel).toBe("+1");
  lines = [...lines];
  expect(confirmReviewRebind(snapshot, anchors, intent)).toBeNull();
});

it("highlights only the tapped native rows and resets a range on long press", () => {
  const rows = file.lines.map((line, index) => ({
    ...line,
    kind: "line" as const,
    id: String(index),
  }));
  const snapshot = nativeReviewAnchorSection({
    scopeKey: "owner",
    sectionId: note.sectionId,
    pending: false,
    failed: false,
    incomplete: false,
    parsed: {
      kind: "files",
      notice: null,
      files: [{ id: "block", path: file.path, previousPath: null, rows, cacheKey: "patch" }],
    },
  });
  const anchors = resolveReviewAnchors(snapshot, [note]);
  const row = { filePath: file.path, lineIndex: 1, lines: rows };
  const first = selectNativeReviewAnchor(snapshot, { issue: anchors.issues[0]! }, row, false);
  const range = selectNativeReviewAnchor(snapshot, first, { ...row, lineIndex: 0 }, false);
  expect(
    nativeReviewRebindRows(
      range,
      new Map([
        ["0", "a"],
        ["1", "b"],
      ]),
    ),
  ).toEqual(["a", "b"]);
  expect(confirmReviewRebind(snapshot, anchors, range)?.replacement.rangeLabel).toBe("+1 to +2");
  expect(selectNativeReviewAnchor(snapshot, range, row, true).target?.replacement?.rangeLabel).toBe(
    "+2",
  );
});

it("requires confirmation for a rename, preserving duplicate references and refusing stale selections", () => {
  const renamed = { ...file, path: "src/new.ts", previousPath: file.path };
  const snapshot = section(renamed, { ...file, blockId: "unrelated", path: "unrelated.ts" });
  const expected = { ...note, text: "  check this  " };
  const anchors = resolveReviewAnchors(snapshot, [expected]);
  const issue = anchors.issues[0]!;
  expect(issue).toMatchObject({ reason: "renamed", targetPath: renamed.path });
  const span = { startIndex: 0, endIndex: 1 };
  expect(selectReviewAnchor(snapshot, issue, "unrelated", span).target).toBeUndefined();
  const intent = selectReviewAnchor(snapshot, issue, renamed.blockId, span);
  const edit = confirmReviewRebind(snapshot, anchors, intent)!;
  expect(edit.replacement).toMatchObject({
    contextId: note.contextId,
    text: expected.text,
    filePath: renamed.path,
    rangeLabel: "+1 to +2",
    diff: "@@ -0,0 +1,2 @@\n+first\n+other",
  });
  for (const stale of [
    { ...snapshot, scopeKey: "other owner" },
    section({ ...renamed, revision: 2 }),
    section({ ...renamed, lines: [...renamed.lines] }),
    section({ ...renamed, coverage: "error" }),
  ]) {
    expect(confirmReviewRebind(stale, resolveReviewAnchors(stale, [expected]), intent)).toBeNull();
  }
  const chip = formatComposerContextReference(note);
  const text = `before ${chip} and ${chip} after`;
  const context = { version: 1 as const, records: [expected] };
  const result = updateReviewDraft(text, context, [edit])!;
  const nextChip = formatComposerContextReference(edit.replacement);
  expect(result.text).toBe(`before ${nextChip} and ${nextChip} after`);
  expect(result.context.records).toEqual([edit.replacement]);
  expect(
    projectComposerContextForProvider({ ...result, records: result.context.records }).match(
      /check this/g,
    ),
  ).toHaveLength(1);
  expect(
    updateReviewDraft(text, { ...context, records: [{ ...expected, text: "edited" }] }, [edit]),
  ).toBeNull();
  expect(updateReviewDraft(text, undefined, [edit])).toBeNull();
  expect(updateReviewDraft("before", context, [edit])).toBeNull();
  const huge = section({
    ...renamed,
    lines: [add(1, "X".repeat(COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS)), add(2)],
  });
  expect(selectReviewAnchor(huge, issue, renamed.blockId, span).target?.replacement).toBeNull();
});
