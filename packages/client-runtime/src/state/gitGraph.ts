import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import { vcsCommandConcurrency, vcsCommandScheduler } from "./vcsCommandScheduler.ts";
import { invalidateCachedVcsRefs } from "./vcsRefInvalidation.ts";

export function createGitGraphEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  return {
    log: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:git-graph:log",
      tag: WS_METHODS.gitGraphLog,
    }),
    commitDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:git-graph:commit-detail",
      tag: WS_METHODS.gitGraphCommitDetail,
    }),
    workingTree: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:git-graph:working-tree",
      tag: WS_METHODS.gitGraphWorkingTree,
    }),
    fileDiff: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:git-graph:file-diff",
      tag: WS_METHODS.gitGraphFileDiff,
    }),
    fetch: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:git-graph:fetch",
      tag: WS_METHODS.gitGraphFetch,
      scheduler: vcsCommandScheduler,
      concurrency: vcsCommandConcurrency,
      onSettled: ({ environmentId, input }, registry) =>
        invalidateCachedVcsRefs(registry, { environmentId, cwd: input.cwd }),
    }),
    createBranch: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:git-graph:create-branch",
      tag: WS_METHODS.gitGraphCreateBranch,
      scheduler: vcsCommandScheduler,
      concurrency: vcsCommandConcurrency,
      onSettled: ({ environmentId, input }, registry) =>
        invalidateCachedVcsRefs(registry, { environmentId, cwd: input.cwd }),
    }),
    checkoutBranch: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:git-graph:checkout-branch",
      tag: WS_METHODS.gitGraphCheckoutBranch,
      scheduler: vcsCommandScheduler,
      concurrency: vcsCommandConcurrency,
      onSettled: ({ environmentId, input }, registry) =>
        invalidateCachedVcsRefs(registry, { environmentId, cwd: input.cwd }),
    }),
  };
}
