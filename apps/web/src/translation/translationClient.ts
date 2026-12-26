import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  supportsEnvironmentTranslation,
  translateEnvironmentText,
} from "@t3tools/client-runtime/translation";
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
import { readEnvironmentProviders, readPrimaryEnvironmentId } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import {
  DEFAULT_ASSISTANT_CHUNK_MAX_CHARS,
  DEFAULT_ASSISTANT_CHUNK_TARGET_CHARS,
  prepareMarkdownForTranslation,
  restoreBlockPlaceholders,
  restoreProtectedTokens,
  type PreparedTranslationChunk,
  type TranslationDirection,
} from "./translationMarkdown";
import {
  EPHEMERAL_TRANSLATION_THREAD_TITLE,
  buildAgentSessionTranslationPrompt,
  buildAssistantTranslationInstructions,
  buildOutgoingTranslationInstructions,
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

type TranslationPriority = "high" | "normal";

const OUTGOING_TRANSLATION_TIMEOUT_MS = 45_000;
const ASSISTANT_TRANSLATION_TIMEOUT_MS = 90_000;
const ASSISTANT_CHUNK_TIMEOUT_MS = 45_000;
const AGENT_SESSION_TIMEOUT_FLOOR_MS = 90_000;
const MAX_CONCURRENT_TRANSLATION_REQUESTS = 3;
const RESTORE_SYNC_GRACE_WINDOW_MS = 5_000;
const CONNECTION_TEST_SAMPLE = "你好，请帮我检查这段代码。";
const TEXT_GENERATION_UNAVAILABLE_RE =
  /text generation is unavailable|cannot run text generation|supportsTextGeneration/i;
const STRUCTURED_OUTPUT_ERROR_RE =
  /returned invalid structured output|expected a valid json string|returned an empty response/i;

interface InFlightAssistantTranslation {
  readonly sourceText: string;
  readonly promise: Promise<void>;
}

interface PendingRestoreSync {
  readonly restoredValue: ModelSelection | null;
  readonly replacedOverride: ModelSelection;
  readonly restoredAtMs: number;
}

interface PinnedSelectionLeaseState {
  transitionChain: Promise<void>;
  activeSelection: ModelSelection | null;
  activeCount: number;
  savedPreviousSelection: ModelSelection | null;
  needsRestore: boolean;
  drainWaiters: Array<() => void>;
  pendingRestoreSync: PendingRestoreSync | null;
}

interface ConcurrencyWaiter {
  readonly priority: TranslationPriority;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
}

interface ConcurrencyQueueState {
  active: number;
  waiters: Array<ConcurrencyWaiter>;
}

const inFlightAssistantTranslations = new Map<string, InFlightAssistantTranslation>();
const pinnedSelectionLeases = new Map<string, PinnedSelectionLeaseState>();
const concurrencyQueues = new Map<string, ConcurrencyQueueState>();

/** @internal */
export function resetTranslationClientRuntimeForTests(): void {
  inFlightAssistantTranslations.clear();
  pinnedSelectionLeases.clear();
  concurrencyQueues.clear();
}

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

function environmentHasConfiguredSelectionTarget(
  environmentId: EnvironmentId,
  instanceId: string,
): boolean {
  const settings = readEnvironmentSettings(environmentId);
  if (Object.hasOwn(settings.textGenerators, instanceId)) {
    return settings.textGenerators[instanceId as ProviderInstanceId]?.enabled !== false;
  }
  const provider = readEnvironmentProviders(environmentId)?.find(
    (candidate) => candidate.instanceId === instanceId,
  );
  return provider?.enabled === true;
}

/**
 * Resolves which environment should run a pinned T3 translation model.
 * When a thread lives on a linked remote environment that does not define the pinned text generator
 * or provider instance, route translation through the connected primary environment that defines it
 * instead of silently falling back to a slower remote default.
 */
export function resolveTranslationTargetEnvironmentId(
  requestedEnvironmentId: EnvironmentId,
  selection: AutoTranslationModelSelection | null | undefined,
): EnvironmentId {
  if (!selection || !selection.instanceId || !selection.model) {
    return requestedEnvironmentId;
  }
  if (environmentHasConfiguredSelectionTarget(requestedEnvironmentId, selection.instanceId)) {
    return requestedEnvironmentId;
  }
  const primaryEnvironmentId = readPrimaryEnvironmentId();
  if (
    primaryEnvironmentId !== null &&
    primaryEnvironmentId !== requestedEnvironmentId &&
    environmentHasConfiguredSelectionTarget(primaryEnvironmentId, selection.instanceId) &&
    readPreparedConnection(primaryEnvironmentId) !== null
  ) {
    return primaryEnvironmentId;
  }
  return requestedEnvironmentId;
}

export function resolveTranslationExecutionMode(
  environmentId: EnvironmentId,
  selection: AutoTranslationModelSelection | null | undefined,
): TranslationExecutionMode {
  if (!selection || !selection.instanceId || !selection.model) {
    return "text-generation";
  }
  const targetEnvironmentId = resolveTranslationTargetEnvironmentId(environmentId, selection);
  const settings = readEnvironmentSettings(targetEnvironmentId);
  if (Object.hasOwn(settings.textGenerators, selection.instanceId)) {
    return "text-generation";
  }
  const provider = readEnvironmentProviders(targetEnvironmentId)?.find(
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

function getOrCreateLeaseState(environmentId: EnvironmentId): PinnedSelectionLeaseState {
  const key = String(environmentId);
  let state = pinnedSelectionLeases.get(key);
  if (!state) {
    state = {
      transitionChain: Promise.resolve(),
      activeSelection: null,
      activeCount: 0,
      savedPreviousSelection: null,
      needsRestore: false,
      drainWaiters: [],
      pendingRestoreSync: null,
    };
    pinnedSelectionLeases.set(key, state);
  }
  return state;
}

function runLeaseTransition<T>(
  state: PinnedSelectionLeaseState,
  task: () => Promise<T>,
): Promise<T> {
  const previous = state.transitionChain;
  let releaseCurrent: (() => void) | undefined;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  state.transitionChain = previous.then(() => current);
  return previous.then(task).finally(() => {
    releaseCurrent?.();
  });
}

function abortReasonAsError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Translation was aborted.", "AbortError");
}

function waitForLeaseDrain(state: PinnedSelectionLeaseState, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(abortReasonAsError(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => {
      const idx = state.drainWaiters.indexOf(onDrain);
      if (idx >= 0) {
        state.drainWaiters.splice(idx, 1);
      }
      reject(abortReasonAsError(signal));
    };
    state.drainWaiters.push(onDrain);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function acquirePinnedSelectionLease(
  environmentId: EnvironmentId,
  targetSelection: ModelSelection,
  signal: AbortSignal,
): Promise<() => Promise<void>> {
  const state = getOrCreateLeaseState(environmentId);

  for (;;) {
    if (signal.aborted) {
      throw abortReasonAsError(signal);
    }

    const acquired = await runLeaseTransition(state, async () => {
      if (signal.aborted) {
        throw abortReasonAsError(signal);
      }

      if (state.activeCount > 0) {
        if (sameModelSelection(state.activeSelection, targetSelection)) {
          state.activeCount += 1;
          return true;
        }
        return false;
      }

      const rawPrevious = readEnvironmentSettings(environmentId).speechPostProcessingModelSelection;
      let previousSelection = rawPrevious;
      if (state.pendingRestoreSync !== null) {
        const { restoredValue, replacedOverride, restoredAtMs } = state.pendingRestoreSync;
        const withinSyncWindow = Date.now() - restoredAtMs < RESTORE_SYNC_GRACE_WINDOW_MS;
        // Guard against a stale local settings atom right after restoring a temporary override.
        if (withinSyncWindow && sameModelSelection(rawPrevious, replacedOverride)) {
          previousSelection = restoredValue;
        } else {
          state.pendingRestoreSync = null;
        }
      }

      const needsTemporaryOverride = !sameModelSelection(previousSelection, targetSelection);
      if (needsTemporaryOverride) {
        if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) {
          throw new Error(
            "This connection lacks permission to switch the translation model on the server.",
          );
        }
        const patchResult = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.updateSettings,
          {
            environmentId,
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

      state.activeSelection = targetSelection;
      state.activeCount = 1;
      state.savedPreviousSelection = previousSelection;
      state.needsRestore = needsTemporaryOverride;
      state.pendingRestoreSync = null;
      return true;
    });

    if (acquired) {
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        await runLeaseTransition(state, async () => {
          state.activeCount = Math.max(0, state.activeCount - 1);
          if (state.activeCount > 0) {
            return;
          }
          const shouldRestore = state.needsRestore;
          const previousSelection = state.savedPreviousSelection;
          const overriddenSelection = state.activeSelection;
          state.activeSelection = null;
          state.savedPreviousSelection = null;
          state.needsRestore = false;

          if (shouldRestore) {
            await runAtomCommand(
              appAtomRegistry,
              serverEnvironment.updateSettings,
              {
                environmentId,
                input: {
                  patch: {
                    speechPostProcessingModelSelection: previousSelection,
                  },
                },
              },
              { reportFailure: false },
            ).catch(() => undefined);
            if (overriddenSelection !== null) {
              state.pendingRestoreSync = {
                restoredValue: previousSelection,
                replacedOverride: overriddenSelection,
                restoredAtMs: Date.now(),
              };
            }
          }

          const waiters = state.drainWaiters.splice(0);
          for (const wake of waiters) {
            wake();
          }
        });
      };
    }

    await waitForLeaseDrain(state, signal);
  }
}

function getOrCreateConcurrencyQueue(queueKey: string): ConcurrencyQueueState {
  let state = concurrencyQueues.get(queueKey);
  if (!state) {
    state = { active: 0, waiters: [] };
    concurrencyQueues.set(queueKey, state);
  }
  return state;
}

async function runWithTranslationConcurrency<T>(
  queueKey: string,
  priority: TranslationPriority,
  signal: AbortSignal,
  task: () => Promise<T>,
): Promise<T> {
  if (signal.aborted) {
    throw abortReasonAsError(signal);
  }

  const queue = getOrCreateConcurrencyQueue(queueKey);
  if (queue.active >= MAX_CONCURRENT_TRANSLATION_REQUESTS) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const index = queue.waiters.indexOf(waiter);
        if (index >= 0) {
          queue.waiters.splice(index, 1);
        }
        reject(abortReasonAsError(signal));
      };
      const waiter: ConcurrencyWaiter = {
        priority,
        resolve: () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        reject: (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
        cleanup: () => {
          signal.removeEventListener("abort", onAbort);
        },
      };
      if (priority === "high") {
        const firstNormalIndex = queue.waiters.findIndex((item) => item.priority !== "high");
        if (firstNormalIndex === -1) {
          queue.waiters.push(waiter);
        } else {
          queue.waiters.splice(firstNormalIndex, 0, waiter);
        }
      } else {
        queue.waiters.push(waiter);
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  queue.active += 1;
  try {
    if (signal.aborted) {
      throw abortReasonAsError(signal);
    }
    return await task();
  } finally {
    queue.active = Math.max(0, queue.active - 1);
    const next = queue.waiters.shift();
    if (next) {
      next.resolve();
    } else if (queue.active === 0) {
      concurrencyQueues.delete(queueKey);
    }
  }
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

  return { controller, signal: controller.signal, cleanup };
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

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  if (isRecord(error)) {
    if (typeof error.detail === "string" && error.detail.trim().length > 0) {
      return error.detail.trim();
    }
    if (typeof error.message === "string" && error.message.trim().length > 0) {
      return error.message.trim();
    }
  }
  return String(error);
}

function isRetryableStructuredOutputError(error: unknown): boolean {
  return STRUCTURED_OUTPUT_ERROR_RE.test(extractErrorMessage(error));
}

function formatStructuredOutputFailure(error: unknown): Error {
  const detail = extractErrorMessage(error);
  if (detail.includes("automatic retry also failed")) {
    return error instanceof Error ? error : new Error(detail);
  }
  const normalized = detail.replace(/\.$/, "");
  return new Error(
    `${normalized} (automatic retry also failed; the model did not return valid JSON).`,
  );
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

function shouldUseDedicatedTranslationEndpoint(environmentId: EnvironmentId): boolean {
  return supportsEnvironmentTranslation(readPreparedConnection(environmentId));
}

async function runT3DedicatedTranslate(input: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly direction: TranslationDirection;
  readonly instructionsDirect: string;
  readonly modelSelection: ModelSelection | null;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}): Promise<string> {
  const prepared = readPreparedConnection(input.environmentId);
  if (!prepared) {
    throw new Error("No active T3 environment connection available for translation.");
  }
  const result = await runEnvironmentSpeech(
    translateEnvironmentText(
      prepared,
      {
        text: input.text,
        direction: input.direction,
        instructions: input.instructionsDirect,
        ...(input.modelSelection !== null ? { modelSelection: input.modelSelection } : {}),
      },
      {
        canSend: () => !input.signal.aborted,
        timeoutMs: input.timeoutMs,
      },
    ),
    { signal: input.signal },
  );
  const translated = result.text.trim();
  if (translated.length === 0) {
    throw new Error("Translation model returned an empty response.");
  }
  return translated;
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

async function runT3PostProcessWithStructuredOutputRetry(input: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly instructionsT3: string;
  readonly instructionsT3Retry: string;
  readonly signal: AbortSignal;
}): Promise<string> {
  try {
    return await runT3PostProcess({
      environmentId: input.environmentId,
      text: input.text,
      instructionsT3: input.instructionsT3,
      signal: input.signal,
    });
  } catch (firstError) {
    if (input.signal.aborted || !isRetryableStructuredOutputError(firstError)) {
      throw firstError;
    }
    // Retry once on the same configured model with reinforced JSON-only output instructions.
    try {
      return await runT3PostProcess({
        environmentId: input.environmentId,
        text: input.text,
        instructionsT3: input.instructionsT3Retry,
        signal: input.signal,
      });
    } catch (retryError) {
      if (!input.signal.aborted && isRetryableStructuredOutputError(retryError)) {
        throw formatStructuredOutputFailure(retryError);
      }
      throw retryError;
    }
  }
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
  readonly direction: TranslationDirection;
  readonly instructionsDirect: string;
  readonly instructionsT3: string;
  readonly instructionsT3Retry: string;
  readonly environmentId: EnvironmentId | null;
  readonly settings: AutoTranslationSettings;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
  readonly priority: TranslationPriority;
  readonly leaseHeld?: boolean;
}

async function callOpenAiCompatibleTranslation(input: {
  readonly text: string;
  readonly instructionsDirect: string;
  readonly settings: AutoTranslationSettings;
  readonly signal: AbortSignal;
}): Promise<string> {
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
    signal: input.signal,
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
}

async function callTranslationLlm(input: CallTranslationLlmInput): Promise<string> {
  const selection = input.settings.agentModelSelection ?? null;
  const targetEnvironmentId =
    input.settings.backend === "t3" && input.environmentId !== null
      ? resolveTranslationTargetEnvironmentId(input.environmentId, selection)
      : input.environmentId;
  const executionMode =
    input.settings.backend === "t3" && targetEnvironmentId !== null
      ? resolveTranslationExecutionMode(targetEnvironmentId, selection)
      : "text-generation";
  const effectiveTimeoutMs =
    executionMode === "agent-session"
      ? Math.max(input.timeoutMs, AGENT_SESSION_TIMEOUT_FLOOR_MS)
      : input.timeoutMs;

  const { signal: effectiveSignal, cleanup } = createLinkedAbortController(
    input.signal,
    effectiveTimeoutMs,
  );
  const queueKey =
    input.settings.backend === "t3"
      ? `t3:${String(targetEnvironmentId ?? "none")}`
      : `openai:${input.settings.apiBaseUrl.trim()}`;

  try {
    return await runWithTranslationConcurrency(
      queueKey,
      input.priority,
      effectiveSignal,
      async () => {
        if (input.settings.backend === "t3") {
          if (targetEnvironmentId === null) {
            throw new Error("No active T3 environment connection available for translation.");
          }

          if (!selection || !selection.instanceId || !selection.model) {
            if (shouldUseDedicatedTranslationEndpoint(targetEnvironmentId)) {
              return await runT3DedicatedTranslate({
                environmentId: targetEnvironmentId,
                text: input.text,
                direction: input.direction,
                instructionsDirect: input.instructionsDirect,
                modelSelection: null,
                signal: effectiveSignal,
                timeoutMs: effectiveTimeoutMs,
              });
            }
            return await runT3PostProcessWithStructuredOutputRetry({
              environmentId: targetEnvironmentId,
              text: input.text,
              instructionsT3: input.instructionsT3,
              instructionsT3Retry: input.instructionsT3Retry,
              signal: effectiveSignal,
            });
          }

          if (executionMode === "agent-session") {
            return await runEphemeralAgentSessionTranslation({
              environmentId: targetEnvironmentId,
              text: input.text,
              instructionsDirect: input.instructionsDirect,
              selection,
              signal: effectiveSignal,
            });
          }

          const runWithSelectedModel = async () => {
            if (shouldUseDedicatedTranslationEndpoint(targetEnvironmentId)) {
              return await runT3DedicatedTranslate({
                environmentId: targetEnvironmentId,
                text: input.text,
                direction: input.direction,
                instructionsDirect: input.instructionsDirect,
                modelSelection: toContractModelSelection(selection),
                signal: effectiveSignal,
                timeoutMs: effectiveTimeoutMs,
              });
            }
            if (input.leaseHeld) {
              return await runT3PostProcessWithStructuredOutputRetry({
                environmentId: targetEnvironmentId,
                text: input.text,
                instructionsT3: input.instructionsT3,
                instructionsT3Retry: input.instructionsT3Retry,
                signal: effectiveSignal,
              });
            }
            const release = await acquirePinnedSelectionLease(
              targetEnvironmentId,
              toContractModelSelection(selection),
              effectiveSignal,
            );
            try {
              return await runT3PostProcessWithStructuredOutputRetry({
                environmentId: targetEnvironmentId,
                text: input.text,
                instructionsT3: input.instructionsT3,
                instructionsT3Retry: input.instructionsT3Retry,
                signal: effectiveSignal,
              });
            } finally {
              await release();
            }
          };

          try {
            return await runWithSelectedModel();
          } catch (error) {
            const message = extractErrorMessage(error);
            const canFallbackToAgentSession =
              !isTextGeneratorInstance(targetEnvironmentId, selection.instanceId) &&
              (TEXT_GENERATION_UNAVAILABLE_RE.test(message) ||
                message.includes("lacks permission to switch the translation model"));
            if (!canFallbackToAgentSession || effectiveSignal.aborted) {
              throw error;
            }
            return await runEphemeralAgentSessionTranslation({
              environmentId: targetEnvironmentId,
              text: input.text,
              instructionsDirect: input.instructionsDirect,
              selection,
              signal: effectiveSignal,
            });
          }
        }

        return await callOpenAiCompatibleTranslation({
          text: input.text,
          instructionsDirect: input.instructionsDirect,
          settings: input.settings,
          signal: effectiveSignal,
        });
      },
    );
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

async function translateChunkWithBlockSafety(input: {
  readonly chunk: PreparedTranslationChunk;
  readonly prefix: string;
  readonly translateText: (text: string) => Promise<string>;
}): Promise<string> {
  const translatedCore = await input.translateText(input.chunk.text);
  const blockTokens = input.chunk.blockTokens;
  if (!blockTokens || blockTokens.length === 0) {
    return `${input.chunk.leadingWhitespace ?? ""}${translatedCore}${input.chunk.trailingWhitespace ?? ""}`;
  }

  const restoredBlocks = restoreBlockPlaceholders(translatedCore, input.prefix, blockTokens);
  if (restoredBlocks.ok) {
    return `${input.chunk.leadingWhitespace ?? ""}${restoredBlocks.text}${input.chunk.trailingWhitespace ?? ""}`;
  }

  // Fallback when a model drops a verbatim block placeholder: translate each prose sub-segment
  // individually so fenced code blocks and verbatim lines are never lost.
  const subSegments = input.chunk.subSegments ?? [];
  const pieces = await Promise.all(
    subSegments.map(async (seg) => {
      if (seg.kind === "verbatim") {
        return seg.text;
      }
      const leadingWs = /^\s*/.exec(seg.text)?.[0] ?? "";
      const trailingWs = /\s*$/.exec(seg.text.slice(leadingWs.length))?.[0] ?? "";
      const trimmed = seg.text.slice(leadingWs.length, seg.text.length - trailingWs.length);
      if (trimmed.length === 0) return seg.text;
      const translatedPart = await input.translateText(trimmed);
      return `${leadingWs}${translatedPart}${trailingWs}`;
    }),
  );
  return pieces.join("");
}

async function translateMarkdownDocument(input: {
  readonly text: string;
  readonly direction: TranslationDirection;
  readonly environmentId: EnvironmentId;
  readonly settings: AutoTranslationSettings;
  readonly signal?: AbortSignal;
  readonly priority: TranslationPriority;
  readonly overallTimeoutMs: number;
  readonly chunkTimeoutMs: number;
  readonly enableChunking: boolean;
  readonly instructionsDirect: string;
  readonly instructionsT3: string;
  readonly instructionsT3Retry: string;
}): Promise<string> {
  const selection = input.settings.agentModelSelection ?? null;
  const targetEnvironmentId =
    input.settings.backend === "t3"
      ? resolveTranslationTargetEnvironmentId(input.environmentId, selection)
      : input.environmentId;
  const executionMode =
    input.settings.backend === "t3"
      ? resolveTranslationExecutionMode(targetEnvironmentId, selection)
      : "text-generation";
  const allowChunking = input.enableChunking && executionMode === "text-generation";

  const prepared = prepareMarkdownForTranslation(input.text, {
    direction: input.direction,
    enableChunking: allowChunking,
    targetChunkChars: DEFAULT_ASSISTANT_CHUNK_TARGET_CHARS,
    maxChunkChars: DEFAULT_ASSISTANT_CHUNK_MAX_CHARS,
  });

  if (prepared.translatableChunkCount === 0) {
    return input.text;
  }

  // Single-chunk fast path avoids extra AbortController wrapping and keeps short replies minimal.
  if (prepared.translatableChunkCount === 1) {
    const outputParts: Array<string> = [];
    for (const chunk of prepared.chunks) {
      if (chunk.kind === "verbatim") {
        outputParts.push(chunk.text);
        continue;
      }
      const translatedChunk = await translateChunkWithBlockSafety({
        chunk,
        prefix: prepared.tokens.prefix,
        translateText: (text) =>
          callTranslationLlm({
            text,
            direction: input.direction,
            instructionsDirect: input.instructionsDirect,
            instructionsT3: input.instructionsT3,
            instructionsT3Retry: input.instructionsT3Retry,
            environmentId: targetEnvironmentId,
            settings: input.settings,
            ...(input.signal !== undefined ? { signal: input.signal } : {}),
            timeoutMs: input.overallTimeoutMs,
            priority: input.priority,
          }),
      });
      outputParts.push(translatedChunk);
    }
    return restoreProtectedTokens(outputParts.join(""), prepared.tokens);
  }

  // Multi-chunk parallel path: hold one shared pinned-model lease across all chunks,
  // execute chunks concurrently with bounded concurrency, abort siblings on failure, and reassemble in order.
  const {
    controller: batchController,
    signal: batchSignal,
    cleanup,
  } = createLinkedAbortController(input.signal, input.overallTimeoutMs);

  let releaseBatchLease: (() => Promise<void>) | null = null;
  const shouldHoldBatchLease =
    input.settings.backend === "t3" &&
    executionMode === "text-generation" &&
    !shouldUseDedicatedTranslationEndpoint(targetEnvironmentId) &&
    selection !== null &&
    selection.instanceId.length > 0 &&
    selection.model.length > 0;

  try {
    if (shouldHoldBatchLease) {
      try {
        releaseBatchLease = await acquirePinnedSelectionLease(
          targetEnvironmentId,
          toContractModelSelection(selection),
          batchSignal,
        );
      } catch (leaseError) {
        // Fall through without a held lease so callTranslationLlm can run agent-session fallback if eligible.
        const message = extractErrorMessage(leaseError);
        const canFallback =
          !isTextGeneratorInstance(targetEnvironmentId, selection.instanceId) &&
          message.includes("lacks permission to switch the translation model");
        if (!canFallback) {
          throw leaseError;
        }
      }
    }

    const assembled: Array<string> = new Array(prepared.chunks.length);
    const chunkJobs: Array<Promise<void>> = [];

    for (let index = 0; index < prepared.chunks.length; index += 1) {
      const chunk = prepared.chunks[index]!;
      if (chunk.kind === "verbatim") {
        assembled[index] = chunk.text;
        continue;
      }

      const job = translateChunkWithBlockSafety({
        chunk,
        prefix: prepared.tokens.prefix,
        translateText: (text) =>
          callTranslationLlm({
            text,
            direction: input.direction,
            instructionsDirect: input.instructionsDirect,
            instructionsT3: input.instructionsT3,
            instructionsT3Retry: input.instructionsT3Retry,
            environmentId: targetEnvironmentId,
            settings: input.settings,
            signal: batchSignal,
            timeoutMs: input.chunkTimeoutMs,
            priority: input.priority,
            leaseHeld: releaseBatchLease !== null,
          }),
      })
        .then((translatedChunk) => {
          assembled[index] = translatedChunk;
        })
        .catch((error: unknown) => {
          if (!batchController.signal.aborted) {
            batchController.abort(error instanceof Error ? error : new Error(String(error)));
          }
          throw error;
        });

      chunkJobs.push(job);
    }

    await Promise.all(chunkJobs);
    return restoreProtectedTokens(assembled.join(""), prepared.tokens);
  } catch (error) {
    if (batchSignal.aborted && !input.signal?.aborted && batchSignal.reason instanceof Error) {
      throw batchSignal.reason;
    }
    throw error;
  } finally {
    if (releaseBatchLease !== null) {
      await releaseBatchLease();
    }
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

  const translatedBody = await translateMarkdownDocument({
    text: body,
    direction: "zh-to-en",
    environmentId: input.environmentId,
    settings,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    priority: "high",
    overallTimeoutMs: OUTGOING_TRANSLATION_TIMEOUT_MS,
    chunkTimeoutMs: OUTGOING_TRANSLATION_TIMEOUT_MS,
    enableChunking: false,
    instructionsDirect: buildOutgoingTranslationInstructions("direct"),
    instructionsT3: buildOutgoingTranslationInstructions("t3-post-process"),
    instructionsT3Retry: buildOutgoingTranslationInstructions("t3-post-process", {
      reinforceJsonOutput: true,
    }),
  });

  const final = `${prefix}${translatedBody}`;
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

  const final = await translateMarkdownDocument({
    text: input.text,
    direction: "en-to-zh",
    environmentId: input.environmentId,
    settings,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    priority: "normal",
    overallTimeoutMs: ASSISTANT_TRANSLATION_TIMEOUT_MS,
    chunkTimeoutMs: ASSISTANT_CHUNK_TIMEOUT_MS,
    enableChunking: true,
    instructionsDirect: buildAssistantTranslationInstructions("direct"),
    instructionsT3: buildAssistantTranslationInstructions("t3-post-process"),
    instructionsT3Retry: buildAssistantTranslationInstructions("t3-post-process", {
      reinforceJsonOutput: true,
    }),
  });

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
    direction: "zh-to-en",
    instructionsDirect: buildOutgoingTranslationInstructions("direct"),
    instructionsT3: buildOutgoingTranslationInstructions("t3-post-process"),
    instructionsT3Retry: buildOutgoingTranslationInstructions("t3-post-process", {
      reinforceJsonOutput: true,
    }),
    environmentId: input.environmentId,
    settings: input.settings,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    timeoutMs: OUTGOING_TRANSLATION_TIMEOUT_MS,
    priority: "high",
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
