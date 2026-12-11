// TEST_OVERVIEW: A one-time task tied to a Session finds that Session among this runtime's own: by its id, or by the reference a schedule stored before ids recorded. A Session this runtime does not hold, or one deleted since, is gone, and a report-back result for it is dropped rather than delivered elsewhere.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionMode, SessionType } from "api-server-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileDocumentStoreBackend } from "../../core/document-store.js";
import {
  createSessionMetadataStore,
  type SessionMetadataStore,
} from "../../modules/acp/infrastructure/session-metadata-store.js";
import {
  createOnceReporter,
  findOriginSession,
} from "../../modules/acp/services/once-reporter.js";
import type { TriggerSessionDriver } from "../../modules/acp/services/trigger-session-driver.js";

let dir: string;
let sessions: SessionMetadataStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "once-reporter-"));
  sessions = createSessionMetadataStore(createFileDocumentStoreBackend(dir));
  sessions.set("sess-1", {
    type: SessionType.Regular,
    mode: SessionMode.Chat,
    ref: "ref-1",
  });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the Session a one-time task was scheduled from", () => {
  // TEST_SCENARIO: a Session this runtime holds is found by its id and, for a stored schedule, by its reference; an id or reference it holds no Session under, and a Session deleted since, find nothing.
  it("is found by id or by a stored reference while it is this runtime's", () => {
    expect(findOriginSession(sessions, { sessionId: "sess-1" })).toBe("sess-1");
    expect(findOriginSession(sessions, { sessionRef: "ref-1" })).toBe("sess-1");
    expect(
      findOriginSession(sessions, { sessionId: "another-agents" }),
    ).toBeUndefined();
    expect(
      findOriginSession(sessions, { sessionRef: "ref-2" }),
    ).toBeUndefined();

    sessions.tombstone("sess-1");
    expect(
      findOriginSession(sessions, { sessionId: "sess-1" }),
    ).toBeUndefined();
    expect(
      findOriginSession(sessions, { sessionRef: "ref-1" }),
    ).toBeUndefined();
  });

  // TEST_SCENARIO: a report-back result goes as a new unattended turn into the Session it names, by id or by stored reference, and is dropped when that Session is not one this runtime holds.
  it("receives a report-back result, or drops it when it is gone", async () => {
    const started: Parameters<TriggerSessionDriver["start"]>[0][] = [];
    const logs: string[] = [];
    const report = createOnceReporter({
      driver: {
        cancel: async () => true,
        async start(opts) {
          started.push(opts);
          return { sessionId: opts.resumeSessionId ?? "new" };
        },
      },
      findOriginSession: (origin) => findOriginSession(sessions, origin),
      log: (msg) => logs.push(msg),
    });
    const turn = {
      sessionId: "run-1",
      reportName: "check back",
      text: "done",
      truncated: false,
    };

    report({ ...turn, reportTo: { sessionId: "sess-1" } });
    report({ ...turn, reportTo: { sessionRef: "ref-1" } });
    report({ ...turn, reportTo: { sessionId: "unknown" } });
    await Promise.resolve();

    expect(started.map((s) => [s.resumeSessionId, s.unattended])).toEqual([
      ["sess-1", true],
      ["sess-1", true],
    ]);
    expect(started[0]?.task).toContain('one-time task "check back"');
    expect(logs).toEqual([expect.stringContaining("dropped")]);
  });
});
