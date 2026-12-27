import type { AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
} from "@t3tools/contracts/project";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  contentSearchFileCount,
  contentSearchRuns,
  createFilesSearch,
  groupContentMatches,
  checkSourceLine,
  searchLineAtom,
} from "./projectContentSearch.ts";

describe("groupContentMatches", () => {
  it("groups matches by file in first-match order and keeps flat indexes", () => {
    const groups = groupContentMatches([
      { path: "src/a.ts", line: 1 },
      { path: "README.md", line: 4 },
      { path: "src/a.ts", line: 9 },
    ]);
    expect(
      groups.map((group) => [
        group.name,
        group.directory,
        group.matches.map((entry) => entry.resultIndex),
      ]),
    ).toEqual([
      ["a.ts", "src", [0, 2]],
      ["README.md", "", [1]],
    ]);
    expect(contentSearchFileCount([{ path: "a" }, { path: "b" }, { path: "a" }])).toBe(2);
  });
});

const sample = {
  path: "~/auth.ts",
  lineNumber: 73,
  lineContent: "  🔎 needle ",
  matchRanges: [{ start: 5, end: 11 }],
};

it("keeps UTF-16 offsets including indentation and emoji", () => {
  expect(contentSearchRuns(sample).map(({ text, matched }) => [text, matched])).toEqual([
    ["  🔎 ", false],
    ["needle", true],
    [" ", false],
  ]);
});

it("never opens stale rows across checkout, input, capability and permission changes", () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  try {
    const environmentId = EnvironmentId.make("remote");
    const grant: AuthSessionState = {
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "t3_session",
      },
      scopes: ["filesystem:read"],
    };
    const connection = Atom.make({ phase: "connected" });
    const session = Atom.make(AsyncResult.success(grant));
    const config = Atom.make<{
      environment: { capabilities: { compactProjectContentSearch?: true } };
    } | null>(null);
    registry.mount(config);
    registry.mount(session);
    const reply = () =>
      Atom.make<AsyncResult.AsyncResult<ProjectSearchContentsResult>>(AsyncResult.initial());
    const first = reply();
    const second = reply();
    const requests: ProjectSearchContentsInput[] = [];
    const create = createFilesSearch({
      projectEnvironment: {
        searchContents: ({ input }) => {
          requests.push(input);
          return input.cwd === "/a" ? first : second;
        },
      },
      environmentSession: { sessionStateAtom: () => session },
      serverEnvironment: { configValueAtom: () => config },
      environmentPresentations: { connectionAtom: () => connection },
    });
    const a = create(environmentId, "/a", "thread");
    const b = create(environmentId, "/b", "thread");
    registry.mount(a.results);
    a.change(registry, { query: " needle " });
    vi.advanceTimersByTime(200);
    registry.set(a.active, true);
    expect(registry.get(a.results).status).toBe("checking");
    registry.set(config, { environment: { capabilities: {} } });
    expect(registry.get(a.results).status).toBe("unsupported");
    expect(requests).toHaveLength(0);
    registry.set(config, { environment: { capabilities: { compactProjectContentSearch: true } } });
    expect(registry.get(a.results).status).toBe("loading");
    expect(requests).toEqual([
      {
        cwd: "/a",
        query: " needle ",
        compact: true,
        limit: 40,
        caseSensitive: false,
        useRegex: false,
        wholeWord: false,
      },
    ]);
    registry.set(a.active, false);
    registry.set(b.active, true);
    registry.mount(b.results);
    b.change(registry, { query: "   " });
    expect(registry.get(b.results).status).toBe("empty");
    b.change(registry, { query: "x".repeat(257) });
    expect(registry.get(b.results).status).toBe("tooLong");
    b.change(registry, { query: "needle", composing: true });
    vi.advanceTimersByTime(200);
    expect(registry.get(b.results).status).toBe("empty");
    b.change(registry, { composing: false });
    vi.advanceTimersByTime(199);
    b.change(registry, { wholeWord: true });
    vi.advanceTimersByTime(199);
    expect(requests).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(registry.get(b.results).status).toBe("loading");
    expect(requests.at(-1)).toMatchObject({ cwd: "/b", wholeWord: true });
    registry.set(first, AsyncResult.success({ matches: [sample], truncated: false }));
    expect(a.select(registry, sample)).toBe(false);
    expect(b.select(registry, sample)).toBe(false);
    const row = { ...sample, lineNumber: 3 };
    registry.set(second, AsyncResult.success({ matches: [row], truncated: false }));
    expect(b.select(registry, row)).toBe(true);
    const expected = registry.get(searchLineAtom(environmentId, "/b", "./~/auth.ts", 3));
    if (!expected) throw new Error("No search reveal");
    expect(checkSourceLine("first\r\nsecond\n" + sample.lineContent, 3, false, expected)).toBe(
      "match",
    );
    expect(checkSourceLine("first\nsecond\nchanged", 3, false, expected)).toBe("changed");
    expect(checkSourceLine("first\nsecond\npartial", 3, true, expected)).toBe("missing");
    expect(checkSourceLine("first\nsecond", 3, false, expected)).toBe("missing");
    b.change(registry, { useRegex: true });
    expect(b.select(registry, row)).toBe(false);
    vi.advanceTimersByTime(200);
    registry.set(
      second,
      AsyncResult.success({
        matches: [row],
        truncated: false,
        regexFallbackError: "invalid_regex",
      }),
    );
    expect(registry.get(b.results).status).toBe("regex");
    expect(b.select(registry, row)).toBe(false);
    registry.set(second, AsyncResult.success({ matches: [row], truncated: false }));
    expect(b.select(registry, row)).toBe(true);
    registry.set(session, AsyncResult.success({ ...grant, scopes: [] }));
    expect(registry.get(b.results).status).toBe("denied");
    expect(b.select(registry, row)).toBe(false);
    registry.set(connection, { phase: "disconnected" });
    expect(registry.get(b.results).status).toBe("offline");
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});
