import {
  FORGE_NAVIGATION_ENTRIES,
  type ForgeNavigationEntry,
} from "@t3tools/client-runtime/navigation-entries";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "./useLocalStorage";

const LastForgeNavigationEntry = Schema.Literals(FORGE_NAVIGATION_ENTRIES);
const DEFAULT_FORGE_NAVIGATION_ENTRY: ForgeNavigationEntry = "pullRequests";

export function useLastForgeNavigationEntry() {
  return useLocalStorage(
    "t3code.lastForgeNavigationEntry",
    DEFAULT_FORGE_NAVIGATION_ENTRY,
    LastForgeNavigationEntry,
  );
}
