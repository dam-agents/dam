// TEST_OVERVIEW: A send is recorded in the browser from the moment it is sent, under its prompt id, as still sending, and the record goes when the runtime confirms the prompt. A record still sending after a reload was never confirmed and is sent again; a record of a send that failed keeps its reason and stays, shown with Retry, whatever confirmation arrives.
import { describe, expect, it } from "vitest";

import type { KeyValueStore } from "../../lib/safe-storage.js";
import {
  forgetSending,
  readUndelivered,
  rememberUndelivered,
  SENDING_REASON,
  undeliveredRecordOf,
} from "../../modules/sessions/lib/undelivered-store.js";

function memoryStore(): KeyValueStore {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
    keys: () => [...items.keys()],
  };
}

const KEY = "agent-1:session-1";

const record = (id: string, reason: string) =>
  undeliveredRecordOf({
    id,
    text: `text of ${id}`,
    reason,
    recordedAt: "2026-12-09T10:00:00.000Z",
  });

describe("a send's record", () => {
  // TEST_SCENARIO: the runtime confirms a prompt that is still sending; its record goes, and a failed send's record under another id stays.
  it("goes when the runtime confirms the prompt", () => {
    const store = memoryStore();
    rememberUndelivered(KEY, record("p-1", SENDING_REASON), store);
    rememberUndelivered(KEY, record("p-2", "Not delivered."), store);

    forgetSending(KEY, "p-1", store);

    expect(readUndelivered(KEY, store).map((r) => r.id)).toEqual(["p-2"]);
  });

  // TEST_SCENARIO: a confirmation for a send that had already failed does not clear its failure, which the person still sees with Retry.
  it("keeps a failed send's record", () => {
    const store = memoryStore();
    rememberUndelivered(KEY, record("p-2", "Not delivered."), store);

    forgetSending(KEY, "p-2", store);

    expect(readUndelivered(KEY, store).map((r) => r.reason)).toEqual([
      "Not delivered.",
    ]);
  });
});
