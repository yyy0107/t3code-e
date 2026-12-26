import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as GiteeApi from "./GiteeApi.ts";
import * as GiteeCredentials from "./GiteeCredentials.ts";
import { diffPositionToLine, lineToDiffPosition } from "./giteeDiffPosition.ts";
import { buildUnifiedDiffFromGiteeFiles, normalizeGiteeFile } from "./giteeJson.ts";
import * as GiteePullRequestProvider from "./GiteePullRequestProvider.ts";

const SAMPLE_PATCH = ["@@ -1,4 +1,5 @@", " line1", "-old2", "+new2", "+added3", " line4"].join(
  "\n",
);

const SAMPLE_PR = {
  number: 7,
  title: "Fix bug\n\nGenerated with Claude Code",
  body: "Body text\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
  state: "open",
  draft: false,
  mergeable: true,
  html_url: "https://gitee.com/acme/web/pulls/7",
  created_at: "2026-01-01T00:00:00+08:00",
  updated_at: "2026-01-02T00:00:00+08:00",
  user: { id: 10, login: "author" },
  head: { ref: "feat", sha: "headsha", repo: { full_name: "acme/web" } },
  base: { ref: "main", sha: "basesha", repo: { full_name: "acme/web" } },
  assignees: [{ id: 20, login: "reviewer" }],
  labels: [{ name: "bug", color: "ff0000" }],
};

it("roundtrips diff positions and builds unified diffs from object patches", () => {
  assert.deepStrictEqual(diffPositionToLine(SAMPLE_PATCH, 2), { side: "left", line: 2 });
  assert.deepStrictEqual(diffPositionToLine(SAMPLE_PATCH, 3), { side: "right", line: 2 });
  assert.deepStrictEqual(diffPositionToLine(SAMPLE_PATCH, 4), { side: "right", line: 3 });
  assert.strictEqual(lineToDiffPosition(SAMPLE_PATCH, { kind: "deleted", oldLine: 2 }), 2);
  assert.strictEqual(lineToDiffPosition(SAMPLE_PATCH, { kind: "added", newLine: 3 }), 4);

  const normalized = normalizeGiteeFile({
    sha: "abc123",
    filename: "src/app.ts",
    additions: "2",
    deletions: "1",
    patch: { diff: SAMPLE_PATCH, new_path: "src/app.ts", old_path: "src/app.ts" },
  });
  const built = buildUnifiedDiffFromGiteeFiles([normalized]);
  assert.isFalse(built.truncated);
  assert.isTrue(built.patch.includes("diff --git a/src/app.ts b/src/app.ts"));
  assert.isTrue(built.patch.includes("index 0000000..abc123 100644"));
});

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly auth: string | undefined;
  readonly body: unknown;
}

function makeLayer(
  handler: (req: Recorded) => { readonly status: number; readonly body: unknown },
) {
  const recorded: Recorded[] = [];
  const httpClient = HttpClient.make((request) =>
    Effect.sync(() => {
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : undefined;
      const entry: Recorded = {
        method: request.method,
        url: request.url,
        auth: request.headers.authorization,
        body,
      };
      recorded.push(entry);
      const reply = handler(entry);
      return HttpClientResponse.fromWeb(
        HttpClientRequest.get(request.url),
        new Response(JSON.stringify(reply.body), {
          status: reply.status,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
  return {
    recorded,
    layer: GiteeApi.layer.pipe(
      Layer.provideMerge(GiteeCredentials.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          SourceControlRateLimit.layer,
          TestSourceControlHost.layer({
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              sourceControlHosts: { gitee: { tokens: { "gitee.com": "tok-123" } } },
            },
          }),
          Layer.succeed(HostProcess.Environment, {}),
          Layer.succeed(HttpClient.HttpClient, httpClient),
        ),
      ),
    ),
  };
}

it.effect("reads PR detail/activity with threaded diff comments and submits review & merge", () => {
  const { recorded, layer } = makeLayer((req) => {
    if (req.url.endsWith("/user")) return { status: 200, body: { id: 99, login: "reviewer" } };
    if (req.method === "GET" && req.url.endsWith("/repos/acme/web")) {
      return {
        status: 200,
        body: {
          full_name: "acme/web",
          path: "web",
          name: "web",
          html_url: "https://gitee.com/acme/web",
          permission: { pull: true, push: true, admin: true },
        },
      };
    }
    if (req.method === "GET" && req.url.endsWith("/pulls/7")) {
      return { status: 200, body: SAMPLE_PR };
    }
    if (req.url.endsWith("/pulls/7/files")) {
      return {
        status: 200,
        body: [
          {
            sha: "blobsha",
            filename: "src/app.ts",
            additions: "2",
            deletions: "1",
            patch: { diff: SAMPLE_PATCH },
          },
        ],
      };
    }
    if (req.method === "GET" && req.url.includes("/pulls/7/comments")) {
      return {
        status: 200,
        body: [
          {
            id: 1,
            body: "Top level",
            comment_type: "pr_comment",
            user: { id: 10, login: "author" },
            created_at: "2026-01-01T01:00:00Z",
          },
          {
            id: 2,
            body: "Inline note",
            comment_type: "diff_comment",
            path: "src/app.ts",
            position: 4,
            user: { id: 20, login: "reviewer" },
            created_at: "2026-01-01T02:00:00Z",
          },
          {
            id: 3,
            body: "Reply note",
            comment_type: "diff_comment",
            path: "src/app.ts",
            in_reply_to_id: 2,
            user: { id: 10, login: "author" },
            created_at: "2026-01-01T03:00:00Z",
          },
        ],
      };
    }
    if (req.url.includes("/pulls/7/commits")) {
      return { status: 200, body: [] };
    }
    return { status: 200, body: SAMPLE_PR };
  });

  return Effect.gen(function* () {
    const provider = yield* GiteePullRequestProvider.make;
    const ref = { cwd: "/repo", host: "gitee.com", repository: "acme/web", number: 7 };

    const activity = yield* provider.getChangeRequestActivity(ref);
    assert.strictEqual(activity.comments.length, 1);
    assert.strictEqual(activity.reviewThreads.length, 1);
    assert.strictEqual(activity.reviewThreads[0]?.line, 3);
    assert.strictEqual(activity.reviewThreads[0]?.side, "right");
    assert.strictEqual(activity.reviewThreads[0]?.comments.length, 2);

    yield* provider.submitReview({
      ...ref,
      verdict: "approve",
      body: "Looks good",
      comments: [
        {
          path: "src/app.ts",
          position: { kind: "added", newLine: 3 },
          body: "Nice addition",
        },
      ],
    });
    const inlineCall = recorded.find(
      (entry) =>
        entry.method === "POST" &&
        entry.url.endsWith("/pulls/7/comments") &&
        typeof entry.body === "object" &&
        entry.body !== null &&
        "position" in entry.body,
    );
    assert.deepStrictEqual(inlineCall?.body, {
      body: "Nice addition",
      commit_id: "headsha",
      path: "src/app.ts",
      position: 4,
    });
    assert.isTrue(
      recorded.some((entry) => entry.method === "POST" && entry.url.endsWith("/pulls/7/review")),
    );

    yield* provider.runAction({
      ...ref,
      action: "merge",
      mergeMethod: "squash",
      expectedHeadSha: "headsha",
      removeAgentCreditsOnMerge: true,
    });
    const mergeCall = recorded.find(
      (entry) => entry.method === "PUT" && entry.url.endsWith("/pulls/7/merge"),
    );
    assert.deepStrictEqual(mergeCall?.body, {
      merge_method: "squash",
      prune_source_branch: false,
      title: "Fix bug",
      description: "Body text",
    });
    assert.isTrue(recorded.every((entry) => entry.auth === "Bearer tok-123"));
    assert.isTrue(recorded.every((entry) => !entry.url.includes("access_token")));
  }).pipe(Effect.provide(layer));
});
