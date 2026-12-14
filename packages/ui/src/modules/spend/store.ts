import type { StateCreator } from "zustand";

import {
  readPersistedFlag,
  writePersistedFlag,
} from "../../lib/persisted-prefs.js";
import type { PlatformStore } from "../../store.js";

const SHOW_PLAN_USE_KEY = "platform-spend-show-plan-use";

export interface SpendSlice {
  showPlanUse: boolean;
  setShowPlanUse: (show: boolean) => void;
}

export const createSpendSlice: StateCreator<
  PlatformStore,
  [],
  [],
  SpendSlice
> = (set) => ({
  showPlanUse: readPersistedFlag(SHOW_PLAN_USE_KEY, false),
  setShowPlanUse: (show) => {
    writePersistedFlag(SHOW_PLAN_USE_KEY, show);
    set({ showPlanUse: show });
  },
});
