import { test } from "@playwright/test";

import type { EditorsDriver } from "../driver.js";

export function uiEditors(): EditorsDriver {
  return {
    async name() {
      test.skip(true, "no UI driver for an agent's editors yet");
    },
    async remove() {
      test.skip(true, "no UI driver for an agent's editors yet");
    },
    async tryToName() {
      test.skip(true, "no UI driver for an agent's editors yet");
    },
  };
}
