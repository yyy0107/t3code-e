import { useAtomValue } from "@effect/atom-react";
import {
  acpSessionFailure,
  acpSessionText,
  canImportAcpSession,
  createAcpSessionList,
  needsAcpSessionImport,
} from "@t3tools/client-runtime/acp-sessions";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { AcpRegistrySession } from "@t3tools/contracts/acpRegistry";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { type ReactNode, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { environmentProjects } from "../../state/threads.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { ActionRow, Note, SETTINGS_SECTION_GAP, SettingsPage, ValueRow } from "./controls.tsx";
import { MatrixListRow } from "./EnvironmentMatrix.tsx";
import { ProblemRow, showReason } from "./ProblemRow.tsx";

/** apps/mobile's Native sessions: conversations an agent keeps itself, to continue as threads. */
export function ProviderSessionsScreen() {
  const m = useMessages();
  const params = useRoute().params as SettingsRoutes["ProviderSessions"];
  const { environmentId, instanceId } = params;
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const online = presentation?.connection.phase === "connected";
  const provider = useAtomValue(serverEnvironment.providersValueAtom(environmentId))?.find(
    (entry) => entry.instanceId === instanceId,
  );
  const projects = useAtomValue(environmentProjects.projectsAtom).filter(
    (project) => project.environmentId === environmentId,
  );
  const [projectId, setProjectId] = useState(params.projectId);
  const project = projects.find(({ id }) => id === projectId) ?? projects[0];
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar itemStyle="standard" title={{ text: m(msg("Native sessions")) }} />
      {!online || provider === undefined || project === undefined ? (
        <SettingsPage>
          <Note>
            {online && provider !== undefined
              ? m(msg("Add a project before importing sessions."))
              : m(msg("Connect an environment to change its settings."))}
          </Note>
        </SettingsPage>
      ) : (
        <SessionList
          key={project.id}
          environmentId={environmentId}
          environmentLabel={presentation.entry.target.label}
          provider={provider}
          projectId={project.id}
          picker={
            projects.length < 2 ? null : (
              <GroupedSection key="project">
                <ValueRow
                  label={m(msg("Project"))}
                  value={project.title}
                  chevron="down"
                  menu={
                    <MenuOverlay
                      accessibilityTitle={`${m(msg("Project"))}, ${project.title}`}
                      items={projects.map(({ id, title }) => ({
                        id,
                        title,
                        group: "",
                        on: id === project.id,
                      }))}
                      onSelect={(id) => setProjectId(projects.find((entry) => entry.id === id)?.id)}
                    />
                  }
                />
              </GroupedSection>
            )
          }
        />
      )}
    </View>
  );
}

function SessionList(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly provider: ServerProvider;
  readonly projectId: ProjectId;
  readonly picker: ReactNode;
}) {
  const { environmentId, provider, projectId } = props;
  const theme = useTheme();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [list] = useState(() =>
    createAcpSessionList({ environmentId, instanceId: provider.instanceId, projectId }),
  );
  const { sessions, nextCursor, loaded, loading, failure, importingId, deletingId } =
    useSyncExternalStore(list.subscribe, list.getState);
  const problem = failure === null ? null : acpSessionFailure(failure, m);
  const load = (cursor?: string) =>
    void list.load(
      (target) =>
        runAtomCommand(appAtomRegistry, serverEnvironment.listAcpRegistrySessions, target),
      cursor,
    );
  const loadFirst = useEffectEvent(() => load());
  // Opening the page is the request, and listing starts the agent on the environment.
  useEffect(() => loadFirst(), []);
  const importOne = async (session: AcpRegistrySession) => {
    const result = await list.importSession(session, (target) =>
      runAtomCommand(appAtomRegistry, serverEnvironment.importAcpRegistrySession, target),
    );
    const reason = result === null ? null : acpSessionFailure(result, m);
    if (reason !== null) {
      void showReason(
        m(msg("Could not import ACP session")),
        reason,
        () => void importOne(session),
      );
    }
  };
  const deleteOne = async (session: AcpRegistrySession) => {
    const confirmed = await confirm({
      title: m(msg("Delete this session?")),
      message: m(
        msg`“${{ name: acpSessionText(session, m).name }}” is permanently deleted from ${{ environment: props.environmentLabel }}.`,
      ),
      confirmText: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const result = await list.deleteSession(session, (target) =>
      runAtomCommand(appAtomRegistry, serverEnvironment.deleteAcpRegistrySession, target),
    );
    const reason = result === null ? null : acpSessionFailure(result, m);
    if (reason !== null) void showReason(m(msg("Could not delete ACP session")), reason);
  };
  const open = (threadId: ThreadId) => openAppLink({ kind: "thread", environmentId, threadId });
  const cardRadius = Platform.OS === "android" ? 28 : 24;
  const hasEmpty = sessions.length === 0 && (problem === null || loaded);
  const showProblem = problem !== null;
  const totalCardRows =
    (showProblem ? 1 : 0) + (hasEmpty ? 1 : 0) + sessions.length + (nextCursor === null ? 0 : 1);
  const emptyIndex = showProblem ? 1 : 0;
  const sessionsOffset = emptyIndex + (hasEmpty ? 1 : 0);
  const moreIndex = sessionsOffset + sessions.length;
  const cardCell = (key: string, index: number, child: ReactNode) => {
    const first = index === 0;
    const last = index === totalCardRows - 1;
    return (
      <View
        key={key}
        layout={{ overflow: "hidden" }}
        style={{
          background: theme.groupedCard,
          cornerRadius: first || last ? cardRadius : 0,
          maskedCorners: [
            ...(first ? (["topLeft", "topRight"] as const) : []),
            ...(last ? (["bottomLeft", "bottomRight"] as const) : []),
          ],
        }}
      >
        {first ? null : (
          <View layout={{ height: 1, marginLeft: 18 }} style={{ background: theme.separator }} />
        )}
        {child}
      </View>
    );
  };
  return (
    <SettingsPage
      lazy
      gap={0}
      refreshControl={{ refreshing: loading && loaded, onRefresh: () => load() }}
    >
      {props.picker === null ? null : (
        <View key="picker" layout={{ paddingBottom: SETTINGS_SECTION_GAP }}>
          {props.picker}
        </View>
      )}
      {showProblem
        ? cardCell(
            "problem",
            0,
            <ProblemRow
              title={m(msg("Could not list ACP sessions"))}
              reason={problem}
              retry={() => load()}
            />,
          )
        : null}
      {hasEmpty
        ? cardCell(
            "empty",
            emptyIndex,
            <MatrixListRow
              dimmed
              title={loaded ? m(msg("No sessions in this project.")) : m(msg("Loading…"))}
            />,
          )
        : null}
      {/* One List cell per session so paginated histories stay virtualized on scroll. */}
      {sessions.map((session, index) => {
        const { sessionId, importedThreadId } = session;
        const { name, line } = acpSessionText(session, m);
        const needsImport = needsAcpSessionImport(session);
        const importing = importingId === sessionId;
        const deleting = deletingId === sessionId;
        const canDelete =
          canOperate &&
          provider.nativeSessions?.canDelete === true &&
          importedThreadId === null &&
          deletingId === null &&
          !importing;
        const row = (
          <MatrixListRow
            title={name}
            note={{ tone: "muted", text: line }}
            oneLine
            action={
              importing
                ? m(msg("Importing…"))
                : deleting
                  ? m(msg("Deleting…"))
                  : needsImport
                    ? m(msg({ context: "verb" })`Import`)
                    : m(msg({ context: "verb, opens a link" })`Open`)
            }
            disabled={
              deleting ||
              (needsImport &&
                (!canOperate || !canImportAcpSession(provider) || importingId !== null))
            }
            onPress={() => {
              if (needsImport) void importOne(session);
              else if (importedThreadId !== null) open(importedThreadId);
            }}
          />
        );
        return cardCell(
          sessionId,
          sessionsOffset + index,
          canDelete ? (
            <ContextMenu
              items={[
                {
                  id: "delete",
                  title: m(msg({ context: "verb, deletes a session" })`Delete`),
                  systemImage: "trash",
                  destructive: true,
                },
              ]}
              onSelect={() => void deleteOne(session)}
            >
              {row}
            </ContextMenu>
          ) : (
            row
          ),
        );
      })}
      {nextCursor === null
        ? null
        : cardCell(
            "more",
            moreIndex,
            <ActionRow
              icon="arrow.down.circle"
              title={m(msg("Load more"))}
              busyTitle={m(msg("Loading…"))}
              busy={loading}
              spinner
              onPress={() => load(nextCursor)}
            />,
          )}
    </SettingsPage>
  );
}
