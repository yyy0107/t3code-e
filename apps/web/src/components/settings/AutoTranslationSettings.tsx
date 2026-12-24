import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getAppModelOptionsForInstance, resolveAppModelSelectionState } from "../../modelSelection";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useTextGenerationTargets } from "../../textGenerators";
import {
  resolveTranslationExecutionMode,
  testTranslationConnection,
  toContractModelSelection,
} from "~/translation/translationClient";
import {
  DEFAULT_AUTO_TRANSLATION_SETTINGS,
  isAutoTranslationSettingsDefault,
  resetAutoTranslationSettings,
  useAutoTranslationSettings,
  type AutoTranslationBackend,
  type AutoTranslationModelSelection,
  type AutoTranslationSettings as AutoTranslationSettingsValue,
} from "~/translation/translationSettings";
import { useTranslationStore } from "~/translation/translationStore";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SecretInput } from "./SecretInput";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type TranslationConnectionTestResult =
  | { readonly ok: true; readonly sampleOutput: string }
  | { readonly ok: false; readonly error: string | null };

function runTranslationConnectionTest(input: {
  readonly environmentId: EnvironmentId | null;
  readonly settings: AutoTranslationSettingsValue;
}): Promise<TranslationConnectionTestResult> {
  return testTranslationConnection(input).then(
    ({ sampleOutput }) => ({ ok: true as const, sampleOutput }),
    (error: unknown) => ({ ok: false as const, error: thrownErrorMessage(error) }),
  );
}

function toStoredModelSelection(selection: ModelSelection): AutoTranslationModelSelection {
  return {
    instanceId: selection.instanceId,
    model: selection.model,
    ...(selection.options && selection.options.length > 0
      ? {
          options: selection.options.map((option) => ({
            id: option.id,
            value: option.value,
          })),
        }
      : {}),
  };
}

function ConfiguredAgentModelRow({
  environmentId,
  pinnedSelection,
  onSelectModel,
  onResetModel,
}: {
  readonly environmentId: EnvironmentId;
  readonly pinnedSelection: AutoTranslationModelSelection | null;
  readonly onSelectModel: (next: AutoTranslationModelSelection) => void;
  readonly onResetModel: () => void;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const environmentSettings = useEnvironmentSettings(environmentId);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const serverProviders = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const pinnedContractSelection = pinnedSelection
    ? toContractModelSelection(pinnedSelection)
    : null;
  const targets = useTextGenerationTargets({
    environmentId,
    settings: environmentSettings,
    // Keep every configured agent (including Antigravity / Google and Grok) selectable here.
    providers: serverProviders,
    projectId: null,
    selections: [
      pinnedContractSelection,
      environmentSettings.speechPostProcessingModelSelection,
      environmentSettings.textGenerationModelSelection,
    ],
  });
  const textGenerationProviders = targets.providers.filter(
    (provider) => provider.supportsTextGeneration !== false,
  );
  const fallbackSelection = resolveAppModelSelectionState(
    {
      ...environmentSettings,
      textGenerationModelSelection: resolveSpeechPostProcessingModelSelection(
        environmentSettings,
        textGenerationProviders,
      ),
    },
    textGenerationProviders,
    targets.entries,
  );
  const activeSelection = pinnedContractSelection ?? fallbackSelection;
  const instanceEntries = targets.entries;
  const hasAnyProvider = instanceEntries.some((entry) => entry.enabled && entry.isAvailable);
  const activeEntry =
    instanceEntries.find((entry) => entry.instanceId === activeSelection.instanceId) ??
    instanceEntries.find((entry) => entry.enabled && entry.isAvailable);
  const displayedSelection =
    activeEntry && activeEntry.instanceId !== activeSelection.instanceId && !pinnedContractSelection
      ? createModelSelection(activeEntry.instanceId, activeEntry.models[0]?.slug ?? "", [])
      : activeSelection;
  const modelOptionsByInstance = new Map(
    instanceEntries.map((entry) => [
      entry.instanceId,
      getAppModelOptionsForInstance(
        environmentSettings,
        entry,
        entry.instanceId === displayedSelection.instanceId ? displayedSelection.model : null,
      ),
    ]),
  );
  const modelLabel =
    activeEntry?.models.find((model) => model.slug === displayedSelection.model)?.name ??
    displayedSelection.model;
  const resolvedModelLabel =
    activeEntry && displayedSelection.model.length > 0
      ? `${activeEntry.displayName} · ${modelLabel}`
      : null;
  const executionMode = resolveTranslationExecutionMode(environmentId, pinnedSelection);

  const description = pinnedSelection
    ? resolvedModelLabel !== null
      ? executionMode === "agent-session"
        ? gt`Pinned to ${{ model: resolvedModelLabel }}. Runs via a temporary background agent session (automatically deleted after translation).`
        : gt`Pinned to ${{ model: resolvedModelLabel }}. Runs via T3's lightweight text generation service.`
      : gt`Uses the pinned agent model for translation.`
    : resolvedModelLabel !== null
      ? gt`Following T3 default (currently ${{ model: resolvedModelLabel }}). Pick any configured agent model (including Google / Antigravity, Codex, Claude, Pi, Grok, or Text Generators) to use a specific model.`
      : gt`Pick any configured agent or text generator model in this environment for translation.`;

  return (
    <SettingsRow
      {...setting("auto-translation-model")}
      devicePreference
      description={description}
      resetAction={
        pinnedSelection !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset translation agent model to T3 default`}
            onClick={onResetModel}
          />
        ) : null
      }
      control={
        !hasAnyProvider || !activeEntry ? (
          <span className="text-sm text-muted-foreground">
            <T>No configured agents or models available.</T>
          </span>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={displayedSelection.instanceId}
              model={displayedSelection.model}
              lockedProvider={null}
              instanceEntries={instanceEntries}
              modelOptionsByInstance={modelOptionsByInstance}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onInstanceModelChange={(instanceId, model) =>
                onSelectModel(
                  toStoredModelSelection(pickModelSelection(displayedSelection, instanceId, model)),
                )
              }
            />
            <TraitsPicker
              provider={activeEntry.driverKind}
              models={activeEntry.models}
              model={displayedSelection.model}
              modelOptions={displayedSelection.options ?? []}
              allowPromptInjectedEffort={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                onSelectModel(
                  toStoredModelSelection(
                    createModelSelection(
                      displayedSelection.instanceId,
                      displayedSelection.model,
                      options,
                    ),
                  ),
                )
              }
            />
          </div>
        )
      }
    />
  );
}

function isAutoTranslationBackend(value: unknown): value is AutoTranslationBackend {
  return value === "t3" || value === "openai-compatible";
}

export function AutoTranslationSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const [settings, setSettings] = useAutoTranslationSettings();
  const scope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = scope?.environment?.environmentId ?? primaryEnvironmentId;
  const [testing, setTesting] = useState(false);

  const handleTestConnection = async () => {
    if (testing) return;
    setTesting(true);
    const result = await runTranslationConnectionTest({
      environmentId,
      settings,
    });
    setTesting(false);
    if (result.ok) {
      toastManager.add({
        type: "success",
        title: gt`Translation test succeeded`,
        description: result.sampleOutput,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Translation test failed`,
        description: result.error ?? gt`Unknown error`,
      });
    }
  };

  const handleClearCache = () => {
    useTranslationStore.getState().clearAllTranslations();
    toastManager.add({
      type: "success",
      title: gt`Translation cache cleared`,
    });
  };

  return (
    <SettingsSection {...setting("auto-translation")}>
      <SettingsRow
        {...setting("auto-translation-enabled")}
        devicePreference
        description={gt`Translate outgoing Chinese prompts to English before sending, and translate completed main assistant replies from English back to Chinese. Each message can be toggled between original and translated text.`}
        resetAction={
          !isAutoTranslationSettingsDefault(settings) ? (
            <SettingResetButton
              ariaLabel={gt`Reset auto-translation settings to default`}
              onClick={() => resetAutoTranslationSettings()}
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.enabled}
            onCheckedChange={(checked) =>
              setSettings((current) => ({ ...current, enabled: Boolean(checked) }))
            }
            aria-label={gt`Auto-translate messages (Chinese ↔ English)`}
          />
        }
      />

      <SettingsRow
        {...setting("auto-translation-backend")}
        devicePreference
        description={
          settings.backend === "t3"
            ? gt`Uses an agent or model already configured in T3 (including Google / Antigravity, Codex, Claude, Pi, Grok, and Text Generators).`
            : gt`Sends translation requests directly from this browser to an OpenAI-compatible chat completions endpoint.`
        }
        resetAction={
          settings.backend !== DEFAULT_AUTO_TRANSLATION_SETTINGS.backend ? (
            <SettingResetButton
              ariaLabel={gt`Reset translation backend to default`}
              onClick={() =>
                setSettings((current) => ({
                  ...current,
                  backend: DEFAULT_AUTO_TRANSLATION_SETTINGS.backend,
                }))
              }
            />
          ) : null
        }
        control={
          <Select
            value={settings.backend}
            onValueChange={(value) => {
              if (isAutoTranslationBackend(value)) {
                setSettings((current) => ({ ...current, backend: value }));
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-auto min-w-0"
              aria-label={gt`Translation backend`}
            >
              <SelectValue>
                {settings.backend === "t3"
                  ? gt`Configured T3 agent / model`
                  : gt`OpenAI-compatible API`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="t3">
                <T>Configured T3 agent / model</T>
              </SelectItem>
              <SelectItem value="openai-compatible">
                <T>OpenAI-compatible API</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      {settings.backend === "t3" ? (
        environmentId !== null ? (
          <ConfiguredAgentModelRow
            environmentId={environmentId}
            pinnedSelection={settings.agentModelSelection ?? null}
            onSelectModel={(next) =>
              setSettings((current) => ({ ...current, agentModelSelection: next }))
            }
            onResetModel={() =>
              setSettings((current) => ({ ...current, agentModelSelection: null }))
            }
          />
        ) : (
          <SettingsRow
            {...setting("auto-translation-model")}
            devicePreference
            description={gt`Connect an environment to choose a specific agent or Google model for translation.`}
            control={
              <span className="text-sm text-muted-foreground">
                <T>Connect an environment first.</T>
              </span>
            }
          />
        )
      ) : null}

      {settings.backend === "openai-compatible" ? (
        <>
          <SettingsRow
            devicePreference
            title={gt`API Base URL`}
            description={gt`Base URL for an OpenAI-compatible API endpoint (for example, ending in /v1, or Google Gemini's /v1beta/openai endpoint).`}
            resetAction={
              settings.apiBaseUrl !== DEFAULT_AUTO_TRANSLATION_SETTINGS.apiBaseUrl ? (
                <SettingResetButton
                  ariaLabel={gt`Reset translation API base URL to default`}
                  onClick={() =>
                    setSettings((current) => ({
                      ...current,
                      apiBaseUrl: DEFAULT_AUTO_TRANSLATION_SETTINGS.apiBaseUrl,
                    }))
                  }
                />
              ) : null
            }
            control={
              <div className="w-full min-w-0 @min-[32rem]/settings-row:w-64">
                <DraftInput
                  size="sm"
                  dir="ltr"
                  aria-label={gt`API Base URL`}
                  value={settings.apiBaseUrl}
                  placeholder="https://api.openai.com/v1"
                  onCommit={(next) =>
                    setSettings((current) => ({ ...current, apiBaseUrl: next.trim() }))
                  }
                />
              </div>
            }
          />

          <SettingsRow
            devicePreference
            title={gt`API Key`}
            description={gt`Optional bearer token stored locally in this browser for translation requests.`}
            resetAction={
              settings.apiKey !== DEFAULT_AUTO_TRANSLATION_SETTINGS.apiKey ? (
                <SettingResetButton
                  ariaLabel={gt`Clear translation API key`}
                  onClick={() =>
                    setSettings((current) => ({
                      ...current,
                      apiKey: DEFAULT_AUTO_TRANSLATION_SETTINGS.apiKey,
                    }))
                  }
                />
              ) : null
            }
            control={
              <div className="w-full min-w-0 @min-[32rem]/settings-row:w-64">
                <SecretInput
                  size="sm"
                  dir="ltr"
                  aria-label={gt`API Key`}
                  value={settings.apiKey}
                  configured={settings.apiKey.trim().length > 0}
                  placeholder="sk-..."
                  onCommit={(next) =>
                    setSettings((current) => ({ ...current, apiKey: next.trim() }))
                  }
                />
              </div>
            }
          />

          <SettingsRow
            devicePreference
            title={gt`Model`}
            description={gt`Model identifier passed to the chat completions endpoint.`}
            resetAction={
              settings.model !== DEFAULT_AUTO_TRANSLATION_SETTINGS.model ? (
                <SettingResetButton
                  ariaLabel={gt`Reset translation model to default`}
                  onClick={() =>
                    setSettings((current) => ({
                      ...current,
                      model: DEFAULT_AUTO_TRANSLATION_SETTINGS.model,
                    }))
                  }
                />
              ) : null
            }
            control={
              <div className="w-full min-w-0 @min-[32rem]/settings-row:w-64">
                <DraftInput
                  size="sm"
                  dir="ltr"
                  aria-label={gt`Model`}
                  value={settings.model}
                  placeholder="gpt-4o-mini"
                  onCommit={(next) =>
                    setSettings((current) => ({ ...current, model: next.trim() }))
                  }
                />
              </div>
            }
          />
        </>
      ) : null}

      <SettingsRow
        devicePreference
        title={gt`Test and cache`}
        description={gt`Run a sample Chinese-to-English translation check or clear locally cached translations on this device.`}
        control={
          <div className="flex flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
            <Button
              size="xs"
              variant="outline"
              disabled={testing}
              onClick={() => void handleTestConnection()}
            >
              {testing ? <Spinner size="xs" aria-hidden /> : null}
              <T>Test translation</T>
            </Button>
            <Button size="xs" variant="outline" onClick={handleClearCache}>
              <T>Clear translation cache</T>
            </Button>
          </div>
        }
      />
    </SettingsSection>
  );
}
