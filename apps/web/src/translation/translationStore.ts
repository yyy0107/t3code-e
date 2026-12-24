import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createMemoryStorage, resolveStorage } from "../lib/storage";

export const TRANSLATION_STORE_STORAGE_KEY = "t3code.autoTranslationCache.v1";
export const MAX_PERSISTED_TRANSLATION_ENTRIES = 300;

export interface AssistantTranslationEntry {
  readonly sourceText: string;
  readonly translatedText: string;
  readonly status: "translating" | "done" | "error";
  readonly error?: string | undefined;
  readonly updatedAt: number;
}

export interface UserTranslationEntry {
  readonly originalText: string;
  readonly translatedText: string;
  readonly updatedAt: number;
}

export interface TranslationStoreState {
  assistantById: Record<string, AssistantTranslationEntry>;
  userById: Record<string, UserTranslationEntry>;
  showAlternateById: Record<string, boolean>;
  startAssistantTranslation: (messageId: string, sourceText: string) => void;
  finishAssistantTranslation: (
    messageId: string,
    sourceText: string,
    translatedText: string,
  ) => void;
  failAssistantTranslation: (messageId: string, sourceText: string, error: string) => void;
  clearAssistantTranslation: (messageId: string) => void;
  recordUserTranslation: (messageId: string, originalText: string, translatedText: string) => void;
  removeUserTranslation: (messageId: string) => void;
  toggleMessageAlternateView: (messageId: string) => void;
  clearAllTranslations: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pruneEntriesByUpdatedAt<T extends { readonly updatedAt: number }>(
  entries: Record<string, T>,
  maxEntries: number,
): Record<string, T> {
  const pairs = Object.entries(entries);
  if (pairs.length <= maxEntries) {
    return entries;
  }
  // Reverse first so same-millisecond ties retain the most recently written entries.
  pairs.reverse().sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(pairs.slice(0, maxEntries));
}

function withRecencyEntry<T>(entries: Record<string, T>, key: string, entry: T): Record<string, T> {
  if (!(key in entries)) {
    return { ...entries, [key]: entry };
  }
  const { [key]: _previous, ...rest } = entries;
  return { ...rest, [key]: entry };
}

function selectPersistableAssistantEntries(
  entries: Record<string, AssistantTranslationEntry>,
): Record<string, AssistantTranslationEntry> {
  const doneEntries: Record<string, AssistantTranslationEntry> = {};
  for (const [id, entry] of Object.entries(entries)) {
    if (entry.status === "done") {
      doneEntries[id] = entry;
    }
  }
  return pruneEntriesByUpdatedAt(doneEntries, MAX_PERSISTED_TRANSLATION_ENTRIES);
}

function sanitizePersistedAssistantEntries(
  value: unknown,
): Record<string, AssistantTranslationEntry> {
  if (!isRecord(value)) return {};
  const result: Record<string, AssistantTranslationEntry> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (
      isRecord(raw) &&
      raw.status === "done" &&
      typeof raw.sourceText === "string" &&
      typeof raw.translatedText === "string" &&
      typeof raw.updatedAt === "number" &&
      Number.isFinite(raw.updatedAt)
    ) {
      result[id] = {
        sourceText: raw.sourceText,
        translatedText: raw.translatedText,
        status: "done",
        updatedAt: raw.updatedAt,
      };
    }
  }
  return pruneEntriesByUpdatedAt(result, MAX_PERSISTED_TRANSLATION_ENTRIES);
}

function sanitizePersistedUserEntries(value: unknown): Record<string, UserTranslationEntry> {
  if (!isRecord(value)) return {};
  const result: Record<string, UserTranslationEntry> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (
      isRecord(raw) &&
      typeof raw.originalText === "string" &&
      typeof raw.translatedText === "string" &&
      typeof raw.updatedAt === "number" &&
      Number.isFinite(raw.updatedAt)
    ) {
      result[id] = {
        originalText: raw.originalText,
        translatedText: raw.translatedText,
        updatedAt: raw.updatedAt,
      };
    }
  }
  return pruneEntriesByUpdatedAt(result, MAX_PERSISTED_TRANSLATION_ENTRIES);
}

export const useTranslationStore = create<TranslationStoreState>()(
  persist(
    (set) => ({
      assistantById: {},
      userById: {},
      showAlternateById: {},
      startAssistantTranslation: (messageId, sourceText) =>
        set((state) => {
          const existing = state.assistantById[messageId];
          if (existing?.status === "translating" && existing.sourceText === sourceText) {
            return state;
          }
          return {
            assistantById: withRecencyEntry(state.assistantById, messageId, {
              sourceText,
              translatedText: "",
              status: "translating",
              updatedAt: Date.now(),
            }),
          };
        }),
      finishAssistantTranslation: (messageId, sourceText, translatedText) =>
        set((state) => {
          const existing = state.assistantById[messageId];
          if (existing && existing.sourceText !== sourceText) {
            return state;
          }
          return {
            assistantById: pruneEntriesByUpdatedAt(
              withRecencyEntry(state.assistantById, messageId, {
                sourceText,
                translatedText,
                status: "done",
                updatedAt: Date.now(),
              }),
              MAX_PERSISTED_TRANSLATION_ENTRIES,
            ),
          };
        }),
      failAssistantTranslation: (messageId, sourceText, error) =>
        set((state) => {
          const existing = state.assistantById[messageId];
          if (existing && existing.sourceText !== sourceText) {
            return state;
          }
          return {
            assistantById: withRecencyEntry(state.assistantById, messageId, {
              sourceText,
              translatedText: "",
              status: "error",
              error,
              updatedAt: Date.now(),
            }),
          };
        }),
      clearAssistantTranslation: (messageId) =>
        set((state) => {
          if (!(messageId in state.assistantById)) {
            return state;
          }
          const { [messageId]: _removed, ...assistantById } = state.assistantById;
          if (messageId in state.showAlternateById && !(messageId in state.userById)) {
            const { [messageId]: _removedToggle, ...showAlternateById } = state.showAlternateById;
            return { assistantById, showAlternateById };
          }
          return { assistantById };
        }),
      recordUserTranslation: (messageId, originalText, translatedText) =>
        set((state) => ({
          userById: pruneEntriesByUpdatedAt(
            withRecencyEntry(state.userById, messageId, {
              originalText,
              translatedText,
              updatedAt: Date.now(),
            }),
            MAX_PERSISTED_TRANSLATION_ENTRIES,
          ),
        })),
      removeUserTranslation: (messageId) =>
        set((state) => {
          if (!(messageId in state.userById)) {
            return state;
          }
          const { [messageId]: _removed, ...userById } = state.userById;
          if (messageId in state.showAlternateById && !(messageId in state.assistantById)) {
            const { [messageId]: _removedToggle, ...showAlternateById } = state.showAlternateById;
            return { userById, showAlternateById };
          }
          return { userById };
        }),
      toggleMessageAlternateView: (messageId) =>
        set((state) => {
          if (state.showAlternateById[messageId]) {
            const { [messageId]: _removed, ...showAlternateById } = state.showAlternateById;
            return { showAlternateById };
          }
          return {
            showAlternateById: {
              ...state.showAlternateById,
              [messageId]: true,
            },
          };
        }),
      clearAllTranslations: () =>
        set({
          assistantById: {},
          userById: {},
          showAlternateById: {},
        }),
    }),
    {
      name: TRANSLATION_STORE_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => {
        try {
          return resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined);
        } catch {
          return createMemoryStorage();
        }
      }),
      partialize: (state) => ({
        assistantById: selectPersistableAssistantEntries(state.assistantById),
        userById: pruneEntriesByUpdatedAt(state.userById, MAX_PERSISTED_TRANSLATION_ENTRIES),
      }),
      merge: (persistedState, currentState) => {
        const persisted = isRecord(persistedState) ? persistedState : undefined;
        return {
          ...currentState,
          assistantById: sanitizePersistedAssistantEntries(persisted?.assistantById),
          userById: sanitizePersistedUserEntries(persisted?.userById),
        };
      },
    },
  ),
);
