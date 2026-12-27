import {
  AuthFilesystemReadScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_CONTENT_COMPACT_MAX_ROWS,
  PROJECT_SEARCH_CONTENTS_QUERY_MAX_LENGTH,
  ProjectSearchContentsError,
  type ProjectContentMatch,
  type ProjectSearchContentsInput,
  type ProjectSearchContentsResult,
} from "@t3tools/contracts/project";
import * as Hash from "effect/Hash";
import * as Schema from "effect/Schema";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type M } from "gt-i18n";

import { projectEntryPath } from "./projectEntryPath.ts";

/** A file path as content search shows it: the file name, then the folder it sits in. */
function splitSearchPath(path: string): {
  readonly name: string;
  readonly directory: string;
} {
  const separator = path.lastIndexOf("/");
  return separator === -1
    ? { name: path, directory: "" }
    : { name: path.slice(separator + 1), directory: path.slice(0, separator) };
}

export interface ContentSearchGroup<A> {
  readonly path: string;
  readonly name: string;
  readonly directory: string;
  /** Each match with its index in the flat result list, which keyboard selection walks. */
  readonly matches: ReadonlyArray<{ readonly match: A; readonly resultIndex: number }>;
}

/** Matches grouped under their file, files in first-match order. */
export function groupContentMatches<A extends { readonly path: string }>(
  matches: ReadonlyArray<A>,
): ReadonlyArray<ContentSearchGroup<A>> {
  const groups = new Map<string, Array<{ readonly match: A; readonly resultIndex: number }>>();
  matches.forEach((match, resultIndex) => {
    const group = groups.get(match.path);
    if (group) group.push({ match, resultIndex });
    else groups.set(match.path, [{ match, resultIndex }]);
  });
  return [...groups].map(([path, grouped]) => ({
    path,
    ...splitSearchPath(path),
    matches: grouped,
  }));
}

/** How many distinct files the matches fall in. */
export const contentSearchFileCount = (matches: ReadonlyArray<{ readonly path: string }>) =>
  new Set(matches.map((match) => match.path)).size;

/**
 * A matched line split into runs at token and match boundaries, each run marked matched or not
 * and carrying the syntax token it came from. Ranges are clamped to the line and merged.
 */
export function splitMatchedLine<T extends { readonly content: string; readonly offset: number }>(
  line: string,
  ranges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
  tokens: ReadonlyArray<T>,
): ReadonlyArray<{
  readonly text: string;
  readonly matched: boolean;
  readonly token: T;
  readonly start: number;
}> {
  const merged: Array<{ start: number; end: number }> = [];
  for (const range of ranges
    .map((range) => ({
      start: Math.max(0, Math.min(line.length, range.start)),
      end: Math.max(0, Math.min(line.length, range.end)),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start)) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push(range);
  }
  const runs: Array<{
    readonly text: string;
    readonly matched: boolean;
    readonly token: T;
    readonly start: number;
  }> = [];
  const push = (start: number, end: number, matched: boolean, token: T) => {
    if (end > start) runs.push({ text: line.slice(start, end), matched, token, start });
  };
  for (const token of tokens) {
    const tokenEnd = token.offset + token.content.length;
    let cursor = token.offset;
    for (const range of merged) {
      if (range.end <= cursor) continue;
      if (range.start >= tokenEnd) break;
      push(cursor, Math.max(cursor, range.start), false, token);
      cursor = Math.max(cursor, range.start);
      const end = Math.min(tokenEnd, range.end);
      push(cursor, end, true, token);
      cursor = end;
    }
    push(cursor, tokenEnd, false, token);
  }
  return runs;
}

export const contentSearchOptions = [
  { key: "caseSensitive", symbol: "Aa", label: msg("Match case") },
  { key: "wholeWord", symbol: "ab", label: msg("Match whole word") },
  { key: "useRegex", symbol: ".*", label: msg("Use regular expression") },
] as const;
export const searchFileContentsLabel = msg("Search file contents");
export const searchFileNamesLabel = msg("Search file names");

const initialCriteria = {
  query: "",
  caseSensitive: false,
  wholeWord: false,
  useRegex: false,
  composing: false,
};
type Criteria = typeof initialCriteria;
type Query = Atom.Atom<AsyncResult.AsyncResult<ProjectSearchContentsResult, unknown>>;

interface FilesSearchSources {
  readonly projectEnvironment: {
    readonly searchContents: (
      target: { environmentId: EnvironmentId; input: ProjectSearchContentsInput },
      grant: AuthSessionState,
    ) => Query;
  };
  readonly environmentSession: {
    readonly sessionStateAtom: (
      id: EnvironmentId,
    ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  };
  readonly serverEnvironment: {
    readonly configValueAtom: (id: EnvironmentId) => Atom.Atom<{
      readonly environment: {
        readonly capabilities: { readonly compactProjectContentSearch?: true };
      };
    } | null>;
  };
  readonly environmentPresentations: {
    readonly connectionAtom: (id: EnvironmentId) => Atom.Atom<{ readonly phase: string } | null>;
  };
}

const messages = {
  empty: msg("Search file contents"),
  checking: msg("Checking file access..."),
  unsupported: msg("Update the server to search file contents here."),
  denied: msg("This connection cannot read host files."),
  offline: msg("This environment is not connected."),
  workspace: msg("Select an available workspace and try again."),
  tooLong: msg("Enter at most 256 characters."),
  loading: msg("Searching files…"),
  failed: msg("Could not search files."),
  indexing: msg("The workspace is still being indexed."),
  regex: msg("Invalid regex. Search as plain text"),
  noMatches: msg("No matches"),
};

interface SearchView {
  readonly status: keyof typeof messages | "results";
  readonly groups: ReadonlyArray<ContentSearchGroup<ProjectContentMatch>>;
  readonly rows: ContentSearchGroup<ProjectContentMatch>["matches"];
  readonly truncated: boolean;
  readonly query?: Query;
}

function status(status: keyof typeof messages, query?: Query): SearchView {
  return { status, groups: [], rows: [], truncated: false, ...(query ? { query } : {}) };
}

export const idleContentSearch = Atom.make(status("empty"));

export function contentSearchSummary(view: SearchView, m: M) {
  if (view.status !== "results") return m(messages[view.status]);
  const lines = view.groups.reduce((count, group) => count + group.matches.length, 0);
  return m(msg`Lines: ${{ lines }} · Files: ${{ files: view.groups.length }}`);
}

export const contentSearchTruncated = msg("Only some results are shown. Narrow your search.");
export function contentSearchRuns(match: ProjectContentMatch) {
  return splitMatchedLine(match.lineContent, match.matchRanges, [
    { content: match.lineContent, offset: 0 },
  ]);
}

const isSearchError = Schema.is(ProjectSearchContentsError);

function resultView(result: Atom.Type<Query>, query: Query): SearchView {
  if (result.waiting || result._tag === "Initial") return status("loading");
  if (result._tag === "Failure") {
    const error = Option.getOrNull(Cause.findErrorOption(result.cause));
    if (isSearchError(error)) {
      if (error.failure === "search_index_scan_timed_out") return status("indexing", query);
      if (
        error.failure === "workspace_root_not_found" ||
        error.failure === "workspace_root_not_directory"
      )
        return status("workspace", query);
    }
    return status("failed", query);
  }
  const { matches, truncated, regexFallbackError } = result.value;
  if (regexFallbackError !== undefined) return status("regex");
  if (!truncated && matches.length === 0) return status("noMatches", query);
  const groups = groupContentMatches(matches);
  return {
    status: "results",
    groups,
    rows: groups.flatMap((group) => group.matches),
    truncated,
    query,
  };
}

// Only the controls survive a drill-in or inspector remount. Never put snippets in navigation state.
export function createFilesSearch(sources: FilesSearchSources) {
  const mode = Atom.family((_key: string) => Atom.make(false).pipe(Atom.setIdleTTL(300_000)));
  const criteria = Atom.family((_key: string) =>
    Atom.make(initialCriteria).pipe(Atom.setIdleTTL(300_000)),
  );
  const selection = Atom.family((_key: string) =>
    Atom.make<number | null>(null).pipe(Atom.setIdleTTL(300_000)),
  );
  const anchor = Atom.family((_key: string) => Atom.make(0).pipe(Atom.setIdleTTL(300_000)));
  return (environmentId: EnvironmentId | null, cwd: string | null, scope: string) => {
    const key = JSON.stringify([environmentId, cwd, scope]);
    const draft = criteria(key);
    const active = mode(key);
    const settled = Atom.debounce(draft, 200);
    const results = Atom.make((get): SearchView => {
      const input = get(draft);
      const ready = get(settled) === input;
      if (!get(active) || input.composing) return status("empty");
      if (!environmentId || !cwd) return status("workspace");
      const connection = get(sources.environmentPresentations.connectionAtom(environmentId));
      if (!connection || connection.phase !== "connected") return status("offline");
      const session = get(sources.environmentSession.sessionStateAtom(environmentId));
      const config = get(sources.serverEnvironment.configValueAtom(environmentId));
      if (!config || session._tag === "Initial" || session.waiting) return status("checking");
      if (session._tag === "Failure" || !sessionGrantsScope(session.value, AuthFilesystemReadScope))
        return status("denied");
      if (!config.environment.capabilities.compactProjectContentSearch)
        return status("unsupported");
      if (!input.query.trim()) return status("empty");
      if (input.query.length > PROJECT_SEARCH_CONTENTS_QUERY_MAX_LENGTH) return status("tooLong");
      if (!ready) return status("loading");
      const { query, caseSensitive, wholeWord, useRegex } = input;
      const request = sources.projectEnvironment.searchContents(
        {
          environmentId,
          input: {
            cwd,
            query,
            caseSensitive,
            wholeWord,
            useRegex,
            compact: true,
            limit: PROJECT_CONTENT_COMPACT_MAX_ROWS,
          },
        },
        session.value,
      );
      return resultView(get(request), request);
    });
    const scroll = anchor(key);
    const cursor = selection(key);
    return {
      active,
      draft,
      results,
      scroll,
      cursor,
      move(registry: AtomRegistry.AtomRegistry, direction: -1 | 0 | 1) {
        const { rows } = registry.get(results);
        if (!rows.length) return;
        const selected = registry.get(cursor);
        const index = Math.max(
          0,
          rows.findIndex((row) => row.resultIndex === selected),
        );
        const row = rows[(index + direction + rows.length) % rows.length];
        if (row) registry.set(cursor, row.resultIndex);
        return row;
      },
      change(registry: AtomRegistry.AtomRegistry, change: Partial<Criteria>) {
        registry.set(scroll, 0);
        registry.set(cursor, null);
        registry.set(draft, { ...registry.get(draft), ...change });
      },
      select(registry: AtomRegistry.AtomRegistry, match: ProjectContentMatch) {
        const row = registry.get(results).rows.find((row) => row.match === match);
        if (!environmentId || !cwd || !row) return false;
        registry.set(cursor, row.resultIndex);
        registry.set(searchLineAtom(environmentId, cwd, match.path, match.lineNumber), {
          length: match.lineContent.length,
          hash: Hash.string(match.lineContent),
        });
        return true;
      },
    };
  };
}

export type FilesSearch = ReturnType<ReturnType<typeof createFilesSearch>>;

// A brief fingerprint lets a viewer detect edits without retaining the snippet in navigation state.
export interface SearchLine {
  readonly length: number;
  readonly hash: number;
}
const lineFamily = Atom.family((_key: string) =>
  Atom.make<SearchLine | null>(null).pipe(Atom.setIdleTTL(60_000)),
);
export function searchLineAtom(
  environmentId: EnvironmentId,
  cwd: string,
  path: string | null,
  line: number | null | undefined,
) {
  return lineFamily(
    path && line ? JSON.stringify([environmentId, cwd, projectEntryPath(path), line]) : "",
  );
}

export const sourceChanged = msg("The file may have changed. Refresh the search.");

/** A truncated last line may contain only a prefix, even when its number is present. */
export function checkSourceLine(
  text: string,
  line: number,
  truncated: boolean,
  expected: SearchLine,
) {
  if (!Number.isSafeInteger(line) || line < 1) return "missing";
  let start = 0;
  for (let current = 1; current < line; current++) {
    const end = text.indexOf("\n", start);
    if (end === -1) return "missing";
    start = end + 1;
  }
  if (start >= text.length || (truncated && text.indexOf("\n", start) === -1)) return "missing";
  // Search can return only the start of a long line.
  return Hash.string(text.slice(start, start + expected.length)) === expected.hash
    ? "match"
    : "changed";
}

export function missingSourceLine(line: number, m: M) {
  return m(msg`Line ${{ line }} is unavailable. Go back and refresh the search.`);
}
