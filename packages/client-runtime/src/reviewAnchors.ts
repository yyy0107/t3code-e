import {
  COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS,
  ReviewCommentContextRecord,
  type OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import {
  collectComposerContextReferences,
  formatComposerContextReference,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import {
  DIFF_EXCERPT_TRUNCATION_MARKER,
  diffChangeMarker,
  formatDiffExcerpt,
  type DiffExcerptLine,
} from "@t3tools/shared/diffExcerpt";
import {
  buildReviewCommentContextRecord,
  formatReviewSelectedRangeLabel,
  isFileReviewSectionId,
} from "@t3tools/shared/reviewCommentFormat";
import * as Schema from "effect/Schema";

type Side = "additions" | "deletions";
interface Selection {
  readonly side: Side;
  readonly start: number;
  readonly endSide: Side;
  readonly end: number;
}

interface Span {
  readonly startIndex: number;
  readonly endIndex: number;
}

type LocalNote = Pick<
  ReviewCommentContextRecord,
  | "sectionId"
  | "sectionTitle"
  | "filePath"
  | "startIndex"
  | "endIndex"
  | "rangeLabel"
  | "text"
  | "diff"
> & {
  readonly id: string;
  readonly selection?: Selection | undefined;
  readonly fenceLanguage?: string | undefined;
  readonly pullRequest?: unknown;
};
type Note = LocalNote | ReviewCommentContextRecord;
type Coverage = "ready" | "pending" | "limited" | "error" | "non-text";
export interface ReviewAnchorBlock {
  readonly blockId: string;
  readonly path: string;
  readonly previousPath: string | null;
  readonly revision: string | number;
  readonly coverage: Coverage;
  readonly expandedContext: boolean;
  readonly lines: readonly DiffExcerptLine[];
  readonly readSpan?: (span: Span) => readonly DiffExcerptLine[];
  readonly visibleLineCount?: number;
}
export interface ReviewAnchorSection {
  readonly scopeKey: string;
  readonly sectionId: string;
  readonly listing: "complete" | "loading" | "partial" | "error";
  readonly blocks: readonly ReviewAnchorBlock[];
  readonly repository?:
    | {
        readonly selected: string | null;
        readonly folders: readonly string[];
      }
    | undefined;
}
type Failure =
  | {
      readonly kind: "unplaced";
      readonly reason: "file-not-in-diff" | "excerpt-missing" | "ambiguous" | "renamed";
    }
  | { readonly kind: "unverified"; readonly reason: Exclude<Coverage, "ready"> | "legacy" };

export type ReviewAnchorIssue<T extends Note = ReviewCommentContextRecord> = Failure & {
  readonly scopeKey: string;
  readonly note: T;
  readonly targetPath: string | null;
};
export interface ReviewAnchorChange<T extends Note = ReviewCommentContextRecord> {
  readonly expected: T;
  readonly replacement: T;
}
interface Match<T extends Note> {
  readonly blockId: string;
  readonly comment: T;
}
export interface ReviewAnchors<T extends Note = ReviewCommentContextRecord> {
  readonly placements: ReadonlyMap<string, Match<T>>;
  readonly issues: readonly ReviewAnchorIssue<T>[];
  readonly changes: readonly ReviewAnchorChange<T>[];
}
const EMPTY: ReviewAnchors<never> = { placements: new Map(), issues: [], changes: [] };
const limited = { kind: "unverified", reason: "limited" } as const;
const ambiguous = { kind: "unplaced", reason: "ambiguous" } as const;
const isRecord = Schema.is(ReviewCommentContextRecord);

function id(note: Note) {
  return "id" in note ? note.id : note.contextId;
}

function isDiffNote(note: Note) {
  return (
    !isFileReviewSectionId(note.sectionId) &&
    !note.sectionId.startsWith("pull-request:") &&
    note.pullRequest === undefined &&
    (note.fenceLanguage ?? "diff") === "diff"
  );
}

function sameReviewAnchor(a: Note, b: Note): boolean {
  if (a === b) return true;
  const first = "selection" in a ? a.selection : undefined;
  const second = "selection" in b ? b.selection : undefined;
  return (
    id(a) === id(b) &&
    a.sectionId === b.sectionId &&
    a.sectionTitle === b.sectionTitle &&
    a.filePath === b.filePath &&
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.rangeLabel === b.rangeLabel &&
    a.diff === b.diff &&
    a.text === b.text &&
    a.fenceLanguage === b.fenceLanguage &&
    a.pullRequest === b.pullRequest &&
    first?.start === second?.start &&
    first?.end === second?.end &&
    first?.side === second?.side &&
    first?.endSide === second?.endSide &&
    (!("label" in a) || ("label" in b && a.label === b.label))
  );
}

/** An asynchronous refresh or confirmation may only replace the record it read. */
export function reviewAnchorReplacement<T extends Note>(
  current: T,
  changes: readonly ReviewAnchorChange<T>[],
) {
  const next = changes.find(({ expected }) => sameReviewAnchor(current, expected))?.replacement;
  return next &&
    id(next) === id(current) &&
    next.sectionId === current.sectionId &&
    next.text === current.text &&
    isDiffNote(current) &&
    isDiffNote(next) &&
    !sameReviewAnchor(current, next) &&
    (!("contextId" in next) || isRecord(next))
    ? next
    : null;
}

function lineText(line: DiffExcerptLine) {
  return diffChangeMarker(line.change) + line.content.replace(/\r$/, "");
}

function parseQuote(diff: string) {
  const rows: string[] = [];
  const runs: number[] = [];
  const context: number[] = [];
  let oldPosition = 0;
  let newPosition = 0;
  let nextNewLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const text of diff.replaceAll("\r\n", "\n").split("\n")) {
    const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(text);
    if (header) {
      if (oldLeft || newLeft) return null;
      oldLeft = Number(header[2]);
      newLeft = Number(header[4]);
      if (!oldLeft && !newLeft) return null;
      if (rows.length === 0) {
        oldPosition = Number(header[1]) + (oldLeft === 0 ? 1 : 0);
        newPosition = Number(header[3]) + (newLeft === 0 ? 1 : 0);
      }
      nextNewLine = Number(header[3]) + (newLeft === 0 ? 1 : 0);
      runs.push(rows.length);
      continue;
    }
    if (!/^[ +-]/.test(text)) return null;
    if (text[0] === " ") context.push(nextNewLine);
    if (text[0] !== "+") oldLeft--;
    if (text[0] !== "-") {
      newLeft--;
      nextNewLine++;
    }
    if (oldLeft < 0 || newLeft < 0) return null;
    rows.push(text);
  }
  return oldLeft || newLeft || !rows.length
    ? null
    : { rows, runs, context, oldPosition, newPosition };
}

type Quote = NonNullable<ReturnType<typeof parseQuote>>;
type Lines = readonly DiffExcerptLine[];
const quotes = new WeakMap<Note, Quote | null>();
const firstLineIndexes = new WeakMap<Lines, Map<string, number[]>>();

function candidates(lines: Lines, text: string) {
  let index = firstLineIndexes.get(lines);
  if (!index) {
    index = new Map();
    for (let i = 0; i < lines.length; i++) {
      const key = lineText(lines[i]!);
      const offsets = index.get(key);
      if (offsets) offsets.push(i);
      else index.set(key, [i]);
    }
    firstLineIndexes.set(lines, index);
  }
  return index.get(text) ?? [];
}

function lowerBound(lines: Lines, position: number, side: Side) {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const line = lines[mid]!;
    const value = side === "additions" ? line.newPosition : line.oldPosition;
    if (value < position) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function positionIndex(lines: Lines, quote: Quote) {
  return Math.max(
    lowerBound(lines, quote.newPosition, "additions"),
    lowerBound(lines, quote.oldPosition, "deletions"),
  );
}

function atSelection(lines: Lines, span: Span, selection: Selection) {
  const first = lines[span.startIndex];
  const last = lines[span.endIndex];
  return (
    first &&
    last &&
    (selection.side === "additions" ? first.newLineNumber : first.oldLineNumber) ===
      selection.start &&
    (selection.endSide === "additions" ? last.newLineNumber : last.oldLineNumber) === selection.end
  );
}

type Search = {
  readonly exact?: Span;
  readonly original?: boolean;
  readonly alternatives: readonly Span[];
  readonly limited: boolean;
};
const searches = new WeakMap<Lines, WeakMap<Note, Search>>();

function search(lines: Lines, note: Note, quote: Quote): Search {
  let cache = searches.get(lines);
  const cached = cache?.get(note);
  if (cached) return cached;
  if (!cache) {
    cache = new WeakMap();
    searches.set(lines, cache);
  }
  const result = searchLines(lines, note, quote);
  cache.set(note, result);
  return result;
}

function searchLines(lines: Lines, note: Note, quote: Quote): Search {
  const spanAt = (startIndex: number) => ({
    startIndex,
    endIndex: startIndex + quote.rows.length - 1,
  });
  const original = spanAt(positionIndex(lines, quote));
  const excerpt = (span: Span) =>
    formatDiffExcerpt(lines.slice(span.startIndex, span.endIndex + 1)).replace(/\r$/gm, "");
  if (original.endIndex < lines.length && excerpt(original) === note.diff.replace(/\r$/gm, "")) {
    return { exact: original, original: true, alternatives: [], limited: false };
  }
  // Only the consumed side has a coordinate for pure additions or deletions.
  const selection = "selection" in note ? note.selection : undefined;
  if (
    selection &&
    quote.runs.length === 1 &&
    quote.rows.every((line) => line[0] === (selection.side === "additions" ? "+" : "-"))
  ) {
    let index = lowerBound(lines, selection.start, selection.side);
    while (
      lines[index] &&
      (selection.side === "additions"
        ? lines[index]!.newLineNumber
        : lines[index]!.oldLineNumber) === null
    )
      index++;
    const span = spanAt(index);
    if (
      atSelection(lines, span, selection) &&
      quote.rows.every((text, offset) => lineText(lines[index + offset]!) === text) &&
      !excerpt(span).includes("\n@@")
    ) {
      return { exact: span, alternatives: [], limited: false };
    }
  }
  const alternatives: Span[] = [];
  let budget = 200_000;
  let missingRun = false;
  for (const start of candidates(lines, quote.rows[0]!)) {
    const span = spanAt(start);
    if (span.endIndex >= lines.length) continue;
    if ((budget -= quote.rows.length) < 0) return { alternatives, limited: true };
    if (!quote.rows.every((text, offset) => lineText(lines[start + offset]!) === text)) continue;
    const runs = excerpt(span)
      .split("\n")
      .flatMap((line, index) => (line.startsWith("@@") ? [index] : []));
    if (
      runs.length !== quote.runs.length ||
      runs.some((offset, i) => offset !== quote.runs[i]! + i)
    ) {
      missingRun = true;
      continue;
    }
    alternatives.push(span);
    if (alternatives.length === 2) break;
  }
  return { alternatives, limited: missingRun || (quote.runs.length > 1 && !alternatives.length) };
}

function locate(
  blocks: readonly ReviewAnchorBlock[],
  note: Note,
): Failure | { kind: "matched"; block: ReviewAnchorBlock; span: Span; unchanged: boolean } {
  if (note.diff.endsWith(DIFF_EXCERPT_TRUNCATION_MARKER)) return limited;
  let quote = quotes.get(note);
  if (quote === undefined) {
    quote = parseQuote(note.diff);
    quotes.set(note, quote);
  }
  if (!quote) return { kind: "unverified", reason: "legacy" };
  const only = blocks.length === 1 ? blocks[0] : undefined;
  if (
    only?.readSpan &&
    "selection" in note &&
    note.selection &&
    note.endIndex - note.startIndex + 1 === quote.rows.length
  ) {
    const rows = only.readSpan(note);
    if (
      atSelection(rows, { startIndex: 0, endIndex: rows.length - 1 }, note.selection) &&
      formatDiffExcerpt(rows).replace(/\r$/gm, "") === note.diff.replace(/\r$/gm, "")
    ) {
      return { kind: "matched", block: only, span: note, unchanged: true };
    }
  }
  let match: { block: ReviewAnchorBlock; span: Span } | undefined;
  let exact = false;
  let unchanged = false;
  let duplicate = false;
  let incomplete = false;
  for (const block of blocks) {
    const lines = block.lines;
    const found = search(lines, note, quote);
    if (found.exact) {
      if (exact) return ambiguous;
      match = { block, span: found.exact };
      exact = true;
      unchanged =
        !!found.original &&
        found.exact.startIndex === note.startIndex &&
        found.exact.endIndex === note.endIndex &&
        ("contextId" in note ||
          (!!note.selection && !!atSelection(lines, found.exact, note.selection)));
    } else {
      incomplete ||=
        found.limited ||
        (!block.expandedContext &&
          quote.context.some((position) => {
            let index = lowerBound(lines, position, "additions");
            while (lines[index]?.newPosition === position && lines[index]?.change === "delete")
              index++;
            return lines[index]?.newLineNumber !== position;
          }));
      if (!exact) {
        for (const span of found.alternatives) {
          if (match) duplicate = true;
          else match = { block, span };
        }
      }
    }
  }
  if (!exact && incomplete) return limited;
  if (!exact && duplicate) return ambiguous;
  if (!match) return { kind: "unplaced", reason: "excerpt-missing" };
  if (match.span.endIndex >= (match.block.visibleLineCount ?? match.block.lines.length))
    return limited;
  return { kind: "matched", ...match, unchanged };
}

function atSpan<T extends Note>(
  note: T,
  block: ReviewAnchorBlock,
  span: Span,
  selected?: Selection,
): T | null {
  const lines = block.lines;
  const { startIndex, endIndex } = span;
  const first = lines[startIndex];
  const last = lines[endIndex];
  if (
    !first ||
    !last ||
    startIndex > endIndex ||
    endIndex >= (block.visibleLineCount ?? lines.length)
  )
    return null;
  const target = {
    sectionId: note.sectionId,
    sectionTitle: note.sectionTitle,
    filePath: block.path,
    lines,
    startIndex,
    endIndex,
  };
  const diff = formatDiffExcerpt(lines.slice(startIndex, endIndex + 1));
  if (diff.length > COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS) return null;
  if ("contextId" in note) {
    const built = buildReviewCommentContextRecord(target, note.text, note.contextId);
    const next = { ...note, ...built, text: note.text, sectionTitle: note.sectionTitle };
    return next.filePath === block.path && next.sectionId === note.sectionId && isRecord(next)
      ? next
      : null;
  }
  const original = selected ?? note.selection;
  const selection =
    original && atSelection(lines, span, original)
      ? original
      : {
          start: first.newLineNumber ?? first.oldLineNumber!,
          side: first.change === "delete" ? "deletions" : "additions",
          end: last.newLineNumber ?? last.oldLineNumber!,
          endSide: last.change === "delete" ? "deletions" : "additions",
        };
  return {
    ...note,
    filePath: block.path,
    startIndex,
    endIndex,
    diff,
    rangeLabel: formatReviewSelectedRangeLabel(target),
    selection,
  };
}

export function reviewRepositoryFolder(path: string, folders: readonly string[]) {
  let owner = "";
  for (const folder of folders) {
    if (folder.length > owner.length && path.startsWith(`${folder}/`)) owner = folder;
  }
  return owner;
}

export function resolveReviewAnchors<T extends Note>(
  section: ReviewAnchorSection,
  notes: readonly T[],
): ReviewAnchors<T> {
  const active = notes.filter((note) => note.sectionId === section.sectionId && isDiffNote(note));
  if (!active.length) return EMPTY;
  const placements = new Map<string, Match<T>>();
  const changes: ReviewAnchorChange<T>[] = [];
  const issues: ReviewAnchorIssue<T>[] = [];
  const groups = new Map<string, ReviewAnchorBlock[]>();
  const allBlocks = section.listing === "complete" ? section.blocks : [];
  for (const block of allBlocks) {
    const group = groups.get(block.path);
    if (group) group.push(block);
    else groups.set(block.path, [block]);
  }
  for (const note of active) {
    const issue = (failure: Failure, targetPath: string | null = null) => {
      issues.push({ ...failure, note, scopeKey: section.scopeKey, targetPath });
    };
    const repository = section.repository;
    if (repository) {
      const owner = reviewRepositoryFolder(note.filePath, repository.folders);
      if (repository.selected !== null && owner !== repository.selected) continue;
      if (repository.folders.indexOf(owner) !== repository.folders.lastIndexOf(owner)) {
        issue(ambiguous);
        continue;
      }
    }
    if (section.listing !== "complete") {
      issue({
        kind: "unverified",
        reason:
          section.listing === "partial"
            ? "limited"
            : section.listing === "loading"
              ? "pending"
              : "error",
      });
      continue;
    }
    const blocks = groups.get(note.filePath);
    if (!blocks) {
      const renamed = allBlocks.filter((block) => block.previousPath === note.filePath);
      if (renamed.length === 1) {
        const target = renamed[0]!;
        issue(
          { kind: "unplaced", reason: "renamed" },
          target.coverage === "ready" ? target.path : null,
        );
      } else if (renamed.length) issue(ambiguous);
      else if (allBlocks.some((block) => block.coverage === "error"))
        issue({ kind: "unverified", reason: "error" });
      else issue({ kind: "unplaced", reason: "file-not-in-diff" });
      continue;
    }
    const unavailable = blocks.find((block) => block.coverage !== "ready")?.coverage;
    if (unavailable && unavailable !== "ready") {
      issue({ kind: "unverified", reason: unavailable });
      continue;
    }
    const result = locate(blocks, note);
    if (result.kind !== "matched") {
      issue(result, note.filePath);
      continue;
    }
    const comment = result.unchanged ? note : atSpan(note, result.block, result.span);
    if (!comment) {
      issue(limited, note.filePath);
      continue;
    }
    placements.set(id(note), { blockId: result.block.blockId, comment });
    if (!sameReviewAnchor(note, comment)) changes.push({ expected: note, replacement: comment });
  }
  return { placements, issues, changes };
}

export interface ReviewRebind<T extends Note = ReviewCommentContextRecord> {
  readonly issue: ReviewAnchorIssue<T>;
  readonly target?:
    | {
        readonly blockId: string;
        readonly revision: string | number;
        readonly lines: Lines;
        readonly span: Span;
        readonly anchorIndex: number;
        readonly selection?: Selection | undefined;
        readonly replacement: T | null;
      }
    | undefined;
}

export function isCurrentReviewRebind<T extends Note>(
  section: ReviewAnchorSection,
  anchors: ReviewAnchors<T>,
  intent: ReviewRebind<T>,
) {
  const { issue, target } = intent;
  if (
    !issue.targetPath ||
    section.scopeKey !== issue.scopeKey ||
    !anchors.issues.some(
      (item) => item.targetPath === issue.targetPath && sameReviewAnchor(item.note, issue.note),
    )
  )
    return false;
  if (!target) return true;
  const block = section.blocks.find((entry) => entry.blockId === target.blockId);
  return (
    block?.coverage === "ready" &&
    block.path === issue.targetPath &&
    block.revision === target.revision &&
    block.lines === target.lines
  );
}

export function selectReviewAnchor<T extends Note>(
  section: ReviewAnchorSection,
  issue: ReviewAnchorIssue<T>,
  blockId: string,
  span: Span,
  selection?: Selection,
  anchorIndex = span.startIndex,
): ReviewRebind<T> {
  const block = section.blocks.find((entry) => entry.blockId === blockId);
  if (
    section.scopeKey !== issue.scopeKey ||
    section.listing !== "complete" ||
    block?.coverage !== "ready" ||
    block.path !== issue.targetPath
  )
    return { issue };
  return {
    issue,
    target: {
      blockId,
      revision: block.revision,
      lines: block.lines,
      span: { startIndex: span.startIndex, endIndex: span.endIndex },
      anchorIndex,
      selection,
      replacement: atSpan(issue.note, block, span, selection),
    },
  };
}

export function stepReviewAnchor<T extends LocalNote>(
  section: ReviewAnchorSection,
  intent: ReviewRebind<T>,
  direction: 1 | -1,
  extend: boolean,
): ReviewRebind<T> {
  const { issue, target } = intent;
  const blocks = section.blocks.filter(
    (block) => block.path === issue.targetPath && block.coverage === "ready" && block.lines.length,
  );
  let index = target ? blocks.findIndex((block) => block.blockId === target.blockId) : 0;
  let block = blocks[index];
  if (!block) return { issue };
  let line = Math.min(issue.note.startIndex, block.lines.length - 1);
  if (target) {
    const { startIndex, endIndex } = target.span;
    line = (target.anchorIndex === startIndex ? endIndex : startIndex) + direction;
    if (line < 0 || line >= block.lines.length) {
      if (extend) return intent;
      index += direction;
      block = blocks[index];
      if (!block) return intent;
      line = direction === 1 ? 0 : block.lines.length - 1;
    }
  }
  const anchor = extend && target ? target.anchorIndex : line;
  return selectReviewAnchor(
    section,
    issue,
    block.blockId,
    {
      startIndex: Math.min(anchor, line),
      endIndex: Math.max(anchor, line),
    },
    undefined,
    anchor,
  );
}

export function confirmReviewRebind<T extends Note>(
  section: ReviewAnchorSection,
  anchors: ReviewAnchors<T>,
  intent: ReviewRebind<T>,
): ReviewAnchorChange<T> | null {
  const { issue, target } = intent;
  if (!target?.replacement || !isCurrentReviewRebind(section, anchors, intent)) return null;
  const current = selectReviewAnchor(section, issue, target.blockId, target.span, target.selection);
  const replacement = current.target?.replacement;
  return replacement && sameReviewAnchor(replacement, target.replacement)
    ? { expected: issue.note, replacement }
    : null;
}

export const NATIVE_REVIEW_MAX_FILE_ROWS = 100_000;
type NativeRow =
  | (DiffExcerptLine & { readonly kind: "line"; readonly id: string })
  | { readonly kind: "hunk" };
interface NativeFile {
  readonly id: string;
  readonly path: string;
  readonly previousPath: string | null;
  readonly cacheKey: string;
  readonly rows: readonly NativeRow[];
  readonly coverage?: Coverage;
}
const nativeLines = new WeakMap<
  readonly NativeRow[],
  readonly Extract<NativeRow, { kind: "line" }>[]
>();

export function nativeReviewLines<Row extends NativeRow>(rows: readonly Row[]) {
  let lines = nativeLines.get(rows);
  if (!lines) {
    lines = rows.filter((row): row is Extract<Row, { kind: "line" }> => row.kind === "line");
    nativeLines.set(rows, lines);
  }
  // Each value contains only line objects from the exact input array used as its key.
  return lines as readonly Extract<Row, { kind: "line" }>[];
}

const visibleCounts = new WeakMap<readonly NativeRow[], number>();

function visibleLineCount(rows: readonly NativeRow[]) {
  if (rows.length <= NATIVE_REVIEW_MAX_FILE_ROWS) return nativeReviewLines(rows).length;
  let count = visibleCounts.get(rows);
  if (count === undefined) {
    count = 0;
    for (let i = 0; i < NATIVE_REVIEW_MAX_FILE_ROWS; i++) if (rows[i]?.kind === "line") count++;
    visibleCounts.set(rows, count);
  }
  return count;
}

export function nativeReviewAnchorSection(input: {
  readonly scopeKey: string;
  readonly sectionId: string | null | undefined;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly incomplete: boolean;
  readonly repository?: ReviewAnchorSection["repository"];
  readonly parsed:
    | {
        readonly kind: "files";
        readonly files: readonly NativeFile[];
        readonly notice: string | null;
      }
    | { readonly kind: "raw" | "empty" };
}): ReviewAnchorSection {
  const { parsed } = input;
  return {
    scopeKey: input.scopeKey,
    sectionId: input.sectionId ?? "",
    repository: input.repository,
    listing:
      input.failed || parsed.kind === "raw"
        ? "error"
        : input.pending
          ? "loading"
          : input.incomplete || (parsed.kind === "files" && parsed.notice !== null)
            ? "partial"
            : "complete",
    get blocks(): readonly ReviewAnchorBlock[] {
      return parsed.kind === "files"
        ? parsed.files.map((file) => ({
            blockId: file.id,
            path: file.path,
            previousPath: file.previousPath,
            revision: file.cacheKey,
            coverage: file.coverage ?? (file.rows.length ? "ready" : "non-text"),
            expandedContext: false,
            get lines() {
              return nativeReviewLines(file.rows);
            },
            get visibleLineCount() {
              return visibleLineCount(file.rows);
            },
          }))
        : [];
    },
  };
}

export function selectNativeReviewAnchor(
  section: ReviewAnchorSection,
  intent: ReviewRebind,
  row: {
    readonly filePath: string;
    readonly lineIndex: number;
    readonly lines: readonly DiffExcerptLine[];
  },
  restart: boolean,
) {
  const block = section.blocks.find(
    (entry) =>
      entry.path === intent.issue.targetPath &&
      entry.path === row.filePath &&
      entry.lines[row.lineIndex] === row.lines[row.lineIndex],
  );
  if (!block) return { issue: intent.issue };
  const anchorIndex =
    !restart && intent.target?.lines === block.lines ? intent.target.anchorIndex : row.lineIndex;
  return selectReviewAnchor(
    section,
    intent.issue,
    block.blockId,
    {
      startIndex: Math.min(anchorIndex, row.lineIndex),
      endIndex: Math.max(anchorIndex, row.lineIndex),
    },
    undefined,
    anchorIndex,
  );
}

export function nativeReviewRebindRows(intent: ReviewRebind, ids: ReadonlyMap<string, string>) {
  const target = intent.target;
  if (!target) return [];
  return target.lines.slice(target.span.startIndex, target.span.endIndex + 1).flatMap((line) => {
    const rowId = "id" in line && typeof line.id === "string" && ids.get(line.id);
    return rowId ? [rowId] : [];
  });
}

export function referencedReviewNotes(text: string, context?: OrchestrationMessageContext) {
  if (!context) return [];
  const ids = new Set(
    collectComposerContextReferences(text)
      .filter((ref) => ref.kind === "review-comment")
      .map((ref) => ref.contextId),
  );
  return context.records.filter(
    (record): record is ReviewCommentContextRecord =>
      record.kind === "review-comment" &&
      !("payload" in record) &&
      ids.has(record.contextId) &&
      isDiffNote(record),
  );
}

export function updateReviewDraft(
  text: string,
  context: OrchestrationMessageContext | undefined,
  changes: readonly ReviewAnchorChange[],
  remove?: ReviewCommentContextRecord,
) {
  if (!context) return null;
  const active = referencedReviewNotes(text, context);
  const replacements = new Map<string, ReviewCommentContextRecord | null>();
  for (const note of active) {
    if (remove && sameReviewAnchor(note, remove)) replacements.set(note.contextId, null);
    const replacement = reviewAnchorReplacement(note, changes);
    if (replacement) replacements.set(note.contextId, replacement);
  }
  if (!replacements.size) return null;
  const records = context.records.flatMap((record) => {
    if (record.kind !== "review-comment" || "payload" in record) return [record];
    const replacement = replacements.get(record.contextId);
    return replacement === null ? [] : [replacement ?? record];
  });
  return {
    text: replaceComposerContextReferences(text, (ref) => {
      const next = ref.kind === "review-comment" ? replacements.get(ref.contextId) : undefined;
      return next === null ? "" : next ? formatComposerContextReference(next) : ref.source;
    }),
    context: { ...context, records },
  };
}
