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
import * as GiteeIssueTracker from "./GiteeIssueTracker.ts";

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

const SAMPLE_ISSUE = {
  id: 1,
  number: "I8ABCD",
  title: "Crash on login",
  body: "Details",
  state: "open",
  html_url: "https://gitee.com/acme/web/issues/I8ABCD",
  user: { id: 10, login: "alice" },
  labels: [{ name: "bug", color: "c71d23" }],
  comments: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

it.effect(
  "uses Gitee v5 issue create/update endpoints with repo in body and alphanumeric keys",
  () => {
    const recorded: Recorded[] = [];
    const httpClient = HttpClient.make((request) =>
      Effect.sync(() => {
        const body =
          request.body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(request.body.body))
            : undefined;
        recorded.push({ method: request.method, url: request.url, body });
        const respond = (payload: unknown, status = 200) =>
          HttpClientResponse.fromWeb(
            HttpClientRequest.get(request.url),
            new Response(JSON.stringify(payload), {
              status,
              headers: { "content-type": "application/json" },
            }),
          );
        if (request.url.endsWith("/user")) return respond({ id: 1, login: "alice" });
        if (request.url.endsWith("/repos/acme/web")) {
          return respond({
            full_name: "acme/web",
            path: "web",
            name: "web",
            html_url: "https://gitee.com/acme/web",
            permission: { pull: true, push: true, admin: true },
          });
        }
        if (request.method === "POST" && request.url.endsWith("/repos/acme/issues")) {
          return respond(SAMPLE_ISSUE, 201);
        }
        if (request.method === "PATCH" && request.url.endsWith("/repos/acme/issues/I8ABCD")) {
          return respond({ ...SAMPLE_ISSUE, state: "progressing" });
        }
        if (request.url.endsWith("/issues/I8ABCD")) return respond(SAMPLE_ISSUE);
        if (request.url.includes("/issues/I8ABCD/comments")) return respond([]);
        if (request.url.endsWith("/issues/I8ABCD/pull_requests")) return respond([]);
        if (request.url.endsWith("/contents/.gitee/ISSUE_TEMPLATE")) {
          return respond([{ type: "file", name: "bug.md", path: ".gitee/ISSUE_TEMPLATE/bug.md" }]);
        }
        if (request.url.endsWith("/contents/.gitee/ISSUE_TEMPLATE/bug.md")) {
          const content = Buffer.from(
            "---\nname: Bug report\nabout: Report a bug\nlabels: bug\n---\nSteps to reproduce:",
          ).toString("base64");
          return respond({ encoding: "base64", content });
        }
        return respond([]);
      }),
    );

    const layer = GiteeApi.layer.pipe(
      Layer.provideMerge(GiteeCredentials.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          SourceControlRateLimit.layer,
          TestSourceControlHost.layer({
            settings: {
              ...DEFAULT_SERVER_SETTINGS,
              sourceControlHosts: { gitee: { tokens: { "gitee.com": "tok" } } },
            },
          }),
          Layer.succeed(HostProcess.Environment, {}),
          Layer.succeed(HttpClient.HttpClient, httpClient),
        ),
      ),
    );

    return Effect.gen(function* () {
      const tracker = yield* GiteeIssueTracker.make;
      const scope = { cwd: "/repo", host: "gitee.com", scope: "acme/web" };

      const created = yield* tracker.create!({
        ...scope,
        title: "Crash on login",
        body: "Details",
        labels: ["bug"],
        assignees: ["bob"],
      });
      assert.strictEqual(created.key, "I8ABCD");
      assert.strictEqual(created.displayKey, "#I8ABCD");
      const createCall = recorded.find(
        (entry) => entry.method === "POST" && entry.url.endsWith("/repos/acme/issues"),
      );
      assert.deepStrictEqual(createCall?.body, {
        repo: "web",
        title: "Crash on login",
        body: "Details",
        labels: "bug",
        assignee: "bob",
      });

      yield* tracker.setState!({ ...scope, key: "I8ABCD", state: "In Progress" });
      const patchCall = recorded.find(
        (entry) => entry.method === "PATCH" && entry.url.endsWith("/repos/acme/issues/I8ABCD"),
      );
      assert.deepStrictEqual(patchCall?.body, { repo: "web", state: "progressing" });

      const invalidState = yield* Effect.flip(
        tracker.setState!({ ...scope, key: "I8ABCD", state: "UnknownState" }),
      );
      assert.strictEqual(invalidState.reason, "failed");

      const templates = yield* tracker.listTemplates!(scope);
      assert.strictEqual(templates.templates.length, 1);
      assert.strictEqual(templates.templates[0]?.name, "Bug report");
    }).pipe(Effect.provide(layer));
  },
);
