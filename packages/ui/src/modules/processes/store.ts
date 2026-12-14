import type { StateCreator } from "zustand";

import {
  readPersistedFlag,
  writePersistedFlag,
} from "../../lib/persisted-prefs.js";
import type { PlatformStore } from "../../store.js";

const FINISHED_LIST_OPEN_STORAGE_KEY = "platform-processes-finished-open";

export interface ProcessesSlice {
  finishedListOpen: boolean;
  setFinishedListOpen: (open: boolean) => void;
}

export const createProcessesSlice: StateCreator<
  PlatformStore,
  [],
  [],
  ProcessesSlice
> = (set) => ({
  finishedListOpen: readPersistedFlag(FINISHED_LIST_OPEN_STORAGE_KEY, true),
  setFinishedListOpen: (open) => {
    writePersistedFlag(FINISHED_LIST_OPEN_STORAGE_KEY, open);
    set({ finishedListOpen: open });
  },
});
