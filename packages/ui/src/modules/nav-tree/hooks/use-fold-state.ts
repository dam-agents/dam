import { useSyncExternalStore } from "react";

import { getUser } from "../../../auth.js";
import {
  readPersistedFlag,
  writePersistedFlag,
} from "../../../lib/persisted-prefs.js";

const KEY_PREFIX = "platform-nav-tree:folded:v1:";

const foldKey = (owner: string, agentId: string) =>
  `${KEY_PREFIX}${owner}:${agentId}`;

let version = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: which tree groups are folded, a browser
 * preference for each signed-in person and each Agent. The key holds the
 * person's `sub`, so another person in the same browser starts with every
 * group unfolded. Every tree on the page reads the same stored value, so the
 * sidebar and the mobile drawer agree.
 */
export function useFoldState() {
  const owner = getUser()?.profile.sub ?? "";
  useSyncExternalStore(subscribe, () => version);
  return {
    isFolded: (agentId: string) =>
      readPersistedFlag(foldKey(owner, agentId), false),
    setFolded: (agentId: string, folded: boolean) => {
      writePersistedFlag(foldKey(owner, agentId), folded);
      version += 1;
      for (const listener of listeners) listener();
    },
  };
}

export type FoldState = ReturnType<typeof useFoldState>;
