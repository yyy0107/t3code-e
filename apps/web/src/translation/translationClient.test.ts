import {
  BearerConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";
import {
  normalizeOpenAiCompletionsUrl,
  requestAssistantMessageTranslation,
  resetTranslationClientRuntimeForTests,
  resolveTranslationExecutionMode,
  resolveTranslationTargetEnvironmentId,
  testTranslationConnection,
  toContractModelSelection,
  translateAssistantToChinese,
  translateOutgoingToEnglish,
} from "./translationClient";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import {
  DEFAULT_AUTO_TRANSLATION_SETTINGS,
  isAutoTranslationSettingsDefault,
  resetAutoTranslationSettings,
  writeAutoTranslationSettings,
  type AutoTranslationSettings,
} from "./translationSettings";
import { useTranslationStore } from "./translationStore";

const ENV_ID = EnvironmentId.make("env-1");

const PREPARED_CONNECTION: PreparedConnection = {
  environmentId: ENV_ID,
  label: "Local environment",
  httpBaseUrl: "http://127.0.0.1:3773",
  socketUrl: "ws://127.0.0.1:3773/ws",
  httpAuthorization: { _tag: "Bearer", token: "env-secret-token" },
  target: new BearerConnectionTarget({
    environmentId: ENV_ID,
    label: "Local environment",
    connectionId: "connection-1",
  }),
};

const OPENAI_SETTINGS: AutoTranslationSettings = {
  enabled: true,
  backend: "openai-compatible",
  apiBaseUrl: "https://api.example.com/v1/",
  apiKey: "sk-test-key",
  model: "gpt-4o-mini",
};

const T3_SETTINGS: AutoTranslationSettings = {
  ...DEFAULT_AUTO_TRANSLATION_SETTINGS,
  enabled: true,
  backend: "t3",
};

function stubT3EnvironmentRuntime(options: {
  readonly prepared: PreparedConnection | null;
  readonly client?: HttpClient.HttpClient;
}) {
  const preparedAtom = environmentSession.preparedConnectionValueAtom(ENV_ID);
  const runtimeResult = options.client
    ? AsyncResult.success(Context.make(HttpClient.HttpClient, options.client))
    : undefined;

  const originalGet = appAtomRegistry.get.bind(appAtomRegistry);
  vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
    if (atom === preparedAtom) {
      return (options.prepared ? Option.some(options.prepared) : Option.none()) as ReturnType<
        typeof appAtomRegistry.get
      >;
    }
    if (runtimeResult !== undefined && atom === connectionAtomRuntime) {
      return runtimeResult as ReturnType<typeof appAtomRegistry.get>;
    }
    return originalGet(atom);
  });

  if (runtimeResult !== undefined) {
    const originalSubscribe = appAtomRegistry.subscribe.bind(appAtomRegistry);
    vi.spyOn(appAtomRegistry, "subscribe").mockImplementation((atom, listener, subOptions) => {
      if (atom === connectionAtomRuntime) {
        if (subOptions?.immediate) {
          listener(runtimeResult as never);
        }
        return () => {};
      }
      return originalSubscribe(atom, listener, subOptions);
    });
  }
}

describe("translationClient", () => {
  beforeEach(() => {
    resetTranslationClientRuntimeForTests();
    useTranslationStore.getState().clearAllTranslations();
    resetAutoTranslationSettings();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("normalizeOpenAiCompletionsUrl", () => {
    it("appends /chat/completions and trims trailing slashes", () => {
      expect(normalizeOpenAiCompletionsUrl("https://api.example.com/v1")).toBe(
        "https://api.example.com/v1/chat/completions",
      );
      expect(normalizeOpenAiCompletionsUrl("https://api.example.com/v1///")).toBe(
        "https://api.example.com/v1/chat/completions",
      );
      expect(normalizeOpenAiCompletionsUrl("  https://api.example.com/v1/  ")).toBe(
        "https://api.example.com/v1/chat/completions",
      );
    });

    it("keeps already-complete /chat/completions URLs intact", () => {
      expect(normalizeOpenAiCompletionsUrl("https://api.example.com/v1/chat/completions")).toBe(
        "https://api.example.com/v1/chat/completions",
      );
      expect(normalizeOpenAiCompletionsUrl("https://api.example.com/v1/chat/completions/")).toBe(
        "https://api.example.com/v1/chat/completions",
      );
    });
  });

  describe("openai-compatible backend", () => {
    it("sends Authorization header and messages, parses response, and preserves directives and t3-context refs", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "Fix the layout bug in [[T3_REF_1]] shown in [[T3_REF_0]]",
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);

      const imageRef = "![screenshot](t3-context://v1/image/img-1)";
      const fileRef = "[app.ts](t3-context://v1/file/file-2)";
      const result = await translateOutgoingToEnglish({
        text: `/plan 请结合 ${imageRef} 修复 ${fileRef} 的布局问题`,
        environmentId: ENV_ID,
        settings: OPENAI_SETTINGS,
      });

      expect(result).toEqual({
        translated: true,
        text: `/plan Fix the layout bug in ${fileRef} shown in ${imageRef}`,
      });

      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://api.example.com/v1/chat/completions");
      expect(init.method).toBe("POST");
      expect(init.headers).toEqual({
        "Content-Type": "application/json",
        Authorization: "Bearer sk-test-key",
      });

      const body = JSON.parse(String(init.body)) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.model).toBe("gpt-4o-mini");
      expect(body.messages).toHaveLength(2);
      expect(body.messages[0]?.role).toBe("system");
      expect(body.messages[1]).toEqual({
        role: "user",
        content: "请结合 [[T3_REF_0]] 修复 [[T3_REF_1]] 的布局问题",
      });
    });

    it("surfaces API errors clearly with HTTP status and message", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: "Invalid API key provided" } }), {
          status: 401,
          statusText: "Unauthorized",
          headers: { "Content-Type": "application/json" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        translateAssistantToChinese({
          text: "I updated the translation client to report clear error messages.",
          environmentId: ENV_ID,
          settings: OPENAI_SETTINGS,
        }),
      ).rejects.toThrow("Translation request failed (HTTP 401): Invalid API key provided");
    });

    it("supports testTranslationConnection against openai-compatible endpoint", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Hello, please help me review this code." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        testTranslationConnection({
          environmentId: null,
          settings: OPENAI_SETTINGS,
        }),
      ).resolves.toEqual({
        sampleOutput: "Hello, please help me review this code.",
      });
    });
  });

  describe("t3 backend", () => {
    it("posts to environment transcript post-processing with custom mode, empty custom words, and restores tokens", async () => {
      let capturedPath = "";
      let capturedBody: {
        readonly transcript: string;
        readonly draft: {
          readonly text: string;
          readonly selection: { start: number; end: number };
        };
        readonly options: {
          readonly speechCustomWords: ReadonlyArray<unknown>;
          readonly speechPostProcessingPrompt: {
            readonly mode: string;
            readonly customInstructions: string;
          };
        };
      } | null = null;

      const client = HttpClient.make((request) => {
        capturedPath = new URL(request.url).pathname;
        if (request.body._tag === "Uint8Array") {
          capturedBody = JSON.parse(new TextDecoder().decode(request.body.body));
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ text: "  Please inspect [[T3_REF_0]] and fix the crash.  " }),
          ),
        );
      });

      stubT3EnvironmentRuntime({ prepared: PREPARED_CONNECTION, client });

      const fileRef = "[app.ts](t3-context://v1/file/file-2)";
      const result = await translateOutgoingToEnglish({
        text: `请检查 ${fileRef} 并修复崩溃`,
        environmentId: ENV_ID,
        settings: T3_SETTINGS,
      });

      expect(result).toEqual({
        translated: true,
        text: `Please inspect ${fileRef} and fix the crash.`,
      });
      expect(capturedPath).toBe("/api/voice/post-process");
      expect(capturedBody).not.toBeNull();
      expect(capturedBody).toMatchObject({
        transcript: "请检查 [[T3_REF_0]] 并修复崩溃",
        draft: { text: "", selection: { start: 0, end: 0 } },
        options: {
          speechCustomWords: [],
          speechPostProcessingPrompt: {
            mode: "custom",
          },
        },
      });
      expect(capturedBody!.options.speechPostProcessingPrompt.customInstructions).toContain(
        "<transcript>",
      );
    });

    it("throws a clear error when no prepared connection is available", async () => {
      stubT3EnvironmentRuntime({ prepared: null });

      await expect(
        translateOutgoingToEnglish({
          text: "请帮我检查这段代码",
          environmentId: ENV_ID,
          settings: T3_SETTINGS,
        }),
      ).rejects.toThrow("No active T3 environment connection available for translation.");
    });
  });

  describe("requestAssistantMessageTranslation", () => {
    it("deduplicates concurrent calls for the same message and updates useTranslationStore", async () => {
      writeAutoTranslationSettings(OPENAI_SETTINGS);

      let resolveFetch!: (response: Response) => void;
      const fetchMock = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const sourceText = "I fixed the race condition in the reconnect handler and verified it.";
      const firstCall = requestAssistantMessageTranslation({
        messageId: "assistant-1",
        text: sourceText,
        environmentId: ENV_ID,
      });
      const secondCall = requestAssistantMessageTranslation({
        messageId: "assistant-1",
        text: sourceText,
        environmentId: ENV_ID,
      });

      expect(useTranslationStore.getState().assistantById["assistant-1"]).toMatchObject({
        sourceText,
        status: "translating",
      });
      expect(fetchMock).toHaveBeenCalledOnce();

      resolveFetch(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "我修复了重连处理器中的竞态条件并完成了验证。" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      await Promise.all([firstCall, secondCall]);

      expect(useTranslationStore.getState().assistantById["assistant-1"]).toMatchObject({
        sourceText,
        translatedText: "我修复了重连处理器中的竞态条件并完成了验证。",
        status: "done",
      });

      // Subsequent non-forced call reuses cached state without re-fetching.
      await requestAssistantMessageTranslation({
        messageId: "assistant-1",
        text: sourceText,
        environmentId: ENV_ID,
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("records error state in useTranslationStore when translation fails", async () => {
      writeAutoTranslationSettings(OPENAI_SETTINGS);

      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: "Upstream unavailable" } }), {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "application/json" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const sourceText = "The build completed successfully after updating the dependency versions.";
      await requestAssistantMessageTranslation({
        messageId: "assistant-err",
        text: sourceText,
        environmentId: ENV_ID,
      });

      expect(useTranslationStore.getState().assistantById["assistant-err"]).toMatchObject({
        sourceText,
        status: "error",
        error: "Translation request failed (HTTP 503): Upstream unavailable",
      });
    });
  });

  describe("agent model selection & execution mode resolution", () => {
    it("detects default vs pinned agent model settings and preserves model options", () => {
      expect(isAutoTranslationSettingsDefault(DEFAULT_AUTO_TRANSLATION_SETTINGS)).toBe(true);
      expect(
        isAutoTranslationSettingsDefault({
          ...DEFAULT_AUTO_TRANSLATION_SETTINGS,
          agentModelSelection: {
            instanceId: "antigravity",
            model: "gemini-3-flash",
            options: [{ id: "thought_level", value: "low" }],
          },
        }),
      ).toBe(false);

      expect(
        toContractModelSelection({
          instanceId: "antigravity",
          model: "gemini-3-flash",
          options: [{ id: "thought_level", value: "low" }],
        }),
      ).toEqual({
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-3-flash",
        options: [{ id: "thought_level", value: "low" }],
      });
    });

    it("routes providers with supportsTextGeneration=false (such as Antigravity with MCP) to agent-session", () => {
      const antigravityProvider: ServerProvider = {
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: ProviderDriverKind.make("antigravity"),
        displayName: "Antigravity",
        supportsTextGeneration: false,
        enabled: true,
        installed: true,
        version: "1.5.30",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-24T00:00:00.000Z",
        models: [
          {
            slug: "gemini-3-flash",
            name: "Gemini 3 Flash",
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };
      const codexProvider: ServerProvider = {
        ...antigravityProvider,
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex",
        supportsTextGeneration: true,
        models: [
          {
            slug: "gpt-5-mini",
            name: "GPT-5 Mini",
            isCustom: false,
            capabilities: null,
          },
        ],
      };

      const settingsAtom = serverEnvironment.settingsValueAtom(ENV_ID);
      const originalGet = appAtomRegistry.get.bind(appAtomRegistry);
      vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
        if (atom === settingsAtom) {
          return DEFAULT_SERVER_SETTINGS as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === environmentPresentations.providersByEnvironmentAtom) {
          return new Map([[ENV_ID, [antigravityProvider, codexProvider]]]) as ReturnType<
            typeof appAtomRegistry.get
          >;
        }
        return originalGet(atom);
      });

      expect(resolveTranslationExecutionMode(ENV_ID, null)).toBe("text-generation");
      expect(
        resolveTranslationExecutionMode(ENV_ID, {
          instanceId: "antigravity",
          model: "gemini-3-flash",
        }),
      ).toBe("agent-session");
      expect(
        resolveTranslationExecutionMode(ENV_ID, {
          instanceId: "codex",
          model: "gpt-5-mini",
        }),
      ).toBe("text-generation");
    });
  });

  describe("fast code-preserving translation, chunking, lease concurrency, and structured-output retry", () => {
    it("strips fenced code, inline code, and file URLs from LLM payload and preserves exact Markdown", async () => {
      const sentBodies: Array<string> = [];
      const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ role: string; content: string }>;
        };
        const content = body.messages[1]?.content ?? "";
        sentBodies.push(content);
        const translated = content
          .replace("Summary of changes", "改动摘要")
          .replace("Updated", "已更新")
          .replace("and verified the build.", "并验证了构建。")
          .replace("Done.", "完成。");
        return new Response(JSON.stringify({ choices: [{ message: { content: translated } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const source = [
        "### Summary of changes",
        "",
        "Updated `runPinnedT3PostProcess` and ``escape `backtick` helper`` in [translationClient.ts](file:///Volumes/sn580/projects/t3code-e/apps/web/src/translation/translationClient.ts) and verified the build.",
        "",
        "```ts",
        "export function keepVerbatim(value: string) {",
        "  return `English comment: ${value}`;",
        "}",
        "```",
        "",
        "Done.",
      ].join("\n");

      const result = await translateAssistantToChinese({
        text: source,
        environmentId: ENV_ID,
        settings: OPENAI_SETTINGS,
      });

      expect(sentBodies).toHaveLength(1);
      expect(sentBodies[0]).not.toContain("keepVerbatim");
      expect(sentBodies[0]).not.toContain("runPinnedT3PostProcess");
      expect(sentBodies[0]).not.toContain("file:///Volumes/sn580");
      expect(sentBodies[0]!.length).toBeLessThan(source.length * 0.5);

      expect(result.translated).toBe(true);
      expect(result.text).toBe(
        [
          "### 改动摘要",
          "",
          "已更新 `runPinnedT3PostProcess` and ``escape `backtick` helper`` in [translationClient.ts](file:///Volumes/sn580/projects/t3code-e/apps/web/src/translation/translationClient.ts) 并验证了构建。",
          "",
          "```ts",
          "export function keepVerbatim(value: string) {",
          "  return `English comment: ${value}`;",
          "}",
          "```",
          "",
          "完成。",
        ].join("\n"),
      );
    });

    it("falls back to per-segment translation if a model drops a verbatim block placeholder", async () => {
      let callCount = 0;
      const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        callCount += 1;
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ role: string; content: string }>;
        };
        const content = body.messages[1]?.content ?? "";
        // First call simulates a model that accidentally drops the [[T3P_B0]] code block placeholder.
        if (callCount === 1) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "先看下面的代码。\n\n然后运行测试。" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const translated = content
          .replace("Look at this code first.", "先看下面的代码。")
          .replace("Then run the test suite.", "然后运行测试。");
        return new Response(JSON.stringify({ choices: [{ message: { content: translated } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const source = [
        "Look at this code first.",
        "",
        "```ts",
        "export const intact = true;",
        "```",
        "",
        "Then run the test suite.",
      ].join("\n");

      const result = await translateAssistantToChinese({
        text: source,
        environmentId: ENV_ID,
        settings: OPENAI_SETTINGS,
      });

      expect(callCount).toBe(3);
      expect(result.text).toBe(
        [
          "先看下面的代码。",
          "",
          "```ts",
          "export const intact = true;",
          "```",
          "",
          "然后运行测试。",
        ].join("\n"),
      );
    });

    it("splits long assistant replies into parallel chunks and reassembles them in exact order", async () => {
      const resolvers: Array<() => void> = [];
      const seenChunks: Array<string> = [];

      const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ role: string; content: string }>;
        };
        const content = body.messages[1]?.content ?? "";
        const chunkIndex = seenChunks.length;
        seenChunks.push(content);
        return new Promise<Response>((resolve) => {
          resolvers[chunkIndex] = () => {
            resolve(
              new Response(
                JSON.stringify({
                  choices: [
                    {
                      message: {
                        content: content.replaceAll("Section", "章节"),
                      },
                    },
                  ],
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
              ),
            );
          };
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const paragraph = (n: number) =>
        `### Section ${n}\n\n` +
        `This is Section ${n} explaining the architecture details and verification steps. `.repeat(
          16,
        );
      const source = [
        paragraph(1),
        "",
        "```ts",
        "export const middleCode = 42;",
        "```",
        "",
        paragraph(2),
      ].join("\n");

      const promise = translateAssistantToChinese({
        text: source,
        environmentId: ENV_ID,
        settings: OPENAI_SETTINGS,
      });

      await vi.waitFor(() => {
        expect(resolvers.length).toBeGreaterThanOrEqual(2);
      });

      // Resolve chunks in reverse order to prove concurrent execution + deterministic ordering.
      for (let i = resolvers.length - 1; i >= 0; i -= 1) {
        resolvers[i]?.();
      }

      const result = await promise;
      expect(seenChunks.join("\n")).not.toContain("middleCode");
      expect(result.text).toContain("### 章节 1");
      expect(result.text).toContain("```ts\nexport const middleCode = 42;\n```");
      expect(result.text).toContain("### 章节 2");
      expect(result.text.indexOf("### 章节 1")).toBeLessThan(
        result.text.indexOf("export const middleCode = 42;"),
      );
      expect(result.text.indexOf("export const middleCode = 42;")).toBeLessThan(
        result.text.indexOf("### 章节 2"),
      );
    });

    it("retries once with reinforced JSON instructions on transient invalid structured output", async () => {
      const capturedInstructions: Array<string> = [];
      let attempt = 0;

      const client = HttpClient.make((request) => {
        attempt += 1;
        if (request.body._tag === "Uint8Array") {
          const parsed = JSON.parse(new TextDecoder().decode(request.body.body)) as {
            options: { speechPostProcessingPrompt: { customInstructions: string } };
          };
          capturedInstructions.push(parsed.options.speechPostProcessingPrompt.customInstructions);
        }
        if (attempt === 1) {
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                {
                  _tag: "EnvironmentInternalError",
                  code: "internal_error",
                  reason: "internal_error",
                  detail: "deepseek returned invalid structured output.",
                  traceId: "trace-retry-1",
                },
                { status: 500 },
              ),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ text: "你好！请问有什么我可以帮你的？" }),
          ),
        );
      });

      stubT3EnvironmentRuntime({ prepared: PREPARED_CONNECTION, client });

      const result = await translateAssistantToChinese({
        text: "Hello! How can I help you with T3 Code today?",
        environmentId: ENV_ID,
        settings: T3_SETTINGS,
      });

      expect(attempt).toBe(2);
      expect(capturedInstructions[0]).not.toContain("CRITICAL OUTPUT FORMAT:");
      expect(capturedInstructions[1]).toContain("CRITICAL OUTPUT FORMAT:");
      expect(result).toEqual({
        translated: true,
        text: "你好！请问有什么我可以帮你的？",
      });
    });

    it("stops after one retry and surfaces a clear error when structured output remains invalid", async () => {
      let attempts = 0;
      const client = HttpClient.make((request) => {
        attempts += 1;
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              {
                _tag: "EnvironmentInternalError",
                code: "internal_error",
                reason: "internal_error",
                detail: "deepseek returned invalid structured output.",
                traceId: `trace-fail-${attempts}`,
              },
              { status: 500 },
            ),
          ),
        );
      });

      stubT3EnvironmentRuntime({ prepared: PREPARED_CONNECTION, client });

      await expect(
        translateAssistantToChinese({
          text: "Hello! How can I help you with T3 Code today?",
          environmentId: ENV_ID,
          settings: T3_SETTINGS,
        }),
      ).rejects.toThrow(
        "deepseek returned invalid structured output (automatic retry also failed; the model did not return valid JSON).",
      );
      expect(attempts).toBe(2);
    });

    it("shares one pinned-selection lease across concurrent requests and guards against stale post-restore settings", async () => {
      const pinnedSelection = {
        instanceId: "custom",
        model: "DeepSeek-V4.1-Flash",
      };
      const pinnedSettings: AutoTranslationSettings = {
        ...T3_SETTINGS,
        agentModelSelection: pinnedSelection,
      };
      const settingsAtom = serverEnvironment.settingsValueAtom(ENV_ID);
      const preparedAtom = environmentSession.preparedConnectionValueAtom(ENV_ID);
      const sessionStateAtom = environmentSession.sessionStateAtom(ENV_ID);

      let simulatedAtomSelection = DEFAULT_SERVER_SETTINGS.speechPostProcessingModelSelection;
      const updatePatches: Array<unknown> = [];
      let inFlightPostCount = 0;
      let maxConcurrentPostCount = 0;
      const pendingPostResolvers: Array<() => void> = [];

      const client = HttpClient.make((request) =>
        Effect.callback<HttpClientResponse.HttpClientResponse>((resume) => {
          inFlightPostCount += 1;
          maxConcurrentPostCount = Math.max(maxConcurrentPostCount, inFlightPostCount);
          const parsed =
            request.body._tag === "Uint8Array"
              ? (JSON.parse(new TextDecoder().decode(request.body.body)) as { transcript: string })
              : { transcript: "" };
          pendingPostResolvers.push(() => {
            inFlightPostCount -= 1;
            resume(
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json({ text: `译文:${parsed.transcript}` }),
                ),
              ),
            );
          });
        }),
      );

      const runtimeResult = AsyncResult.success(Context.make(HttpClient.HttpClient, client));
      const originalGet = appAtomRegistry.get.bind(appAtomRegistry);
      vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
        if (atom === preparedAtom) {
          return Option.some(PREPARED_CONNECTION) as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === connectionAtomRuntime) {
          return runtimeResult as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === settingsAtom) {
          return {
            ...DEFAULT_SERVER_SETTINGS,
            speechPostProcessingModelSelection: simulatedAtomSelection,
            textGenerators: {
              [ProviderInstanceId.make("custom")]: {
                kind: "openaiCompatible",
                label: "deepseek",
                baseUrl: "https://api.deepseek.com",
                apiKey: "",
                enabled: true,
              },
            },
          } as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === sessionStateAtom) {
          return AsyncResult.success({
            authenticated: true,
            scopes: [AuthSettingsWriteScope],
          }) as ReturnType<typeof appAtomRegistry.get>;
        }
        return originalGet(atom);
      });

      const originalSubscribe = appAtomRegistry.subscribe.bind(appAtomRegistry);
      vi.spyOn(appAtomRegistry, "subscribe").mockImplementation((atom, listener, subOptions) => {
        if (atom === connectionAtomRuntime) {
          if (subOptions?.immediate) {
            listener(runtimeResult as never);
          }
          return () => {};
        }
        return originalSubscribe(atom, listener, subOptions);
      });

      vi.spyOn(serverEnvironment.updateSettings, "run").mockImplementation((_registry, target) => {
        const next = target.input.patch.speechPostProcessingModelSelection ?? null;
        updatePatches.push(next);
        // Simulate WebSocket lag: pinning updates the atom, while restoring to null lags behind.
        if (next !== null) {
          simulatedAtomSelection = next;
        }
        return Effect.succeed(DEFAULT_SERVER_SETTINGS);
      });

      // 1) Fire two concurrent translations pinned to the same model.
      const firstPromise = translateAssistantToChinese({
        text: "First concurrent assistant reply explaining the change.",
        environmentId: ENV_ID,
        settings: pinnedSettings,
      });
      const secondPromise = translateAssistantToChinese({
        text: "Second concurrent assistant reply verifying the fix.",
        environmentId: ENV_ID,
        settings: pinnedSettings,
      });

      await vi.waitFor(() => {
        expect(pendingPostResolvers).toHaveLength(2);
      });
      expect(maxConcurrentPostCount).toBe(2);
      expect(updatePatches).toHaveLength(1);

      pendingPostResolvers.shift()?.();
      pendingPostResolvers.shift()?.();
      await Promise.all([firstPromise, secondPromise]);

      // One pin + one restore for both concurrent requests combined.
      expect(updatePatches).toEqual([toContractModelSelection(pinnedSelection), null]);

      // 2) Immediately fire a third request while simulatedAtomSelection is STILL stale (pinnedSelection).
      // The lease must still re-pin on the server instead of skipping updateSettings.
      const thirdPromise = translateAssistantToChinese({
        text: "Third reply arriving before settings sync finishes.",
        environmentId: ENV_ID,
        settings: pinnedSettings,
      });

      await vi.waitFor(() => {
        expect(pendingPostResolvers).toHaveLength(1);
      });
      pendingPostResolvers.shift()?.();
      await thirdPromise;

      expect(updatePatches).toEqual([
        toContractModelSelection(pinnedSelection),
        null,
        toContractModelSelection(pinnedSelection),
        null,
      ]);
    });

    it("routes pinned text-generator translation from a remote environment without that generator to the connected primary environment", () => {
      const REMOTE_ENV_ID = EnvironmentId.make("env-remote");
      const primarySettingsAtom = serverEnvironment.settingsValueAtom(ENV_ID);
      const remoteSettingsAtom = serverEnvironment.settingsValueAtom(REMOTE_ENV_ID);
      const primaryPreparedAtom = environmentSession.preparedConnectionValueAtom(ENV_ID);

      const originalGet = appAtomRegistry.get.bind(appAtomRegistry);
      vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
        if (atom === primaryEnvironmentIdAtom) {
          return ENV_ID as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === primaryPreparedAtom) {
          return Option.some(PREPARED_CONNECTION) as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === primarySettingsAtom) {
          return {
            ...DEFAULT_SERVER_SETTINGS,
            textGenerators: {
              [ProviderInstanceId.make("custom")]: {
                kind: "openaiCompatible",
                label: "deepseek",
                baseUrl: "https://api.deepseek.com",
                apiKey: "",
                enabled: true,
              },
            },
          } as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === remoteSettingsAtom) {
          return DEFAULT_SERVER_SETTINGS as ReturnType<typeof appAtomRegistry.get>;
        }
        return originalGet(atom);
      });

      expect(
        resolveTranslationTargetEnvironmentId(REMOTE_ENV_ID, {
          instanceId: "custom",
          model: "DeepSeek-V4.1-Flash",
        }),
      ).toBe(ENV_ID);

      expect(
        resolveTranslationTargetEnvironmentId(ENV_ID, {
          instanceId: "custom",
          model: "DeepSeek-V4.1-Flash",
        }),
      ).toBe(ENV_ID);
    });

    it("uses POST /api/translation/translate directly with zero updateSettings calls when server advertises translation capability", async () => {
      const preparedWithTranslation: PreparedConnection = {
        ...PREPARED_CONNECTION,
        descriptor: {
          environmentId: ENV_ID,
          label: "Local environment",
          serverVersion: "0.1.18",
          orchestrationProtocolVersion: 2,
          platform: { os: "darwin", arch: "arm64" },
          capabilities: {
            repositoryIdentity: true,
            translation: true,
          },
        },
      };

      const seenRequests: Array<{ readonly path: string; readonly body: Record<string, unknown> }> =
        [];
      const client = HttpClient.make((request) => {
        const body =
          request.body._tag === "Uint8Array"
            ? (JSON.parse(new TextDecoder().decode(request.body.body)) as Record<string, unknown>)
            : {};
        seenRequests.push({ path: new URL(request.url).pathname, body });
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ text: "已完成 [[T3P_C0]] 的后端接口接入。" }),
          ),
        );
      });

      const settingsAtom = serverEnvironment.settingsValueAtom(ENV_ID);
      const preparedAtom = environmentSession.preparedConnectionValueAtom(ENV_ID);
      const runtimeResult = AsyncResult.success(Context.make(HttpClient.HttpClient, client));
      const originalGet = appAtomRegistry.get.bind(appAtomRegistry);
      vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
        if (atom === preparedAtom) {
          return Option.some(preparedWithTranslation) as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === connectionAtomRuntime) {
          return runtimeResult as ReturnType<typeof appAtomRegistry.get>;
        }
        if (atom === settingsAtom) {
          return {
            ...DEFAULT_SERVER_SETTINGS,
            textGenerators: {
              [ProviderInstanceId.make("custom")]: {
                kind: "openaiCompatible",
                label: "deepseek",
                baseUrl: "https://api.deepseek.com",
                apiKey: "",
                enabled: true,
              },
            },
          } as ReturnType<typeof appAtomRegistry.get>;
        }
        return originalGet(atom);
      });
      const originalSubscribe = appAtomRegistry.subscribe.bind(appAtomRegistry);
      vi.spyOn(appAtomRegistry, "subscribe").mockImplementation((atom, listener, subOptions) => {
        if (atom === connectionAtomRuntime) {
          if (subOptions?.immediate) {
            listener(runtimeResult as never);
          }
          return () => {};
        }
        return originalSubscribe(atom, listener, subOptions);
      });

      const updateSpy = vi.spyOn(serverEnvironment.updateSettings, "run");

      const result = await translateAssistantToChinese({
        text: "Finished wiring `TranslationService` on the backend.",
        environmentId: ENV_ID,
        settings: {
          ...T3_SETTINGS,
          agentModelSelection: {
            instanceId: "custom",
            model: "DeepSeek-V4.1-Flash",
          },
        },
      });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(seenRequests).toHaveLength(1);
      expect(seenRequests[0]!.path).toBe("/api/translation/translate");
      expect(seenRequests[0]!.body).toMatchObject({
        direction: "en-to-zh",
        modelSelection: {
          instanceId: "custom",
          model: "DeepSeek-V4.1-Flash",
        },
      });
      expect(String(seenRequests[0]!.body.text)).not.toContain("TranslationService");
      expect(String(seenRequests[0]!.body.instructions)).not.toContain("<transcript>");
      expect(result).toEqual({
        translated: true,
        text: "已完成 `TranslationService` 的后端接口接入。",
      });
    });
  });
});
