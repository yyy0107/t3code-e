import {
  createProjectReturn,
  projectReturnReader,
} from "@t3tools/client-runtime/state/project-return";
import { useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { environmentProjects } from "./projects";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { environmentShell } from "./shell";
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
    pending: (_, ref) => useComposerDraftStore.getState().getDraftIdByRef(ref) != null,
  }),
);
