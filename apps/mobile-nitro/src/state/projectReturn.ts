import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createProjectReturn,
  projectReturnReader,
} from "@t3tools/client-runtime/state/project-return";
import { environmentCatalog, environmentPresentations, environmentShell } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentSession, serverEnvironment } from "./server.ts";
import {
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  undeliveredThreadKeysAtom,
} from "./threads.ts";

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
    pending: (get, ref) => get(undeliveredThreadKeysAtom).has(scopedThreadKey(ref)),
  }),
);
