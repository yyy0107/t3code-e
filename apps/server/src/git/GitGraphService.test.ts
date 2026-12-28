import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { isGitGraphDirtyWorkingTreeError } from "@t3tools/contracts/gitGraph";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as GitGraphService from "./GitGraphService.ts";

const layerKnownAll = Layer.succeed(KnownWorkspaces.KnownWorkspaces, {
  contains: () => Effect.succeed(true),
  assertContains: () => Effect.void,
});

const layerGitGraphTest = () =>
  GitGraphService.layer.pipe(
    Layer.provide(layerKnownAll),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-git-graph-" }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const runGitSetup = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const vcs = yield* VcsProcess.VcsProcess;
    yield* vcs.run({
      operation: "test.gitSetup",
      command: "git",
      args: ["-c", "user.email=test@example.com", "-c", "user.name=Test User", ...args],
      cwd,
    });
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitGraphService", (it) => {
  it.effect("returns isRepo=false for a non-git directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-graph-nonrepo-" });
      const service = yield* GitGraphService.GitGraphService;

      const log = yield* service.getLog({ cwd });
      assert.equal(log.isRepo, false);
      assert.deepEqual(log.commits, []);

      const wt = yield* service.getWorkingTree({ cwd });
      assert.equal(wt.isRepo, false);
    }).pipe(Effect.scoped, Effect.provide(layerGitGraphTest())),
  );

  it.effect("reads log, commit detail, diffs, working tree, and blocks checkout when dirty", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-graph-repo-" });
      const service = yield* GitGraphService.GitGraphService;

      yield* runGitSetup(cwd, ["init", "-b", "main"]);
      yield* fs.writeFileString(path.join(cwd, "a.txt"), "hello\n");
      yield* runGitSetup(cwd, ["add", "a.txt"]);
      yield* runGitSetup(cwd, ["commit", "-m", "initial commit"]);

      yield* runGitSetup(cwd, ["checkout", "-b", "feat/demo"]);
      yield* fs.writeFileString(path.join(cwd, "a.txt"), "hello\nworld\n");
      yield* runGitSetup(cwd, ["add", "a.txt"]);
      yield* runGitSetup(cwd, ["commit", "-m", "add world"]);

      // Create uncommitted staged, unstaged, and untracked changes.
      yield* fs.writeFileString(path.join(cwd, "staged.txt"), "staged line\n");
      yield* runGitSetup(cwd, ["add", "staged.txt"]);
      yield* fs.writeFileString(path.join(cwd, "a.txt"), "hello\nworld\nunstaged\n");
      yield* fs.writeFileString(path.join(cwd, "untracked.txt"), "new file\n");

      const log = yield* service.getLog({ cwd, limit: 10 });
      assert.equal(log.isRepo, true);
      assert.equal(log.currentBranch, "feat/demo");
      assert.equal(log.commits.length, 2);
      assert.equal(log.commits[0]?.subject, "add world");
      assert.equal(log.workingTreeSummary?.stagedCount, 1);
      assert.equal(log.workingTreeSummary?.unstagedCount, 1);
      assert.equal(log.workingTreeSummary?.untrackedCount, 1);

      const headSha = log.commits[0]!.sha;
      const detail = yield* service.getCommitDetail({ cwd, sha: headSha });
      assert.equal(detail.files.length, 1);
      assert.equal(detail.files[0]?.path, "a.txt");
      assert.equal(detail.files[0]?.additions, 1);

      const commitDiff = yield* service.getFileDiff({
        cwd,
        target: { kind: "commit", sha: headSha },
        path: "a.txt",
      });
      assert.equal(commitDiff.isBinary, false);
      assert.include(commitDiff.patch, "+world");
      assert.equal(commitDiff.oldContents, "hello\n");
      assert.equal(commitDiff.newContents, "hello\nworld\n");

      const wt = yield* service.getWorkingTree({ cwd });
      assert.equal(wt.staged.length, 1);
      assert.equal(wt.unstaged.length, 1);
      assert.equal(wt.untracked.length, 1);

      const untrackedDiff = yield* service.getFileDiff({
        cwd,
        target: { kind: "working-tree", section: "untracked" },
        path: "untracked.txt",
      });
      assert.include(untrackedDiff.patch, "+new file");
      assert.equal(untrackedDiff.newContents, "new file\n");

      // Dirty checkout must fail with typed GitGraphDirtyWorkingTreeError.
      const dirtyCheckout = yield* Effect.exit(service.checkoutBranch({ cwd, refName: "main" }));
      assert.isTrue(Exit.isFailure(dirtyCheckout));
      const failure = dirtyCheckout._tag === "Failure" ? dirtyCheckout.cause : null;
      assert.isNotNull(failure);
      if (dirtyCheckout._tag === "Failure") {
        const err = dirtyCheckout.cause.reasons.find((r) => r._tag === "Fail");
        assert.isTrue(err?._tag === "Fail" && isGitGraphDirtyWorkingTreeError(err.error));
      }

      // Create branch without checkout succeeds even while working tree is dirty.
      const created = yield* service.createBranch({
        cwd,
        branchName: "feat/from-commit",
        startPoint: headSha,
        checkout: false,
      });
      assert.equal(created.branchName, "feat/from-commit");
      assert.equal(created.checkedOut, false);

      // Clean working tree and verify checkout succeeds.
      yield* runGitSetup(cwd, ["reset", "--hard", "HEAD"]);
      yield* runGitSetup(cwd, ["clean", "-fd"]);
      const switched = yield* service.checkoutBranch({ cwd, refName: "main" });
      assert.equal(switched.branchName, "main");
      assert.equal(switched.createdTrackingBranch, false);
    }).pipe(Effect.scoped, Effect.provide(layerGitGraphTest())),
  );

  it.effect(
    "defaults log to local main, then master, then all refs when defaultToLocalMain is set",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-graph-default-ref-" });
        const service = yield* GitGraphService.GitGraphService;

        yield* runGitSetup(cwd, ["init", "-b", "master"]);
        yield* fs.writeFileString(path.join(cwd, "a.txt"), "base\n");
        yield* runGitSetup(cwd, ["add", "a.txt"]);
        yield* runGitSetup(cwd, ["commit", "-m", "master commit"]);

        yield* runGitSetup(cwd, ["checkout", "-b", "feat/side"]);
        yield* fs.writeFileString(path.join(cwd, "b.txt"), "side\n");
        yield* runGitSetup(cwd, ["add", "b.txt"]);
        yield* runGitSetup(cwd, ["commit", "-m", "feature commit"]);

        // Falls back to local master when local main does not exist (even while on feat/side).
        const masterDefault = yield* service.getLog({ cwd, defaultToLocalMain: true });
        assert.deepEqual(
          masterDefault.commits.map((commit) => commit.subject),
          ["master commit"],
        );

        // Local main takes precedence over local master when both exist.
        yield* runGitSetup(cwd, ["branch", "main", "feat/side"]);
        const mainDefault = yield* service.getLog({ cwd, defaultToLocalMain: true });
        assert.deepEqual(
          mainDefault.commits.map((commit) => commit.subject),
          ["feature commit", "master commit"],
        );

        // Without local main or master, falls back to all refs.
        yield* runGitSetup(cwd, ["branch", "-D", "main", "master"]);
        const allFallback = yield* service.getLog({ cwd, defaultToLocalMain: true });
        assert.deepEqual(
          allFallback.commits.map((commit) => commit.subject),
          ["feature commit", "master commit"],
        );
      }).pipe(Effect.scoped, Effect.provide(layerGitGraphTest())),
  );
});
