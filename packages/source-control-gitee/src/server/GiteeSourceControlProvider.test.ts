import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as GiteeApi from "./GiteeApi.ts";
import * as GiteeCredentials from "./GiteeCredentials.ts";
import * as GiteeSourceControlProvider from "./GiteeSourceControlProvider.ts";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly auth: string | undefined;
  readonly body: unknown;
}

function makeTestLayer(
  handler: (req: RecordedRequest) => { readonly status: number; readonly body: unknown },
  options?: { readonly tokens?: Record<string, string> },
) {
  const recorded: RecordedRequest[] = [];
  const httpClient = HttpClient.make((request) =>
    Effect.sync(() => {
      let body: unknown;
      if (request.body._tag === "Uint8Array") {
        body = JSON.parse(new TextDecoder().decode(request.body.body));
      }
      const entry: RecordedRequest = {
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

  const layer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    SourceControlRateLimit.layer,
    TestSourceControlHost.layer({
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        sourceControlHosts: {
          gitee: { tokens: options?.tokens ?? { "gitee.com": "secret-tok" } },
        },
      },
    }),
    Layer.succeed(HostProcess.Environment, {}),
    Layer.succeed(HttpClient.HttpClient, httpClient),
  );

  return {
    recorded,
    layer: GiteeApi.layer.pipe(
      Layer.provideMerge(GiteeCredentials.layer),
      Layer.provideMerge(layer),
    ),
  };
}

it.effect("discovers auth status and refines configured custom enterprise remotes", () => {
  const { recorded, layer } = makeTestLayer(
    () => ({
      status: 200,
      body: { id: 1, login: "octo", name: "Octo" },
    }),
    { tokens: { "git.corp.test": "ent-tok" } },
  );
  return Effect.gen(function* () {
    const discovery = yield* GiteeSourceControlProvider.makeDiscovery;
    const item = yield* discovery.probe("/repo");
    assert.strictEqual(item.kind, "gitee");
    assert.strictEqual(item.status, "available");
    assert.strictEqual(item.auth.status, "authenticated");
    assert.strictEqual(item.executable, undefined);

    const refined = yield* discovery.refineUnknownRemote({
      cwd: "/repo",
      context: {
        provider: {
          kind: SourceControlProviderKind.make("unknown"),
          name: "git.corp.test",
          baseUrl: "https://git.corp.test",
        },
        remoteName: "origin",
        remoteUrl: "git@git.corp.test:team/app.git",
      },
    });
    assert.deepStrictEqual(refined, {
      kind: SourceControlProviderKind.make("gitee"),
      name: "Gitee Enterprise",
      baseUrl: "https://git.corp.test",
    });
    assert.strictEqual(recorded[0]?.auth, "Bearer ent-tok");
    assert.isFalse(recorded[0]?.url.includes("access_token"));
  }).pipe(Effect.provide(layer));
});

it.effect("creates personal and org repositories and draft pull requests", () => {
  const { recorded, layer } = makeTestLayer((req) => {
    if (req.url.endsWith("/user")) {
      return { status: 200, body: { id: 1, login: "alice" } };
    }
    if (req.method === "POST" && req.url.endsWith("/user/repos")) {
      return {
        status: 201,
        body: {
          full_name: "alice/demo",
          path: "demo",
          name: "demo",
          html_url: "https://gitee.com/alice/demo",
          ssh_url: "git@gitee.com:alice/demo.git",
          default_branch: "master",
        },
      };
    }
    if (req.method === "POST" && req.url.endsWith("/orgs/acme/repos")) {
      return {
        status: 201,
        body: {
          full_name: "acme/app",
          path: "app",
          name: "app",
          html_url: "https://gitee.com/acme/app",
          ssh_url: "git@gitee.com:acme/app.git",
          default_branch: "main",
        },
      };
    }
    return { status: 201, body: {} };
  });
  return Effect.gen(function* () {
    const provider = yield* GiteeSourceControlProvider.make;
    const fs = yield* FileSystem.FileSystem;
    const personal = yield* provider.createRepository({
      cwd: "/repo",
      repository: "alice/demo",
      visibility: "private",
    });
    assert.strictEqual(personal.url, "https://gitee.com/alice/demo.git");

    const org = yield* provider.createRepository({
      cwd: "/repo",
      repository: "acme/app",
      visibility: "public",
    });
    assert.strictEqual(org.url, "https://gitee.com/acme/app.git");

    const bodyFile = "/tmp/gitee-pr-body-test.md";
    yield* fs.writeFileString(bodyFile, "PR body content");
    yield* provider.createChangeRequest({
      cwd: "/repo",
      context: {
        provider: {
          kind: SourceControlProviderKind.make("gitee"),
          name: "Gitee",
          baseUrl: "https://gitee.com",
        },
        remoteName: "origin",
        remoteUrl: "https://gitee.com/acme/app.git",
      },
      baseRefName: "main",
      headSelector: "feat/demo",
      title: "Add demo",
      bodyFile,
      draft: true,
    });
    yield* fs.remove(bodyFile).pipe(Effect.orElseSucceed(() => undefined));

    const prCall = recorded.find((entry) => entry.url.endsWith("/repos/acme/app/pulls"));
    assert.deepStrictEqual(prCall?.body, {
      title: "Add demo",
      head: "feat/demo",
      base: "main",
      body: "PR body content",
      draft: true,
    });
  }).pipe(Effect.provide(layer));
});
