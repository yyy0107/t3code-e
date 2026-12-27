import {
  createProjectReturn,
  projectReturnReader,
} from "@t3tools/client-runtime/state/project-return";
import { environmentCatalog } from "../connection/catalog";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import {
  pendingThreadCreationOutcomesAtom,
  selectThreadCreationDetail,
} from "./pending-thread-creation";
import { environmentPresentations } from "./presentation";
import { environmentProjects } from "./projects";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { environmentShell } from "./shell";
import { threadOutboxManager } from "./thread-outbox";
import { environmentThreadDetails, environmentThreadShells, threadEnvironment } from "./threads";

export const projectReturn = createProjectReturn(
  appAtomRegistry,
  projectReturnReader({
    environmentCatalog,
    environmentPresentations,
    environmentProjects,
    serverEnvironment,
    environmentSession,
    environmentShell,
    environmentThreadDetails,
    environmentThreadShells,
    threadEnvironment,
    pending: (get, ref) =>
      selectThreadCreationDetail({
        threadRef: ref,
        threadKey: scopedThreadKey(ref.environmentId, ref.threadId),
        queuedMessagesByThreadKey: get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
        outcomes: get(pendingThreadCreationOutcomesAtom),
      }).detailRef === null,
  }),
);
