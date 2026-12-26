import { createGitGraphEnvironmentAtoms } from "@t3tools/client-runtime/state/git-graph";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { appAtomRegistry } from "./registry.ts";

/** Git commit graph, commit details, working tree, file diffs, and branch operations. */
export const gitGraphEnvironment = createGitGraphEnvironmentAtoms(connectionAtomRuntime);

/** Monotonic counter bumped after mutating actions (fetch, checkout, create branch) so mounted graph lists refresh. */
export const gitGraphRefreshRevisionAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:git-graph-refresh-revision"),
);

export function bumpGitGraphRefresh(): void {
  appAtomRegistry.set(
    gitGraphRefreshRevisionAtom,
    appAtomRegistry.get(gitGraphRefreshRevisionAtom) + 1,
  );
}
