import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-i18n";

import type { createEnvironmentCatalogAtoms } from "./connections.ts";
import { threadKey } from "./entities.ts";
import type { createEnvironmentPresentationAtoms } from "./presentation.ts";
import type { createEnvironmentProjectAtoms } from "./projectEntities.ts";
import type { createServerEnvironmentAtoms } from "./server.ts";
import { type createEnvironmentSessionAtoms, sessionDeniesScope } from "./session.ts";
import type { createEnvironmentShellAtoms } from "./shell.ts";
import type { createThreadEnvironmentAtoms } from "./threadCommands.ts";
import type { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { filterSearchableThreads } from "./threadSearch.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import type { createEnvironmentThreadShellAtoms } from "./threadShell.ts";

export const projectReturnLabel = msg("Switch back to previous project");
const empty = msg("Open a thread in another project first.");
const unavailable = msg("The previous thread is unavailable. Try again later.");
const reconnect = msg("Reconnect to the previous environment to switch projects.");

type Get = AtomRegistry.AtomRegistry["get"];
type Visit = {
  readonly thread: ScopedThreadRef;
  readonly project: ScopedProjectRef;
  readonly sessionId: string | undefined;
};
type Pair = { readonly current: Visit | null; readonly previous: Visit | null };
type Check = Visit | "invalid" | "unverified" | "reconnect" | "unavailable";

export function sameProjectReturnThread(a: ScopedThreadRef, b: ScopedThreadRef | null) {
  return a.environmentId === b?.environmentId && a.threadId === b.threadId;
}

function sameVisit(a: Visit, b: Visit | null) {
  return (
    b !== null &&
    sameProjectReturnThread(a.thread, b.thread) &&
    a.project.projectId === b.project.projectId &&
    a.sessionId === b.sessionId
  );
}

function record(pair: Pair, visit: Visit): Pair {
  if (sameVisit(visit, pair.current)) return pair;
  // A thread can move between projects. It must never occupy both slots.
  const previous =
    [pair.current, pair.previous].find(
      (candidate) =>
        candidate &&
        !sameProjectReturnThread(candidate.thread, visit.thread) &&
        (candidate.project.environmentId !== visit.project.environmentId ||
          candidate.project.projectId !== visit.project.projectId),
    ) ?? null;
  return { current: visit, previous };
}

export function projectReturnReader(input: {
  readonly environmentCatalog: Pick<
    ReturnType<typeof createEnvironmentCatalogAtoms>,
    "catalogValueAtom"
  >;
  readonly environmentPresentations: Pick<
    ReturnType<typeof createEnvironmentPresentationAtoms>,
    "connectionPhaseAtom"
  >;
  readonly environmentSession: Pick<
    ReturnType<typeof createEnvironmentSessionAtoms>,
    "sessionStateAtom"
  >;
  readonly serverEnvironment: Pick<
    ReturnType<typeof createServerEnvironmentAtoms>,
    "configValueAtom"
  >;
  readonly environmentShell: Pick<ReturnType<typeof createEnvironmentShellAtoms>, "stateValueAtom">;
  readonly environmentProjects: Pick<
    ReturnType<typeof createEnvironmentProjectAtoms>,
    "projectAtom"
  >;
  readonly environmentThreadShells: Pick<
    ReturnType<typeof createEnvironmentThreadShellAtoms>,
    "threadShellAtom" | "hiddenThreadKeysAtom"
  >;
  readonly threadEnvironment: Pick<
    ReturnType<typeof createThreadEnvironmentAtoms>,
    "pendingThreadIdsAtom"
  >;
  readonly environmentThreadDetails: Pick<
    ReturnType<typeof createEnvironmentThreadDetailAtoms>,
    "threadOutlineAtom" | "statusAtom" | "errorAtom"
  >;
  readonly pending?: (get: Get, ref: ScopedThreadRef) => boolean;
}) {
  return (get: Get, ref: ScopedThreadRef, main: boolean): Check => {
    const { environmentId, threadId } = ref;
    const catalog = get(input.environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return "unverified";
    const entry = catalog.entries.get(environmentId);
    if (!entry) return "invalid";
    if (
      !entry.enabled ||
      entry.unsupportedReason !== undefined ||
      get(input.environmentPresentations.connectionPhaseAtom(environmentId)) !== "connected"
    ) {
      return "reconnect";
    }
    const session = get(input.environmentSession.sessionStateAtom(environmentId));
    if (sessionDeniesScope(session, AuthOrchestrationReadScope)) return "invalid";
    if (session._tag !== "Success") return "unverified";
    const shell = get(input.environmentShell.stateValueAtom(environmentId));
    if (shell.status !== "live" || !get(input.serverEnvironment.configValueAtom(environmentId))) {
      return "unverified";
    }
    if (
      shell.removedAt.has(threadId) ||
      get(input.environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref))
    ) {
      return "invalid";
    }
    if (
      get(input.threadEnvironment.pendingThreadIdsAtom(environmentId)).has(threadId) ||
      input.pending?.(get, ref)
    ) {
      return "unverified";
    }
    const row = get(input.environmentThreadShells.threadShellAtom(ref));
    // Live snapshots can omit older threads. Absence alone is not evidence of removal.
    if (!row) return "unverified";
    if (
      row.environmentId !== environmentId ||
      row.id !== threadId ||
      row.deletedAt !== null ||
      row.settledOverride === "settled" ||
      filterSearchableThreads([row]).length === 0
    ) {
      return "invalid";
    }
    const project = { environmentId, projectId: row.projectId };
    const owner = get(input.environmentProjects.projectAtom(project));
    if (
      !owner ||
      owner.environmentId !== environmentId ||
      owner.id !== row.projectId ||
      owner.archivedAt != null ||
      owner.isScratch
    )
      return "invalid";
    if (effectiveSnoozed(row, { now: DateTime.formatIso(DateTime.nowUnsafe()) }))
      return "unavailable";

    // Only a mounted main chat may read detail. Looking up a destination must not subscribe to it.
    if (main) {
      const details = input.environmentThreadDetails;
      if (get(details.statusAtom(ref)) !== "live" || get(details.errorAtom(ref)))
        return "unverified";
      const outline = get(details.threadOutlineAtom(ref));
      if (
        outline?.environmentId !== environmentId ||
        outline.projection.thread.id !== threadId ||
        outline.projection.thread.projectId !== row.projectId
      )
        return "unverified";
    }
    return { thread: ref, project, sessionId: session.value.sessionId };
  };
}

export interface ProjectReturnAction {
  readonly source: ScopedThreadRef;
  readonly run: () => void;
  /** Capture the destination before dismissing a native command palette. */
  readonly prepare: () => () => void;
}

interface MainChat {
  readonly ref: ScopedThreadRef;
  readonly active: () => boolean;
  readonly open: (ref: ScopedThreadRef) => boolean | Promise<boolean>;
  readonly defer?: (dispatch: () => void) => void;
  readonly notify: (message: string) => void;
}

const emptyPair: Pair = { current: null, previous: null };

/** One per navigation root. Only observing a live main chat commits a visit. */
export function createProjectReturn(
  registry: AtomRegistry.AtomRegistry,
  read: ReturnType<typeof projectReturnReader>,
) {
  const actionAtom = Atom.make<ProjectReturnAction | null>(null).pipe(Atom.keepAlive);
  const pairAtom = Atom.make(emptyPair).pipe(Atom.keepAlive);
  const mainRefAtom = Atom.make<ScopedThreadRef | null>(null).pipe(Atom.keepAlive);
  let main: MainChat | null = null;
  let stop: (() => void) | undefined;
  let pending: { readonly timer: ReturnType<typeof setTimeout>; dispatched: boolean } | null = null;

  function cancel() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }

  function check(get: Get, visit: Visit): Check {
    const current = read(get, visit.thread, false);
    return typeof current === "string" || sameVisit(current, visit) ? current : "invalid";
  }

  function prepare(chat: MainChat, pair: Pair, action: ProjectReturnAction) {
    if (pending || action !== registry.get(actionAtom) || !chat.active()) return () => {};
    const { current, previous } = pair;
    if (!current || !previous) return () => chat.notify(empty);
    const targetVisit = previous;
    const request = {
      // oxlint-disable-next-line effecttsgo/global-timers -- Navigation timeout runs outside an Effect runtime
      timer: setTimeout(() => {
        if (pending === request) cancel();
      }, 10_000),
      dispatched: false,
    };
    pending = request;
    function dispatch() {
      if (pending !== request || request.dispatched) return;
      const source = read(registry.get, chat.ref, true);
      const target = check(registry.get, targetVisit);
      if (
        action !== registry.get(actionAtom) ||
        !chat.active() ||
        typeof source === "string" ||
        !sameVisit(source, current) ||
        typeof target === "string"
      ) {
        cancel();
        chat.notify(target === "reconnect" ? reconnect : unavailable);
        return;
      }
      request.dispatched = true;
      const reject = () => {
        if (pending !== request) return;
        cancel();
        chat.notify(unavailable);
      };
      void Promise.resolve(chat.open(targetVisit.thread)).then((opened) => {
        if (!opened) reject();
      }, reject);
    }
    return () => (chat.defer ? chat.defer(dispatch) : dispatch());
  }

  const observations = Atom.make((get) => {
    const pair = get(pairAtom);
    const ref = get(mainRefAtom);
    return {
      current: pair.current && check(get, pair.current),
      previous: pair.previous && check(get, pair.previous),
      shown: ref && read(get, ref, true),
    };
  }).pipe(Atom.setIdleTTL(0));

  function reconcile({ current, previous, shown }: Atom.Type<typeof observations>) {
    const pair = registry.get(pairAtom);
    let next = pair;
    if (current === "invalid" || previous === "invalid") {
      next = {
        current: current === "invalid" ? null : pair.current,
        previous: previous === "invalid" ? null : pair.previous,
      };
    }
    const chat = main;
    const confirmed = chat && shown && typeof shown !== "string" && chat.active() ? shown : null;
    if (confirmed) next = record(next, confirmed);
    if (next !== pair || typeof current === "string" || typeof previous === "string") cancel();
    if (next !== pair) registry.set(pairAtom, next);
    if (!chat || !confirmed) {
      registry.set(actionAtom, null);
    } else if (next !== pair || !registry.get(actionAtom)) {
      const action: ProjectReturnAction = {
        source: chat.ref,
        prepare: () => prepare(chat, next, action),
        run: () => action.prepare()(),
      };
      registry.set(actionAtom, action);
    }
  }

  function observeMain(chat: MainChat) {
    if (!pending?.dispatched) cancel();
    main = chat;
    registry.set(actionAtom, null);
    registry.set(mainRefAtom, chat.ref);
    stop ??= registry.subscribe(observations, reconcile);
    reconcile(registry.get(observations));
    return () => {
      if (main !== chat) return;
      if (!pending?.dispatched) cancel();
      main = null;
      registry.set(actionAtom, null);
      registry.set(mainRefAtom, null);
    };
  }

  function reset() {
    cancel();
    stop?.();
    stop = undefined;
    main = null;
    registry.set(actionAtom, null);
    registry.set(mainRefAtom, null);
    registry.set(pairAtom, emptyPair);
  }

  return { actionAtom, observeMain, reset };
}
