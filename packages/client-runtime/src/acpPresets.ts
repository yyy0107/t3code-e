import { isDirectAcpCommand } from "@t3tools/contracts/acpRegistry";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { msg } from "gt-i18n";
import { commandArgumentsEqual } from "./argumentRows.ts";
import type { NewProviderDraft, NewProviderOption } from "./newProvider.ts";
import { configuredCommandArgs, readProviderConfigString } from "./providerSettingsForm.ts";

const presets = [
  {
    kind: "local",
    key: "acp-local-hermes",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
    label: "Hermes Agent",
    commandPath: "hermes",
    commandArgs: ["acp"],
  },
  {
    kind: "local",
    key: "acp-local-gemini",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
    label: "Gemini CLI",
    commandPath: "gemini",
    commandArgs: ["--acp", "--approval-mode", "default"],
  },
  {
    kind: "registry",
    key: "acp-registry-devin",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
    label: "Devin",
    agentId: "devin",
  },
] as const;
export type AcpPreset = (typeof presets)[number];

export const acpPresetOptions: readonly NewProviderOption[] = presets.map((preset) => ({
  key: preset.key,
  label: preset.label,
  driverKind: ProviderDriverKind.make("acpRegistry"),
  preset,
  ...(preset.kind === "registry"
    ? { searches: true as const, note: msg("Find Devin in the ACP Registry") }
    : { note: [preset.commandPath, ...preset.commandArgs].join(" ") }),
}));

export const filterAcpPresets = (query: string, options = acpPresetOptions) => {
  const term = query.trim().toLowerCase();
  return options.filter(
    ({ preset }) =>
      preset &&
      (preset.label.toLowerCase().includes(term) ||
        (preset.kind === "local" && preset.commandPath.includes(term))),
  );
};

export function localAcpPresetDraft(key: string): NewProviderDraft {
  const preset = presets.find((candidate) => candidate.key === key);
  if (!preset || preset.kind !== "local") throw new Error("Unknown local ACP preset");
  return {
    driver: ProviderDriverKind.make("acpRegistry"),
    label: preset.label,
    accentColor: "",
    instanceIdOverride: null,
    config: {
      source: "local",
      commandPath: preset.commandPath,
      commandArgs: [...preset.commandArgs],
    },
  };
}

export function acpPresetStatus(key: string, config: unknown) {
  const preset = presets.find((candidate) => candidate.key === key);
  if (preset?.kind !== "local") return null;
  const command = readProviderConfigString(config, "commandPath");
  const args = configuredCommandArgs(config);
  const edited = command !== preset.commandPath || !commandArgumentsEqual(args, preset.commandArgs);
  return {
    edited,
    valid:
      readProviderConfigString(config, "source") === "local" && isDirectAcpCommand(command, args),
    note: edited
      ? msg("This command was edited. Review it as a custom command.")
      : msg("Review the command and arguments on each selected environment before saving."),
  };
}
