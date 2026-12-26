import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { postProcessEnvironmentTranscript } from "@t3tools/client-runtime/voice-input";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";

import { readEnvironmentSettings } from "../hooks/useSettings";
import { newMessageId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { readProjects } from "../state/entities";
import { readEnvironmentProviders } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import {
  EPHEMERAL_TRANSLATION_THREAD_TITLE,
  buildAgentSessionTranslationPrompt,
  buildAssistantTranslationInstructions,
  buildOutgoingTranslationInstructions,
  protectSpecialTokens,
  restoreSpecialTokens,
  shouldTranslateAssistantToChinese,
  shouldTranslateOutgoingToEnglish,
  splitLeadingDirective,
} from "./translationPrompts";
import {
  readAutoTranslationSettings,
  type AutoTranslationModelSelection,
  type AutoTranslationSettings,
} from "./translationSettings";
import { useTranslationStore } from "./translationStore";

export interface TranslateOutgoingInput {
  readonly text: string;
  readonly environmentId: EnvironmentId;
  readonly settings?: AutoTranslationSettings;
  readonly signal?: AbortSignal;
}

export interface TranslateOutgoingResult {
  readonly translated: boolean;
  readonly text: string;
}

export interface TranslateAssistantInput {
  readonly text: string;
  readonly environmentId: EnvironmentId;
  readonly settings?: AutoTranslationSettings;
  readonly signal?: AbortSignal;
}

export interface TranslateAssistantResult {
  readonly translated: boolean;
  readonly text: string;
}

export type TranslationExecutionMode = "text-generation" | "agent-session";

const OUTGOING_TRANSLATION_TIMEOUT_MS = 45_000;
const ASSISTANT_TRANSLATION_TIMEOUT_MS = 90_000;
const AGENT_SESSION_TIMEOUT_FLOOR_MS = 90_000;
const CONNECTION_TEST_SAMPLE = "你好，请帮我检查这段代码。";
const TEXT_GENERATION_UNAVAILABLE_RE =
  /text generation is unavailable|cannot run text generation|supportsTextGeneration/i;

interface InFlightAssistantTranslation {
  readonly sourceText: string;
  readonly promise: Promise<void>;
}

const inFlightAssistantTranslations = new Map<string, InFlightAssistantTranslation>();
const environmentSettingsLocks = new Map<string, Promise<void>>();

export function normalizeOpenAiCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

export function toContractModelSelection(selection: AutoTranslationModelSelection): ModelSelection {
  return createModelSelection(
    ProviderInstanceId.make(selection.instanceId),
    selection.model,
    selection.options?.map((option) => ({ id: option.id, value: option.value })),
  );
}

function sameModelSelection(
  left: ModelSelection | null | undefined,
  right: ModelSelection | null | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.instanceId !== right.instanceId || left.model !== right.model) return false;
  const leftOptions = left.options ?? [];
  const rightOptions = right.options ?? [];
  if (leftOptions.length !== rightOptions.length) return false;
  return leftOptions.every(
    (option, index) =>
      option.id === rightOptions[index]?.id && option.value === rightOptions[index]?.value,
  );
}

function isTextGeneratorInstance(environmentId: EnvironmentId, instanceId: string): boolean {
  const settings = readEnvironmentSettings(environmentId);
  return Object.hasOwn(settings.textGenerators, instanceId);
}

export function resolveTranslationExecutionMode(
  environmentId: EnvironmentId,
  selection: AutoTranslationModelSelection | null | undefined,
): TranslationExecutionMode {
  if (!selection || !selection.instanceId || !selection.model) {
    return "text-generation";
  }
  const settings = readEnvironmentSettings(environmentId);
  if (Object.hasOwn(settings.textGenerators, selection.instanceId)) {
    return "text-generation";
  }
  const provider = readEnvironmentProviders(environmentId)?.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  if (!provider) {
    return "text-generation";
  }
  if (provider.supportsTextGeneration === false) {
    return "agent-session";
  }
  const model = provider.models.find((candidate) => candidate.slug === selection.model);
  if (model?.supportsTextGeneration === false) {
    return "agent-session";
  }
  return "text-generation";
}

function withEnvironmentSettingsLock<T>(
  environmentId: EnvironmentId,
  task: () => Promise<T>,
): Promise<T> {
  const key = String(environmentId);
  const previous = environmentSettingsLocks.get(key) ?? Promise.resolve();
  let releaseCurrent: (() => void) | undefined;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = previous.then(() => current);
  environmentSettingsLocks.set(key, chained);

  return previous.then(task).finally(() => {
    releaseCurrent?.();
    if (environmentSettingsLocks.get(key) === chained) {
      environmentSettingsLocks.delete(key);
    }
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function createLinkedAbortController(signal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  const onCallerAbort = () => {
    controller.abort(signal?.reason ?? new DOMException("Aborted", "AbortError"));
  };

  if (signal?.aborted) {
    onCallerAbort();
  } else if (signal) {
    signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  const timeoutId = setTimeout(() => {
    controller.abort(new Error(`Translation timed out after ${Math.round(timeoutMs / 1000)}s.`));
  }, timeoutMs);

  const cleanup = () => {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onCallerAbort);
  };

  return { signal: controller.signal, cleanup };
}

function extractOpenAiErrorDetail(rawBody: string, statusText: string): string {
  const trimmed = rawBody.trim();
  if (trimmed.length > 0) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        if (isRecord(parsed.error) && typeof parsed.error.message === "string") {
          const message = parsed.error.message.trim();
          if (message.length > 0) return message;
        }
        if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
          return parsed.error.trim();
        }
        if (typeof parsed.message === "string" && parsed.message.trim().length > 0) {
          return parsed.message.trim();
        }
      }
    } catch {
      // Fall back to raw response body when the endpoint does not return JSON.
    }
    return trimmed.slice(0, 300);
  }
  return statusText.trim();
}

function extractOpenAiChoiceContent(payload: unknown): string {
  if (!isRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    throw new Error("Translation API response did not include any choices.");
  }
  const firstChoice: unknown = payload.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    throw new Error("Translation API response choice is missing a message.");
  }
  const { content } = firstChoice.message;
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (trimmed.length > 0) return trimmed;
  } else if (Array.isArray(content)) {
    const combined = content
      .map((part) =>
        isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "",
      )
      .join("")
      .trim();
    if (combined.length > 0) return combined;
  }
  throw new Error("Translation model returned an empty response.");
}

function formatCauseError(cause: Cause.Cause<unknown>, fallback: string): string {
  const squashed = Cause.squash(cause);
  if (squashed instanceof Error && squashed.message.trim().length > 0) {
    return squashed.message.trim();
  }
  if (isRecord(squashed)) {
    if (typeof squashed.detail === "string" && squashed.detail.trim().length > 0) {
      return squashed.detail.trim();
    }
    if (typeof squashed.message === "string" && squashed.message.trim().length > 0) {
      return squashed.message.trim();
    }
  }
  return fallback;
}

async function runT3PostProcess(input: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly instructionsT3: string;
  readonly signal: AbortSignal;
}): Promise<string> {
  const prepared = readPreparedConnection(input.environmentId);
  if (!prepared) {
    throw new Error("No active T3 environment connection available for translation.");
  }
  const result = await runEnvironmentSpeech(
    postProcessEnvironmentTranscript(
      prepared,
      input.text,
      { text: "", selection: { start: 0, end: 0 } },
      {
        speechCustomWords: [],
        speechPostProcessingPrompt: {
          mode: "custom",
          customInstructions: input.instructionsT3,
        },
      },
      () => !input.signal.aborted,
    ),
    { signal: input.signal },
  );
  const translated = result.text.trim();
  if (translated.length === 0) {
    throw new Error("Translation model returned an empty response.");
  }
  return translated;
}

async function runPinnedT3PostProcess(input: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly instructionsT3: string;
  readonly selection: AutoTranslationModelSelection;
  readonly signal: AbortSignal;
}): Promise<string> {
  const targetSelection = toContractModelSelection(input.selection);
  return withEnvironmentSettingsLock(input.environmentId, async () => {
    const envSettings = readEnvironmentSettings(input.environmentId);
    const previousSelection = envSettings.speechPostProcessingModelSelection;
    const needsTemporaryOverride = !sameModelSelection(previousSelection, targetSelection);

    if (needsTemporaryOverride) {
      if (!readEnvironmentScope(input.environmentId, AuthSettingsWriteScope)) {
        throw new Error(
          "This connection lacks permission to switch the translation model on the server.",
        );
      }
      const patchResult = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        {
          environmentId: input.environmentId,
          input: {
            patch: {
              speechPostProcessingModelSelection: targetSelection,
            },
          },
        },
        { reportFailure: false },
      );
      if (patchResult._tag === "Failure") {
        throw new Error(
          formatCauseError(patchResult.cause, "Could not select the translation model."),
        );
      }
    }

    try {
      return await runT3PostProcess({
        environmentId: input.environmentId,
        text: input.text,
        instructionsT3: input.instructionsT3,
        signal: input.signal,
      });
    } finally {
      if (needsTemporaryOverride) {
        await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.updateSettings,
          {
            environmentId: input.environmentId,
            input: {
              patch: {
                speechPostProcessingModelSelection: previousSelection,
              },
            },
          },
          { reportFailure: false },
        ).catch(() => undefined);
      }
    }
  });
}

function waitForEphemeralAgentTranslation(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly signal: AbortSignal;
}): Promise<string> {
  const atom = environmentThreadDetails.stateAtom({
    environmentId: input.environmentId,
    threadId: input.threadId,
  });

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;

    const finish = (
      outcome:
        | { readonly ok: true; readonly text: string }
        | { readonly ok: false; readonly error: Error },
    ) => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      input.signal.removeEventListener("abort", onAbort);
      if (outcome.ok) {
        resolve(outcome.text);
      } else {
        reject(outcome.error);
      }
    };

    const onAbort = () => {
      const reason = input.signal.reason;
      finish({
        ok: false,
        error:
          reason instanceof Error
            ? reason
            : new DOMException("Translation was aborted.", "AbortError"),
      });
    };

    if (input.signal.aborted) {
      onAbort();
      return;
    }
    input.signal.addEventListener("abort", onAbort, { once: true });

    const inspect = () => {
      const state = appAtomRegistry.get(atom);
      if (state.status === "deleted") {
        finish({ ok: false, error: new Error("Translation agent session ended unexpectedly.") });
        return;
      }
      if (Option.isSome(state.error)) {
        const message = state.error.value.message.trim();
        finish({
          ok: false,
          error: new Error(message.length > 0 ? message : "Translation agent session failed."),
        });
        return;
      }
      if (Option.isNone(state.data)) return;

      const projection = state.data.value;
      const run =
        projection.runs.find((candidate) => candidate.userMessageId === input.messageId) ??
        projection.runs[projection.runs.length - 1];
      if (!run) return;

      const pendingRequest = projection.runtimeRequests.find(
        (request) => request.status === "pending",
      );
      if (pendingRequest) {
        finish({
          ok: false,
          error: new Error(
            "Selected agent attempted to request approval or input during translation.",
          ),
        });
        return;
      }

      const terminal =
        run.status === "completed" ||
        run.status === "failed" ||
        run.status === "cancelled" ||
        run.status === "interrupted";
      if (!terminal) return;

      const assistantText = projection.turnItems
        .flatMap((item) =>
          item.type === "assistant_message" &&
          (item.runId === run.id || projection.runs.length === 1) &&
          item.text.trim().length > 0
            ? [item.text.trim()]
            : [],
        )
        .join("\n\n")
        .trim();

      if (run.status === "completed" && assistantText.length > 0) {
        finish({ ok: true, text: assistantText });
        return;
      }

      const errorText = projection.turnItems.find(
        (item) => item.type === "error" && (item.runId === run.id || projection.runs.length === 1),
      );
      const detail =
        errorText && "message" in errorText && typeof errorText.message === "string"
          ? errorText.message.trim()
          : "";
      finish({
        ok: false,
        error: new Error(
          detail.length > 0
            ? detail
            : run.status === "completed"
              ? "Translation agent returned an empty response."
              : `Translation agent run ${run.status}.`,
        ),
      });
    };

    unsubscribe = appAtomRegistry.subscribe(atom, inspect);
    inspect();
  });
}

async function runEphemeralAgentSessionTranslation(input: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly instructionsDirect: string;
  readonly selection: AutoTranslationModelSelection;
  readonly signal: AbortSignal;
}): Promise<string> {
  const project = readProjects().find(
    (candidate) => candidate.environmentId === input.environmentId,
  );
  if (!project) {
    throw new Error(
      "Open or add at least one project in this environment to translate with this agent model.",
    );
  }

  const ephemeralThreadId = ThreadId.make(randomUUID());
  const messageId = newMessageId();
  const createdAt = new Date().toISOString();
  const modelSelection = toContractModelSelection(input.selection);
  const prompt = buildAgentSessionTranslationPrompt(input.instructionsDirect, input.text);

  const launchResult = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId: input.environmentId,
      input: {
        threadId: ephemeralThreadId,
        message: {
          messageId,
          role: "user",
          text: prompt,
          attachments: [],
        },
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt,
        resendAfterSocketLoss: false,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title: EPHEMERAL_TRANSLATION_THREAD_TITLE,
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
      },
    },
    { reportFailure: false },
  );

  if (launchResult._tag === "Failure") {
    throw new Error(
      formatCauseError(launchResult.cause, "Could not start translation agent session."),
    );
  }

  try {
    return await waitForEphemeralAgentTranslation({
      environmentId: input.environmentId,
      threadId: ephemeralThreadId,
      messageId,
      signal: input.signal,
    });
  } finally {
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.delete,
      {
        environmentId: input.environmentId,
        input: { threadId: ephemeralThreadId },
      },
      { reportFailure: false },
    ).catch(() => undefined);
  }
}

interface CallTranslationLlmInput {
  readonly text: string;
  readonly instructionsDirect: string;
  readonly instructionsT3: string;
  readonly environmentId: EnvironmentId | null;
  readonly settings: AutoTranslationSettings;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
}

async function callTranslationLlm(input: CallTranslationLlmInput): Promise<string> {
  const selection = input.settings.agentModelSelection ?? null;
  const executionMode =
    input.settings.backend === "t3" && input.environmentId !== null
      ? resolveTranslationExecutionMode(input.environmentId, selection)
      : "text-generation";
  const effectiveTimeoutMs =
    executionMode === "agent-session"
      ? Math.max(input.timeoutMs, AGENT_SESSION_TIMEOUT_FLOOR_MS)
      : input.timeoutMs;

  const { signal: effectiveSignal, cleanup } = createLinkedAbortController(
    input.signal,
    effectiveTimeoutMs,
  );
  try {
    if (input.settings.backend === "t3") {
      if (input.environmentId === null) {
        throw new Error("No active T3 environment connection available for translation.");
      }

      if (!selection || !selection.instanceId || !selection.model) {
        return await runT3PostProcess({
          environmentId: input.environmentId,
          text: input.text,
          instructionsT3: input.instructionsT3,
          signal: effectiveSignal,
        });
      }

      if (executionMode === "agent-session") {
        return await runEphemeralAgentSessionTranslation({
          environmentId: input.environmentId,
          text: input.text,
          instructionsDirect: input.instructionsDirect,
          selection,
          signal: effectiveSignal,
        });
      }

      try {
        return await runPinnedT3PostProcess({
          environmentId: input.environmentId,
          text: input.text,
          instructionsT3: input.instructionsT3,
          selection,
          signal: effectiveSignal,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const canFallbackToAgentSession =
          !isTextGeneratorInstance(input.environmentId, selection.instanceId) &&
          (TEXT_GENERATION_UNAVAILABLE_RE.test(message) ||
            message.includes("lacks permission to switch the translation model"));
        if (!canFallbackToAgentSession || effectiveSignal.aborted) {
          throw error;
        }
        return await runEphemeralAgentSessionTranslation({
          environmentId: input.environmentId,
          text: input.text,
          instructionsDirect: input.instructionsDirect,
          selection,
          signal: effectiveSignal,
        });
      }
    }

    const apiBaseUrl = input.settings.apiBaseUrl.trim();
    if (apiBaseUrl.length === 0) {
      throw new Error("OpenAI-compatible API Base URL is required for translation.");
    }
    const model = input.settings.model.trim();
    if (model.length === 0) {
      throw new Error("Model name is required for translation.");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const apiKey = input.settings.apiKey.trim();
    if (apiKey.length > 0) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const response = await fetch(normalizeOpenAiCompletionsUrl(apiBaseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: "system", content: input.instructionsDirect },
          { role: "user", content: input.text },
        ],
      }),
      signal: effectiveSignal,
    });

    if (!response.ok) {
      const rawBody = await response.text().catch(() => "");
      const detail = extractOpenAiErrorDetail(rawBody, response.statusText);
      throw new Error(
        detail.length > 0
          ? `Translation request failed (HTTP ${response.status}): ${detail}`
          : `Translation request failed (HTTP ${response.status}).`,
      );
    }

    const payload: unknown = await response.json();
    return extractOpenAiChoiceContent(payload);
  } catch (error) {
    if (
      effectiveSignal.aborted &&
      !input.signal?.aborted &&
      effectiveSignal.reason instanceof Error
    ) {
      throw effectiveSignal.reason;
    }
    throw error;
  } finally {
    cleanup();
  }
}

export async function translateOutgoingToEnglish(
  input: TranslateOutgoingInput,
): Promise<TranslateOutgoingResult> {
  if (!shouldTranslateOutgoingToEnglish(input.text)) {
    return { translated: false, text: input.text };
  }

  const settings = input.settings ?? readAutoTranslationSettings();
  const { prefix, body } = splitLeadingDirective(input.text);
  const protectedBody = protectSpecialTokens(body);

  const translatedBody = await callTranslationLlm({
    text: protectedBody.text,
    instructionsDirect: buildOutgoingTranslationInstructions("direct"),
    instructionsT3: buildOutgoingTranslationInstructions("t3-post-process"),
    environmentId: input.environmentId,
    settings,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    timeoutMs: OUTGOING_TRANSLATION_TIMEOUT_MS,
  });

  const restoredBody = restoreSpecialTokens(translatedBody, protectedBody.tokens);
  const final = `${prefix}${restoredBody}`;
  return {
    translated: final !== input.text,
    text: final,
  };
}

export async function translateAssistantToChinese(
  input: TranslateAssistantInput,
): Promise<TranslateAssistantResult> {
  if (!shouldTranslateAssistantToChinese(input.text)) {
    return { translated: false, text: input.text };
  }

  const settings = input.settings ?? readAutoTranslationSettings();
  const protectedText = protectSpecialTokens(input.text);

  const translatedText = await callTranslationLlm({
    text: protectedText.text,
    instructionsDirect: buildAssistantTranslationInstructions("direct"),
    instructionsT3: buildAssistantTranslationInstructions("t3-post-process"),
    environmentId: input.environmentId,
    settings,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    timeoutMs: ASSISTANT_TRANSLATION_TIMEOUT_MS,
  });

  const final = restoreSpecialTokens(translatedText, protectedText.tokens);
  return {
    translated: final !== input.text,
    text: final,
  };
}

export async function testTranslationConnection(input: {
  readonly environmentId: EnvironmentId | null;
  readonly settings: AutoTranslationSettings;
  readonly signal?: AbortSignal;
}): Promise<{ readonly sampleOutput: string }> {
  const sampleOutput = await callTranslationLlm({
    text: CONNECTION_TEST_SAMPLE,
    instructionsDirect: buildOutgoingTranslationInstructions("direct"),
    instructionsT3: buildOutgoingTranslationInstructions("t3-post-process"),
    environmentId: input.environmentId,
    settings: input.settings,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    timeoutMs: OUTGOING_TRANSLATION_TIMEOUT_MS,
  });
  return { sampleOutput };
}

export async function requestAssistantMessageTranslation(input: {
  readonly messageId: string;
  readonly text: string;
  readonly environmentId: EnvironmentId;
  readonly force?: boolean;
}): Promise<void> {
  const existingInFlight = inFlightAssistantTranslations.get(input.messageId);
  if (existingInFlight && existingInFlight.sourceText === input.text) {
    return existingInFlight.promise;
  }

  const store = useTranslationStore.getState();
  if (!input.force) {
    const existing = store.assistantById[input.messageId];
    if (
      existing &&
      existing.sourceText === input.text &&
      (existing.status === "done" ||
        existing.status === "translating" ||
        existing.status === "error")
    ) {
      return;
    }
  }

  if (!shouldTranslateAssistantToChinese(input.text)) {
    return;
  }

  store.startAssistantTranslation(input.messageId, input.text);

  const promise = translateAssistantToChinese({
    text: input.text,
    environmentId: input.environmentId,
  })
    .then((result) => {
      const latestStore = useTranslationStore.getState();
      if (result.translated) {
        latestStore.finishAssistantTranslation(input.messageId, input.text, result.text);
      } else {
        latestStore.clearAssistantTranslation(input.messageId);
      }
    })
    .catch((error: unknown) => {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim()
          : "Translation failed.";
      useTranslationStore.getState().failAssistantTranslation(input.messageId, input.text, message);
    })
    .finally(() => {
      const current = inFlightAssistantTranslations.get(input.messageId);
      if (current?.promise === promise) {
        inFlightAssistantTranslations.delete(input.messageId);
      }
    });

  inFlightAssistantTranslations.set(input.messageId, {
    sourceText: input.text,
    promise,
  });

  return promise;
}
