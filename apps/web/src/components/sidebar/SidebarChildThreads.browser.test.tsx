import { RegistryContext } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { scopeProject, type EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  type EnvironmentMachineKind,
} from "@t3tools/contracts/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig, isMacPlatform } from "@t3tools/shared/keybindings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { APP_VERSION } from "../../branding";
import { environmentCatalog } from "../../connection/catalog";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import {
  environmentHostPressureAtom,
  environmentPresentations,
  environmentSummaries,
  hasMcpFailuresAtom,
} from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentProjects } from "../../state/projects";
import {
  primaryServerKeybindingsAtom,
  providersByEnvironmentIgnoringCheckedAtAtom,
  providerUpdateCandidatesByEnvironmentAtom,
  uncheckedProvidersByEnvironmentAtom,
} from "../../state/server";
import { environmentSession } from "../../state/session";
import {
  allEnvironmentProjectSnapshotsReadyAtom,
  allEnvironmentShellsBootstrappedAtom,
  liveShellEnvironmentIdsAtom,
} from "../../state/shell";
import { terminalEnvironment } from "../../state/terminal";
import { environmentThreadShells } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import { useUiStateStore } from "../../uiStateStore";
import Sidebar, { sidebarProviderEntriesAtom } from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";

const ENV_ID = EnvironmentId.make("local");
const PROJECT_ID = ProjectId.make("t3code");
const PROVIDER_INSTANCE_ID = ProviderInstanceId.make("codex");

const STORAGE_KEYS = [
  "t3code:sidebar:collapsed-child-parents",
  "t3code:sidebar:settled-expanded",
  "t3code:sidebar:snoozed-expanded",
  "t3code:sidebar:collapsed-groups",
] as const;

const PROJECT = scopeProject(ENV_ID, {
  id: PROJECT_ID,
  title: "t3code",
  workspaceRoot: "/projects/t3code",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
});

const SERVER_CONFIG = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId: ENV_ID,
    label: "Local",
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: APP_VERSION,
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    capabilities: {
      repositoryIdentity: true,
      sideChats: true,
      freshContext: true,
      worktreeLaunchWithoutBaseRef: true,
      fileAttachments: { maxUploadBytes: 10_000_000 },
      threadStop: true,
    },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session",
  },
  cwd: "/projects/t3code",
  keybindingsConfigPath: "/projects/t3code/.t3/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/projects/t3code/.t3/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {},
  threadSnapshotPagination: true,
  threadResumeCompletionMarker: true,
  shellResumeCompletionMarker: true,
});

const OPERATE_SESSION: AuthSessionState = {
  authenticated: true,
  auth: SERVER_CONFIG.auth,
  permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
};

const EMPTY_CATALOG: EnvironmentCatalogState = {
  isReady: true,
  entries: new Map(),
};

const EMPTY_KEYBINDINGS = compileResolvedKeybindingsConfig([]);

function makeParentThread(
  id: string,
  title: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: ENV_ID,
    projectId: PROJECT_ID,
    id: ThreadId.make(id),
    title,
    createdAt: "2026-06-20T00:00:00.000Z",
    updatedAt: "2026-06-20T00:10:00.000Z",
    latestUserMessageAt: "2026-06-20T00:10:00.000Z",
    ...overrides,
  });
}

function makeSideChat(
  parentId: ThreadId,
  id: string,
  title: string,
  minuteOffset = 0,
): EnvironmentThreadShell {
  const timestamp = `2026-06-20T00:${String(10 + minuteOffset).padStart(2, "0")}:00.000Z`;
  return makeThreadFixture({
    environmentId: ENV_ID,
    projectId: PROJECT_ID,
    id: ThreadId.make(id),
    title,
    lineage: {
      rootThreadId: parentId,
      parentThreadId: parentId,
      relationshipToParent: "fork",
      sideChat: true,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    latestUserMessageAt: timestamp,
  });
}

function makeSubagent(
  parentId: ThreadId,
  id: string,
  title: string,
  options: {
    readonly state: "running" | "attention" | "completed";
    readonly providerNative?: boolean;
    readonly minuteOffset?: number;
  },
): EnvironmentThreadShell {
  const timestamp = `2026-06-20T00:${String(10 + (options.minuteOffset ?? 0)).padStart(2, "0")}:00.000Z`;
  const runId = RunId.make(`run-${id}`);
  const base = makeThreadFixture({
    environmentId: ENV_ID,
    projectId: PROJECT_ID,
    id: ThreadId.make(id),
    title,
    lineage: {
      rootThreadId: parentId,
      parentThreadId: parentId,
      relationshipToParent: "subagent",
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    latestUserMessageAt: timestamp,
    ...(options.state === "running"
      ? {
          runtime: {
            status: "running",
            activeRunId: runId,
            providerInstanceId: PROVIDER_INSTANCE_ID,
            providerName: "codex",
            lastError: null,
            updatedAt: timestamp,
          },
          latestRun: {
            runId,
            status: "running",
            requestedAt: timestamp,
            startedAt: timestamp,
            completedAt: null,
            assistantMessageId: null,
          },
        }
      : options.state === "attention"
        ? {
            hasPendingApprovals: true,
          }
        : {
            runtime: {
              status: "completed",
              activeRunId: null,
              providerInstanceId: PROVIDER_INSTANCE_ID,
              providerName: "codex",
              lastError: null,
              updatedAt: timestamp,
            },
            latestRun: {
              runId,
              status: "completed",
              requestedAt: timestamp,
              startedAt: timestamp,
              completedAt: timestamp,
              assistantMessageId: null,
            },
          }),
  });

  return {
    ...base,
    source: {
      ...base.source,
      creationSource: options.providerNative ? "provider" : "mcp",
    },
  };
}

function createSidebarRegistry(threads: ReadonlyArray<EnvironmentThreadShell>) {
  const atoms: Array<Atom.Atom<unknown>> = [];
  const seed = <A,>(atom: Atom.Atom<A>, value: A) => {
    atoms.push(atom);
    return Atom.initialValue(atom, value);
  };
  const registry = AtomRegistry.make({
    initialValues: [
      seed(environmentCatalog.catalogValueAtom, EMPTY_CATALOG),
      seed(environmentThreadShells.quietThreadShellsAtom, threads),
      seed(environmentThreadShells.visibleThreadShellsAtom, threads),
      seed(environmentThreadShells.delegatedUnderParentAtom, new Set<string>()),
      ...threads.map((thread) =>
        seed(
          environmentThreadShells.quietThreadShellAtom(
            scopeThreadRef(thread.environmentId, thread.id),
          ),
          thread,
        ),
      ),
      seed(environmentProjects.projectsAtom, [PROJECT]),
      seed(environmentPresentations.serverConfigsAtom, new Map([[ENV_ID, SERVER_CONFIG]])),
      seed(environmentPresentations.presentationsAtom, new Map()),
      seed(environmentPresentations.providersByEnvironmentAtom, new Map()),
      seed(environmentHostPressureAtom, new Map()),
      seed(environmentSummaries.identitiesAtom, [{ environmentId: ENV_ID, label: "Local" }]),
      seed(environmentSummaries.connectedEnvironmentIdsAtom, [ENV_ID]),
      seed(
        environmentSummaries.machineByIdAtom,
        new Map<EnvironmentId, EnvironmentMachineKind>([[ENV_ID, "server"]]),
      ),
      seed(environmentSummaries.pullRequestsSupportedAtom, false),
      seed(environmentSummaries.issuesSupportedAtom, false),
      seed(environmentSession.sessionStateAtom(ENV_ID), AsyncResult.success(OPERATE_SESSION)),
      seed(primaryServerKeybindingsAtom, EMPTY_KEYBINDINGS),
      seed(primaryEnvironmentIdAtom, ENV_ID),
      seed(allEnvironmentProjectSnapshotsReadyAtom, true),
      seed(allEnvironmentShellsBootstrappedAtom, true),
      seed(liveShellEnvironmentIdsAtom, new Set([ENV_ID])),
      seed(sidebarProviderEntriesAtom, new Map()),
      seed(hasMcpFailuresAtom, false),
      seed(providersByEnvironmentIgnoringCheckedAtAtom, new Map()),
      seed(providerUpdateCandidatesByEnvironmentAtom, new Map()),
      seed(uncheckedProvidersByEnvironmentAtom, new Map()),
      seed(
        terminalEnvironment.metadata({ environmentId: ENV_ID, input: null }),
        AsyncResult.initial(),
      ),
    ],
  });
  for (const atom of atoms) registry.mount(atom);
  return registry;
}

function setupSidebarEnvironment(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options: {
    readonly storage?: Partial<Record<(typeof STORAGE_KEYS)[number], string | null>>;
  } = {},
) {
  const stack = new DisposableStack();
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sideThreadOpenTarget: "panel",
  });

  const previousUiState = useUiStateStore.getState();
  stack.defer(() => useUiStateStore.setState(previousUiState, true));
  useUiStateStore.setState({
    sidebarProjectScopeKeys: [],
    sidebarExcludedEnvironmentIds: [],
  });

  const previousRightPanel = useRightPanelStore.getState();
  stack.defer(() => useRightPanelStore.setState(previousRightPanel, true));
  useRightPanelStore.setState({ byThreadKey: {} });

  for (const key of STORAGE_KEYS) {
    const previous = window.localStorage.getItem(key);
    stack.defer(() =>
      previous === null
        ? window.localStorage.removeItem(key)
        : window.localStorage.setItem(key, previous),
    );
    const next = options.storage?.[key];
    if (next === undefined || next === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, next);
    }
  }

  const registry = createSidebarRegistry(threads);
  stack.defer(() => registry.dispose());

  return { stack, registry };
}

function createSidebarRouter(initialEntry = "/") {
  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>
    ),
  });
  return createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
    ]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
    disableGlobalCatchBoundary: true,
  });
}

describe("sidebar child threads", () => {
  it("shows side chats, running and attention subagents under their parent and collapses completed subagents behind a toggle", async () => {
    const parent = makeParentThread("parent-1", "Parent task");
    const sideChat = makeSideChat(parent.id, "side-1", "API design notes", 1);
    const runningSubagent = makeSubagent(parent.id, "sub-running", "Inspect schema", {
      state: "running",
      minuteOffset: 2,
    });
    const attentionSubagent = makeSubagent(parent.id, "sub-attention", "Approve migration", {
      state: "attention",
      minuteOffset: 3,
    });
    const completedA = makeSubagent(parent.id, "sub-done-1", "Lint check", {
      state: "completed",
      minuteOffset: 4,
    });
    const completedB = makeSubagent(parent.id, "sub-done-2", "Type check", {
      state: "completed",
      minuteOffset: 5,
    });

    const env = setupSidebarEnvironment([
      parent,
      sideChat,
      runningSubagent,
      attentionSubagent,
      completedA,
      completedB,
    ]);
    using _cleanup = env.stack;
    const router = createSidebarRouter();
    await using screen = await render(
      <RegistryContext value={env.registry}>
        <RouterProvider router={router} />
      </RegistryContext>,
      {
        // Sidebar uses /$environmentId/$threadId route params for navigation and highlighting.
        router: false,
      },
    );

    await expect.element(screen.getByText("Parent task")).toBeVisible();
    await expect.element(screen.getByText("API design notes")).toBeVisible();
    await expect.element(screen.getByText("Inspect schema")).toBeVisible();
    await expect.element(screen.getByText("Approve migration")).toBeVisible();

    await expect.element(screen.getByText("Lint check")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Type check")).not.toBeInTheDocument();

    const completedToggle = screen.getByTestId("sidebar-child-completed-toggle");
    await expect.element(completedToggle).toBeVisible();
    await expect.element(completedToggle).toHaveTextContent("2 completed subagents");
    await expect.element(completedToggle).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(completedToggle);

    await expect.element(completedToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Lint check")).toBeVisible();
    await expect.element(screen.getByText("Type check")).toBeVisible();
  });

  it("caps auto-expanded child rows at 4 with a +N more toggle", async () => {
    const parent = makeParentThread("parent-cap", "Capped parent");
    const children = Array.from({ length: 6 }, (_, index) =>
      makeSideChat(parent.id, `side-${index + 1}`, `Side chat ${index + 1}`, index + 1),
    );

    const env = setupSidebarEnvironment([parent, ...children]);
    using _cleanup = env.stack;
    const router = createSidebarRouter();
    await using screen = await render(
      <RegistryContext value={env.registry}>
        <RouterProvider router={router} />
      </RegistryContext>,
      {
        // Sidebar uses /$environmentId/$threadId route params for navigation and highlighting.
        router: false,
      },
    );

    const childRows = () =>
      screen.container.querySelectorAll<HTMLElement>('[data-testid="sidebar-child-thread-row"]');

    await expect.element(screen.getByText("Capped parent")).toBeVisible();
    await vi.waitFor(() => expect(childRows()).toHaveLength(4));

    const overflowToggle = screen.getByTestId("sidebar-child-overflow-toggle");
    await expect.element(overflowToggle).toBeVisible();
    await expect.element(overflowToggle).toHaveTextContent("+2 more");
    await expect.element(overflowToggle).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(overflowToggle);

    await vi.waitFor(() => expect(childRows()).toHaveLength(6));
    await expect.element(overflowToggle).toHaveTextContent("Show fewer");
    await expect.element(overflowToggle).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(overflowToggle);

    await vi.waitFor(() => expect(childRows()).toHaveLength(4));
    await expect.element(overflowToggle).toHaveTextContent("+2 more");
  });

  it("hides the parent running-subagent count badge while expanded and restores it on collapse", async () => {
    const parent = makeParentThread("parent-badge", "Parent with subagents", {
      runningSubagentCount: 2,
    });
    const subA = makeSubagent(parent.id, "sub-a", "Worker A", {
      state: "running",
      minuteOffset: 1,
    });
    const subB = makeSubagent(parent.id, "sub-b", "Worker B", {
      state: "running",
      minuteOffset: 2,
    });

    const env = setupSidebarEnvironment([parent, subA, subB]);
    using _cleanup = env.stack;
    const router = createSidebarRouter();
    await using screen = await render(
      <RegistryContext value={env.registry}>
        <RouterProvider router={router} />
      </RegistryContext>,
      {
        // Sidebar uses /$environmentId/$threadId route params for navigation and highlighting.
        router: false,
      },
    );

    await expect.element(screen.getByText("Worker A")).toBeVisible();
    await expect.element(screen.getByText("Worker B")).toBeVisible();

    const parentItem = () =>
      screen.container.querySelector<HTMLElement>('[data-thread-item$="parent-badge"]')!;
    const subagentBadge = () =>
      parentItem().querySelector<HTMLElement>('[role="img"][aria-label*="subagent"]');

    expect(subagentBadge()).toBeNull();

    const collapseChevron = screen.getByTestId("sidebar-child-thread-toggle");
    await expect.element(collapseChevron).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(collapseChevron);

    await expect.element(collapseChevron).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("Worker A")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Worker B")).not.toBeInTheDocument();
    await vi.waitFor(() => {
      const badge = subagentBadge();
      expect(badge).not.toBeNull();
      expect(badge?.getAttribute("aria-label")).toBe("2 subagents running");
      expect(badge?.textContent).toBe("2");
    });

    await userEvent.click(collapseChevron);

    await expect.element(collapseChevron).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Worker A")).toBeVisible();
    expect(subagentBadge()).toBeNull();
  });

  it("opens a child in the right panel with dual highlight on click, and in main view with primary highlight on Cmd/Ctrl+click", async () => {
    const parent = makeParentThread("parent-open", "Main parent");
    const sideChat = makeSideChat(parent.id, "side-open", "Side discussion", 1);
    const parentRef = scopeThreadRef(ENV_ID, parent.id);
    const parentKey = scopedThreadKey(parentRef);
    const childKey = scopedThreadKey(scopeThreadRef(ENV_ID, sideChat.id));

    const env = setupSidebarEnvironment([parent, sideChat]);
    using _cleanup = env.stack;
    const router = createSidebarRouter();
    await using screen = await render(
      <RegistryContext value={env.registry}>
        <RouterProvider router={router} />
      </RegistryContext>,
      {
        // Sidebar uses /$environmentId/$threadId route params for navigation and highlighting.
        router: false,
      },
    );

    const parentRow = () =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-row="${parentKey}"]`)!;
    const childRow = () =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-child-row="${childKey}"]`)!;

    await expect.element(screen.getByText("Side discussion")).toBeVisible();

    await userEvent.click(childRow());

    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${ENV_ID}/${parent.id}`);
      const activeSurface = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        parentRef,
      );
      expect(activeSurface).toEqual({
        id: `thread:${sideChat.id}`,
        kind: "thread",
        threadId: sideChat.id,
      });
    });

    await vi.waitFor(() => {
      expect(parentRow().getAttribute("aria-current")).toBe("page");
      expect(childRow().dataset.highlight).toBe("secondary");
      expect(childRow().getAttribute("aria-current")).toBeNull();
    });

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(childRow(), { modifiers: [modifier] });

    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${ENV_ID}/${sideChat.id}`);
    });

    await vi.waitFor(() => {
      expect(childRow().dataset.highlight).toBe("primary");
      expect(childRow().getAttribute("aria-current")).toBe("page");
      expect(parentRow().getAttribute("aria-current")).toBeNull();
    });
  });

  it("shows full actions in the context menu for regular children and omits Rename/Stop/Archive for read-only provider subagents", async () => {
    const parent = makeParentThread("parent-menu", "Menu parent");
    const idleSideChat = makeSideChat(parent.id, "side-idle", "Idle side chat", 1);
    const activeSubagent = makeSubagent(parent.id, "sub-active", "Active app subagent", {
      state: "running",
      minuteOffset: 2,
    });
    const providerSubagent = makeSubagent(parent.id, "sub-provider", "Provider native agent", {
      state: "running",
      providerNative: true,
      minuteOffset: 3,
    });

    const env = setupSidebarEnvironment([parent, idleSideChat, activeSubagent, providerSubagent]);
    using _cleanup = env.stack;
    const router = createSidebarRouter();
    await using screen = await render(
      <RegistryContext value={env.registry}>
        <RouterProvider router={router} />
      </RegistryContext>,
      {
        // Sidebar uses /$environmentId/$threadId route params for navigation and highlighting.
        router: false,
      },
    );

    const rowFor = (id: ThreadId) =>
      screen.container.querySelector<HTMLElement>(
        `[data-sidebar-child-row="${scopedThreadKey(scopeThreadRef(ENV_ID, id))}"]`,
      )!;

    await expect.element(screen.getByText("Idle side chat")).toBeVisible();
    await expect.element(screen.getByText("Active app subagent")).toBeVisible();
    await expect.element(screen.getByText("Provider native agent")).toBeVisible();

    // Idle side chat: Open in side panel, Open in main view, Rename, Archive (no Stop).
    await userEvent.click(rowFor(idleSideChat.id), { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Open in side panel" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Open in main view" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Stop" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("menuitem", { name: "Open in side panel" }))
      .not.toBeInTheDocument();

    // Active regular subagent: also offers Stop.
    await userEvent.click(rowFor(activeSubagent.id), { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Open in side panel" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Open in main view" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Stop" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("menuitem", { name: "Open in side panel" }))
      .not.toBeInTheDocument();

    // Read-only provider-native subagent: only open actions, omitting Rename/Stop/Archive.
    await userEvent.click(rowFor(providerSubagent.id), { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Open in side panel" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Open in main view" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("menuitem", { name: "Stop" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("menuitem", { name: "Archive" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
  });

  it("starts with child rows collapsed by default for Settled and Snoozed parents", async () => {
    const settledParent = makeParentThread("parent-settled", "Settled parent", {
      settledOverride: "settled",
      settledAt: "2026-06-20T00:05:00.000Z",
    });
    const settledSideChat = makeSideChat(settledParent.id, "side-settled", "Settled side chat", 1);

    const snoozedParent = makeParentThread("parent-snoozed", "Snoozed parent", {
      snoozedAt: "2026-06-20T00:05:00.000Z",
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    });
    const snoozedSideChat = makeSideChat(snoozedParent.id, "side-snoozed", "Snoozed side chat", 2);

    const env = setupSidebarEnvironment(
      [settledParent, settledSideChat, snoozedParent, snoozedSideChat],
      {
        storage: {
          "t3code:sidebar:settled-expanded": "true",
          "t3code:sidebar:snoozed-expanded": "true",
        },
      },
    );
    using _cleanup = env.stack;
    const router = createSidebarRouter();
    await using screen = await render(
      <RegistryContext value={env.registry}>
        <RouterProvider router={router} />
      </RegistryContext>,
      {
        // Sidebar uses /$environmentId/$threadId route params for navigation and highlighting.
        router: false,
      },
    );

    await expect.element(screen.getByText("Settled parent")).toBeVisible();
    await expect.element(screen.getByText("Snoozed parent")).toBeVisible();

    await expect.element(screen.getByText("Settled side chat")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Snoozed side chat")).not.toBeInTheDocument();

    const settledToggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-thread-item$="parent-settled"] [data-testid="sidebar-child-thread-toggle"]',
    )!;
    const snoozedToggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-thread-item$="parent-snoozed"] [data-testid="sidebar-child-thread-toggle"]',
    )!;

    expect(settledToggle.getAttribute("aria-expanded")).toBe("false");
    expect(snoozedToggle.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(settledToggle);
    await expect.element(screen.getByText("Settled side chat")).toBeVisible();
    expect(settledToggle.getAttribute("aria-expanded")).toBe("true");
    await expect.element(screen.getByText("Snoozed side chat")).not.toBeInTheDocument();

    await userEvent.click(snoozedToggle);
    await expect.element(screen.getByText("Snoozed side chat")).toBeVisible();
    expect(snoozedToggle.getAttribute("aria-expanded")).toBe("true");
  });
});
