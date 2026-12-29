import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { arrayElementsEqual } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { buildSidebarChildThreadsByParent } from "./sidebarChildThreads.ts";

export const EMPTY_SIDEBAR_CHILD_THREADS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);

const EMPTY_SIDEBAR_CHILD_THREADS_BY_PARENT: ReadonlyMap<
  string,
  ReadonlyArray<EnvironmentThreadShell>
> = new Map();

export function sameSidebarChildThreadsMap(
  prev: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>,
  next: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>,
): boolean {
  if (prev === next) return true;
  if (prev.size !== next.size) return false;
  for (const [parentKey, nextChildren] of next) {
    const prevChildren = prev.get(parentKey);
    if (prevChildren === undefined || !arrayElementsEqual(prevChildren, nextChildren)) {
      return false;
    }
  }
  return true;
}

export function createSidebarChildThreadsByParentAtom(input: {
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly delegatedUnderParentAtom: Atom.Atom<ReadonlySet<string>>;
}): Atom.Atom<ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>> {
  return Atom.make((get): ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>> => {
    const next = buildSidebarChildThreadsByParent(
      get(input.threadShellsAtom),
      get(input.delegatedUnderParentAtom),
    );
    if (next.size === 0) {
      return EMPTY_SIDEBAR_CHILD_THREADS_BY_PARENT;
    }
    const previous = Option.getOrNull(
      get.self<ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>>(),
    );
    if (previous === null || previous.size === 0) {
      return next;
    }
    if (sameSidebarChildThreadsMap(previous, next)) {
      return previous;
    }
    let reusedAnyArray = false;
    const retained = new Map<string, ReadonlyArray<EnvironmentThreadShell>>();
    for (const [parentKey, children] of next) {
      const prior = previous.get(parentKey);
      if (prior !== undefined && arrayElementsEqual(prior, children)) {
        retained.set(parentKey, prior);
        reusedAnyArray = true;
      } else {
        retained.set(parentKey, children);
      }
    }
    return reusedAnyArray ? retained : next;
  }).pipe(
    Atom.withEquality(sameSidebarChildThreadsMap),
    Atom.withLabel("environment-sidebar-child-threads-by-parent"),
  );
}
