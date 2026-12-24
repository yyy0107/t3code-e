import {
  BearerConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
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
  resolveTranslationExecutionMode,
  testTranslationConnection,
  toContractModelSelection,
  translateAssistantToChinese,
  translateOutgoingToEnglish,
} from "./translationClient";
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
});
