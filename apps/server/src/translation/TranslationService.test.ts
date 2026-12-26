import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  EnvironmentInternalError,
} from "@t3tools/contracts/environmentHttp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EnvironmentTranslationResult } from "@t3tools/contracts/translation";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { expect, vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TranslationHttp from "./http.ts";

class TranslationTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.translation,
) {}

const CUSTOM_GENERATOR_ID = ProviderInstanceId.make("custom");
const decodeSessionId = Schema.decodeUnknownSync(AuthSessionId);
const decodeTranslationResult = Schema.decodeUnknownSync(
  Schema.toCodecJson(EnvironmentTranslationResult),
);
const decodeInternalError = Schema.decodeUnknownSync(Schema.toCodecJson(EnvironmentInternalError));

function makeTestHandler(input: {
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly upstreamFetch: typeof fetch;
}) {
  const nodeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-translation-http-" });
  const settingsLayer = ServerSettings.layerTest({
    textGenerators: {
      [CUSTOM_GENERATOR_ID]: {
        kind: "openaiCompatible",
        label: "deepseek",
        baseUrl: "https://api.deepseek.test",
        apiKey: "dummy-test-key",
        enabled: true,
      },
    },
  });

  const authLayer = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
    effect.pipe(
      Effect.provideService(EnvironmentAuthenticatedPrincipal, {
        sessionId: decodeSessionId("translation-test"),
        subject: "test",
        method: "bearer-access-token",
        scopes: new Set(input.scopes),
      }),
    ),
  );

  const sourceControlRegistryLayer = Layer.effect(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
    SourceControlProviderRegistry.makeWithProviders([]),
  ).pipe(
    Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
    Layer.provide(TestSourceControlHost.layer()),
    Layer.provide(settingsLayer),
    Layer.provide(configLayer),
    Layer.provide(nodeLayer),
  );

  const fetchLayer = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, input.upstreamFetch)),
  );

  const textGenerationLayer = TextGeneration.layer.pipe(
    Layer.provide(ProviderInstanceRegistry.layerEmpty),
    Layer.provide(sourceControlRegistryLayer),
    Layer.provide(ProviderInstallationGate.layer),
    Layer.provide(fetchLayer),
    Layer.provide(settingsLayer),
    Layer.provide(nodeLayer),
  );

  const routes = HttpApiBuilder.layer(TranslationTestApi).pipe(
    Layer.provide(TranslationHttp.layer),
    Layer.provide(authLayer),
    Layer.provide(settingsLayer),
    Layer.provide(textGenerationLayer),
    Layer.provide(ProviderRegistry.layerEmpty),
    Layer.provide(HttpPlatform.layer),
    Layer.provide(Etag.layerWeak),
    Layer.provide(nodeLayer),
  );

  return HttpRouter.toWebHandler(routes);
}

it.effect(
  "translates directly through a configured text generator in plain text without JSON wrapping",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        let capturedUrl = "";
        let capturedBody: Record<string, unknown> | null = null;
        const upstreamFetch = vi.fn<typeof fetch>(async (url, init) => {
          capturedUrl = String(url);
          capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return Response.json({
            choices: [
              {
                message: {
                  content: "已更新 [[T3P_C0]] 并保留全部代码块。",
                },
              },
            ],
          });
        });

        const web = makeTestHandler({
          scopes: [AuthOrchestrationOperateScope],
          upstreamFetch,
        });
        yield* Effect.addFinalizer(() => Effect.promise(() => web.dispose()));

        const response = yield* Effect.promise(() =>
          web.handler(
            new Request("http://127.0.0.1/api/translation/translate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: "Updated [[T3P_C0]] and preserved all code blocks.",
                direction: "en-to-zh",
                instructions: "Translate concisely into Simplified Chinese.",
                modelSelection: {
                  instanceId: CUSTOM_GENERATOR_ID,
                  model: "DeepSeek-V4.1-Flash",
                },
              }),
            }),
          ),
        );

        expect(response.status).toBe(200);
        expect(decodeTranslationResult(yield* Effect.promise(() => response.json()))).toEqual({
          text: "已更新 [[T3P_C0]] 并保留全部代码块。",
        });
        expect(capturedUrl).toBe("https://api.deepseek.test/chat/completions");
        expect(capturedBody).toEqual({
          model: "DeepSeek-V4.1-Flash",
          temperature: 0.1,
          messages: [
            { role: "system", content: "Translate concisely into Simplified Chinese." },
            { role: "user", content: "Updated [[T3P_C0]] and preserved all code blocks." },
          ],
        });
      }),
    ),
);

it.effect(
  "enforces operate scope, handles blank text without upstream calls, and surfaces upstream errors",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const upstreamFetch = vi.fn<typeof fetch>();

        const forbiddenWeb = makeTestHandler({
          scopes: [],
          upstreamFetch,
        });
        yield* Effect.addFinalizer(() => Effect.promise(() => forbiddenWeb.dispose()));

        const forbiddenResponse = yield* Effect.promise(() =>
          forbiddenWeb.handler(
            new Request("http://127.0.0.1/api/translation/translate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: "Hello world",
                direction: "en-to-zh",
              }),
            }),
          ),
        );
        expect(forbiddenResponse.status).toBe(403);

        const blankWeb = makeTestHandler({
          scopes: [AuthOrchestrationOperateScope],
          upstreamFetch,
        });
        yield* Effect.addFinalizer(() => Effect.promise(() => blankWeb.dispose()));

        const blankResponse = yield* Effect.promise(() =>
          blankWeb.handler(
            new Request("http://127.0.0.1/api/translation/translate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: "   ",
                direction: "en-to-zh",
                modelSelection: {
                  instanceId: CUSTOM_GENERATOR_ID,
                  model: "DeepSeek-V4.1-Flash",
                },
              }),
            }),
          ),
        );
        expect(blankResponse.status).toBe(200);
        expect(decodeTranslationResult(yield* Effect.promise(() => blankResponse.json()))).toEqual({
          text: "   ",
        });
        expect(upstreamFetch).not.toHaveBeenCalled();

        // Missing provider instance fails cleanly instead of silently mutating settings.
        const missingProviderResponse = yield* Effect.promise(() =>
          blankWeb.handler(
            new Request("http://127.0.0.1/api/translation/translate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: "Hello world",
                direction: "en-to-zh",
                modelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-5-mini",
                },
              }),
            }),
          ),
        );
        expect(missingProviderResponse.status).toBe(500);
        const missingDetail = decodeInternalError(
          yield* Effect.promise(() => missingProviderResponse.json()),
        );
        expect(missingDetail.detail).toContain("No provider instance registered for id 'codex'.");

        const errorWeb = makeTestHandler({
          scopes: [AuthOrchestrationOperateScope],
          upstreamFetch: vi.fn<typeof fetch>(async () =>
            Response.json({ error: { message: "Rate limit hit" } }, { status: 429 }),
          ),
        });
        yield* Effect.addFinalizer(() => Effect.promise(() => errorWeb.dispose()));

        const errResponse = yield* Effect.promise(() =>
          errorWeb.handler(
            new Request("http://127.0.0.1/api/translation/translate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: "Hello world",
                direction: "en-to-zh",
                modelSelection: {
                  instanceId: CUSTOM_GENERATOR_ID,
                  model: "DeepSeek-V4.1-Flash",
                },
              }),
            }),
          ),
        );
        expect(errResponse.status).toBe(500);
        const parsedError = decodeInternalError(yield* Effect.promise(() => errResponse.json()));
        expect(parsedError.detail).toContain("deepseek is rate-limiting requests: Rate limit hit");
      }),
    ),
);
