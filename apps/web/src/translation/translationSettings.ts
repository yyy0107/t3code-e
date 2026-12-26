import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";

export const AUTO_TRANSLATION_SETTINGS_STORAGE_KEY = "t3code.autoTranslationSettings.v1";

export const AutoTranslationBackendSchema = Schema.Literals(["t3", "openai-compatible"]);
export type AutoTranslationBackend = typeof AutoTranslationBackendSchema.Type;

export const AutoTranslationModelOptionSchema = Schema.Struct({
  id: Schema.String,
  value: Schema.Union([Schema.String, Schema.Boolean]),
});

export const AutoTranslationModelSelectionSchema = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(AutoTranslationModelOptionSchema)),
});
export type AutoTranslationModelSelection = typeof AutoTranslationModelSelectionSchema.Type;

export const AutoTranslationSettingsSchema = Schema.Struct({
  enabled: Schema.Boolean,
  backend: AutoTranslationBackendSchema,
  agentModelSelection: Schema.optional(Schema.NullOr(AutoTranslationModelSelectionSchema)),
  apiBaseUrl: Schema.String,
  apiKey: Schema.String,
  model: Schema.String,
});
export type AutoTranslationSettings = typeof AutoTranslationSettingsSchema.Type;

export const DEFAULT_AUTO_TRANSLATION_SETTINGS: AutoTranslationSettings = {
  enabled: false,
  backend: "t3",
  agentModelSelection: null,
  apiBaseUrl: "",
  apiKey: "",
  model: "",
};

type AutoTranslationSettingsUpdater =
  | AutoTranslationSettings
  | ((current: AutoTranslationSettings) => AutoTranslationSettings);

export function isAutoTranslationSettingsDefault(settings: AutoTranslationSettings): boolean {
  return (
    settings.enabled === DEFAULT_AUTO_TRANSLATION_SETTINGS.enabled &&
    settings.backend === DEFAULT_AUTO_TRANSLATION_SETTINGS.backend &&
    (settings.agentModelSelection ?? null) === null &&
    settings.apiBaseUrl === DEFAULT_AUTO_TRANSLATION_SETTINGS.apiBaseUrl &&
    settings.apiKey === DEFAULT_AUTO_TRANSLATION_SETTINGS.apiKey &&
    settings.model === DEFAULT_AUTO_TRANSLATION_SETTINGS.model
  );
}

export function readAutoTranslationSettings(): AutoTranslationSettings {
  return readLocalStorageValue(
    AUTO_TRANSLATION_SETTINGS_STORAGE_KEY,
    DEFAULT_AUTO_TRANSLATION_SETTINGS,
    AutoTranslationSettingsSchema,
  );
}

export function writeAutoTranslationSettings(value: AutoTranslationSettingsUpdater): void {
  writeLocalStorageValue(
    AUTO_TRANSLATION_SETTINGS_STORAGE_KEY,
    value,
    DEFAULT_AUTO_TRANSLATION_SETTINGS,
    AutoTranslationSettingsSchema,
  );
}

export function resetAutoTranslationSettings(): void {
  writeAutoTranslationSettings(DEFAULT_AUTO_TRANSLATION_SETTINGS);
}

export function useAutoTranslationSettings(): [
  AutoTranslationSettings,
  (value: AutoTranslationSettingsUpdater) => void,
] {
  return useLocalStorage(
    AUTO_TRANSLATION_SETTINGS_STORAGE_KEY,
    DEFAULT_AUTO_TRANSLATION_SETTINGS,
    AutoTranslationSettingsSchema,
  );
}
