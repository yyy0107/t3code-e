import {
  isDefaultSidebarSectionOrder,
  moveSidebarSectionOrder,
  normalizeSidebarSectionOrder,
  resolveSidebarLayoutMode,
  SIDEBAR_LAYOUT_MODE_LABELS,
  SIDEBAR_LAYOUT_MODES,
  SIDEBAR_SECTION_LABELS,
  sidebarLayoutModePatch,
} from "@t3tools/client-runtime/state/thread-list";
import { backgroundCompactionDescription } from "@t3tools/client-runtime/contract-labels";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerSettingsPatch, SidebarSectionId } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ChoiceRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";

interface LabsEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly config: EnvironmentServerConfig;
}

type MachineBetaSetting =
  | "fastWorktreeCheckout"
  | "deleteOldToolCalls"
  | "threadGroupsEnabled"
  | "backgroundCompactionEnabled";

const updateSettings = (environmentId: EnvironmentId, patch: ServerSettingsPatch) =>
  runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
    environmentId,
    input: { patch },
  });

function useConnectedEnvironments(): ReadonlyArray<LabsEnvironment> {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const environments: LabsEnvironment[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected" || presentation.serverConfig === null) {
      continue;
    }
    environments.push({
      environmentId,
      label: presentation.entry.target.label,
      config: presentation.serverConfig,
    });
  }
  return environments;
}

const SIDEBAR_SECTION_ICONS: Readonly<Record<SidebarSectionId, string>> = {
  pinned: "pin",
  projects: "folder",
  recent: "clock",
};

function SectionOrderActionButton(props: {
  readonly icon: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      layout={{ width: 32, height: 32, justifyContent: "center", alignItems: "center" }}
      style={{
        background: theme.screen,
        cornerRadius: 16,
        opacity: props.disabled ? 0.35 : 1,
      }}
    >
      <Icon name={props.icon} size={14} color={theme.foreground} />
    </Pressable>
  );
}

/** apps/mobile's Labs page: per-machine betas, each machine's own setting deciding. */
export function LabsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const preferencesLoaded = useAtomValue(preferencesLoadedAtom);
  const noticeDismissed = useAtomValue(preferencesAtom, (prefs) => prefs.labsWarningAccepted);
  const groupTint = useAtomValue(preferencesAtom, (prefs) => prefs.sidebarThreadGroupTint);
  const sidebarLayoutMode = useAtomValue(preferencesAtom, (prefs) =>
    resolveSidebarLayoutMode(prefs),
  );
  const sidebarSectionOrder = useAtomValue(preferencesAtom, (prefs) =>
    normalizeSidebarSectionOrder(prefs.sidebarSectionOrder),
  );
  const isDefaultSectionOrder = useAtomValue(preferencesAtom, (prefs) =>
    isDefaultSidebarSectionOrder(prefs.sidebarSectionOrder),
  );
  const foldBackgroundUpdates = useAtomValue(
    preferencesAtom,
    (prefs) => prefs.foldBackgroundUpdates,
  );
  const environments = useConnectedEnvironments();
  const threadGroups = environments.filter(
    (entry) => entry.config.environment.capabilities.threadGroups,
  );
  const fastCheckout = environments.filter(
    (entry) => entry.config.environment.capabilities.fastWorktreeCheckout === true,
  );
  const oldToolCalls = environments.filter(
    (entry) => entry.config.environment.capabilities.deleteOldToolCalls === true,
  );
  return (
    <SettingsPage>
      {preferencesLoaded && !noticeDismissed ? <LabsNotice key="labs-notice" /> : null}
      <GroupedSection
        key="sidebar-layout"
        title={m(msg("Sidebar layout"))}
        footer={m(
          msg(
            "Choose how the sidebar groups threads: Timeline, project folders, or reorderable Pinned, Projects & Recent sections (where Recent holds threads without a project).",
          ),
        )}
      >
        {SIDEBAR_LAYOUT_MODES.map((mode) => (
          <ChoiceRow
            key={mode}
            icon={
              mode === "timeline"
                ? "list.bullet"
                : mode === "projects"
                  ? "folder"
                  : "square.grid.2x2"
            }
            title={m(SIDEBAR_LAYOUT_MODE_LABELS[mode])}
            selected={sidebarLayoutMode === mode}
            onPress={() => void savePreferences(sidebarLayoutModePatch(mode))}
          />
        ))}
      </GroupedSection>
      {sidebarLayoutMode === "sections" ? (
        <GroupedSection
          key="sidebar-section-order"
          title={m(msg("Section order"))}
          footer={m(
            msg(
              "Choose the order of Pinned, Projects, and Recent. You can also long-press a section header in the thread list to move it.",
            ),
          )}
        >
          {sidebarSectionOrder.map((sectionId, index) => (
            <View
              key={sectionId}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                minHeight: 50,
                paddingLeft: 18,
                paddingRight: 14,
                paddingTop: 8,
                paddingBottom: 8,
              }}
            >
              <Icon name={SIDEBAR_SECTION_ICONS[sectionId]} size={18} color={theme.iconMuted} />
              <Text
                fontSize={16}
                color={theme.foreground}
                numberOfLines={1}
                iosRenderer="core-text"
                layout={{ flex: 1 }}
              >
                {m(SIDEBAR_SECTION_LABELS[sectionId])}
              </Text>
              <SectionOrderActionButton
                icon="arrow.up"
                disabled={index === 0}
                onPress={() =>
                  void savePreferences({
                    sidebarSectionOrder: [
                      ...moveSidebarSectionOrder(sidebarSectionOrder, sectionId, "up"),
                    ],
                  })
                }
              />
              <SectionOrderActionButton
                icon="arrow.down"
                disabled={index === sidebarSectionOrder.length - 1}
                onPress={() =>
                  void savePreferences({
                    sidebarSectionOrder: [
                      ...moveSidebarSectionOrder(sidebarSectionOrder, sectionId, "down"),
                    ],
                  })
                }
              />
            </View>
          ))}
        </GroupedSection>
      ) : null}
      {sidebarLayoutMode === "sections" && !isDefaultSectionOrder ? (
        <Button
          key="reset-section-order"
          label={m(msg("Reset section order"))}
          tone="secondary"
          onPress={() => void savePreferences({ sidebarSectionOrder: [] })}
        />
      ) : null}
      <GroupedSection key="sidebar" title={m(msg("Sidebar"))}>
        <ToggleRow
          title={m(msg("Group color background"))}
          value={groupTint}
          onChange={(value) => void savePreferences({ sidebarThreadGroupTint: value })}
        />
      </GroupedSection>
      <GroupedSection
        key="chat"
        title={m(msg("Chat"))}
        footer={m(
          msg(
            "Fold short subagent and pull request updates once a newer reply replaces them. Expand the work duration to see them again.",
          ),
        )}
      >
        <ToggleRow
          title={m(msg("Fold background updates"))}
          value={foldBackgroundUpdates}
          onChange={(value) => void savePreferences({ foldBackgroundUpdates: value })}
        />
      </GroupedSection>
      {threadGroups.length === 0 ? null : (
        <GroupedSection
          key="groups"
          title={m(msg`Beta: ${{ feature: m(msg("Thread groups")) }}`)}
          footer={m(
            Platform.OS === "ios"
              ? msg(
                  "Long-press a thread. Choose More → Add to group, or More → Group if already grouped. Forks and agent-started threads join automatically. Subagents stay separate.",
                )
              : msg(
                  "Long-press a thread. Under More (then Organize if shown), choose Add to group or Move to group. Forks and agent-started threads join automatically. Subagents stay separate.",
                ),
          )}
        >
          {threadGroups.map((entry) => (
            <MachineBetaRow
              key={entry.environmentId}
              environment={entry}
              setting="threadGroupsEnabled"
            />
          ))}
        </GroupedSection>
      )}
      {fastCheckout.length === 0 ? null : (
        <GroupedSection
          key="checkout"
          title={m(msg`Beta: ${{ feature: m(msg("Fast worktree checkout")) }}`)}
          footer={m(
            msg(
              "On Windows and Linux, prepares a new thread’s worktree while you type. If you don’t send, it’s deleted after five minutes. On a Mac, clones new worktrees from a cached checkout, which is deleted when you turn this off.",
            ),
          )}
        >
          {fastCheckout.map((entry) => (
            <MachineBetaRow
              key={entry.environmentId}
              environment={entry}
              setting="fastWorktreeCheckout"
            />
          ))}
        </GroupedSection>
      )}
      {oldToolCalls.length === 0 ? null : (
        <GroupedSection
          key="old-tool-calls"
          title={m(msg`Beta: ${{ feature: m(msg("Delete old tool calls")) }}`)}
          footer={m(
            msg(
              "Permanently delete tool calls and reasoning after a subagent is idle for 2 days or another thread for 30 days, and long tool input and output from before a compaction after 2 days. Messages and answers stay. Runs only when the database is over 1 GiB.",
            ),
          )}
        >
          {oldToolCalls.map((entry) => (
            <MachineBetaRow
              key={entry.environmentId}
              environment={entry}
              setting="deleteOldToolCalls"
            />
          ))}
        </GroupedSection>
      )}
      {environments.length === 0 ? null : (
        <GroupedSection
          key="compaction"
          title={m(msg`Beta: ${{ feature: m(msg("Background compaction")) }}`)}
          footer={m(backgroundCompactionDescription)}
        >
          {environments.map((entry) => (
            <MachineBetaRow
              key={entry.environmentId}
              environment={entry}
              setting="backgroundCompactionEnabled"
            />
          ))}
        </GroupedSection>
      )}
      {environments.length === 0 ? (
        <Note key="empty">{m(msg("Connect an environment to try its betas."))}</Note>
      ) : null}
    </SettingsPage>
  );
}

function LabsNotice() {
  const m = useMessages();
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        gap: 12,
        paddingTop: 12,
        paddingBottom: 12,
        paddingLeft: 14,
        paddingRight: 6,
        borderWidth: 1,
      }}
      style={{
        background: theme.warningBackground,
        borderColor: theme.warningBorder,
        cornerRadius: 16,
      }}
    >
      <View layout={{ paddingTop: 2 }}>
        <Icon name="exclamationmark.triangle" size={16} color={theme.warningForeground} />
      </View>
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={16} fontWeight="bold" color={theme.warningForeground} numberOfLines={0}>
          {m(msg("These are EXPERIMENTAL features."))}
        </Text>
        <Text fontSize={14} color={theme.warningForeground} numberOfLines={0}>
          {m(msg("Things here can break, change and disappear at any point"))}
        </Text>
      </View>
      <Pressable
        onPress={() => void savePreferences({ labsWarningAccepted: true })}
        accessibilityTitle={m(msg("Dismiss"))}
        layout={{
          width: 40,
          height: 40,
          marginTop: -10,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="xmark" size={14} color={theme.warningForeground} />
      </Pressable>
    </View>
  );
}

function MachineBetaRow(props: {
  readonly environment: LabsEnvironment;
  readonly setting: MachineBetaSetting;
}) {
  const { environment, setting } = props;
  const m = useMessages();
  const writable = useEnvironmentScope(environment.environmentId, AuthSettingsWriteScope);
  const policy = environment.config.managedPolicy;
  const managed = isManagedSettingPath(policy, setting);
  return (
    <ToggleRow
      title={environment.label}
      {...(managed
        ? {
            description: m(msg`Managed by ${{ organization: policy?.organization }}.`),
          }
        : {})}
      value={environment.config.settings[setting] === true}
      disabled={managed || !writable}
      onChange={(value) => updateSettings(environment.environmentId, { [setting]: value })}
    />
  );
}
