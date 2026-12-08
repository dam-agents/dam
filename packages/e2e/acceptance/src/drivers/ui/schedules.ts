import { test } from "@playwright/test";

import type { SchedulesDriver } from "../driver.js";

export function uiSchedules(): SchedulesDriver {
  return {
    async make() {
      test.skip(true, "no UI driver for an agent's schedules yet");
    },
    async expectListed() {
      test.skip(true, "no UI driver for an agent's schedules yet");
    },
  };
}
