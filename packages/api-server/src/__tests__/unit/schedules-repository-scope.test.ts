// TEST_OVERVIEW: the schedules repository holds each read and change made for a caller to that caller's scope: the owner, and the Agents the caller is bound to. These specs run the real repository on drizzle's proxy driver and read what it would send to Postgres, so the condition is shown to be in the query itself and not only in the code that calls it.
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import type { Db } from "db";
import type { ScheduleSpec } from "api-server-api";

import {
  createSchedulesRepository,
  type ScheduleScope,
  type SchedulesRepository,
} from "../../modules/schedules/infrastructure/schedules-repository.js";

const SPEC: ScheduleSpec = {
  version: "1",
  type: "cron",
  cron: "0 9 * * *",
  task: "do the thing",
  enabled: true,
  createdBy: "user",
};

function capturing() {
  const sent: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(async (sql, params) => {
    sent.push({ sql, params });
    return { rows: [] };
  }) as unknown as Db;
  return { repo: createSchedulesRepository(db, async () => null), sent };
}

const CALLS: Record<
  string,
  (repo: SchedulesRepository, scope: ScheduleScope) => Promise<unknown>
> = {
  get: (repo, scope) => repo.get("sched-1", scope),
  list: (repo, scope) => repo.list("agent-2", scope),
  listForOwner: (repo, scope) => repo.listForOwner(scope),
  updateSpec: (repo, scope) => repo.updateSpec("sched-1", scope, SPEC),
  updateName: (repo, scope) => repo.updateName("sched-1", scope, "renamed"),
  delete: (repo, scope) => repo.delete("sched-1", scope),
};

describe("a schedules query made for a caller", () => {
  // TEST_SCENARIO: a caller bound to two Agents reads, renames, changes and deletes by id, and lists. Every statement names the owner and those two Agents in its condition, so a schedule of a third Agent of the same owner matches none of them.
  it.each(Object.keys(CALLS))(
    "%s is held to the owner and the Agents in scope",
    async (call) => {
      const { repo, sent } = capturing();
      await CALLS[call]!(repo, {
        owner: "owner-1",
        agents: ["agent-1", "agent-3"],
      });

      expect(sent).toHaveLength(1);
      const [{ sql, params }] = sent as [(typeof sent)[number]];
      expect(sql).toMatch(/"owner" = \$\d+/);
      expect(sql).toMatch(/"agent_id" in \(\$\d+, \$\d+\)/);
      expect(params).toEqual(
        expect.arrayContaining(["owner-1", "agent-1", "agent-3"]),
      );
    },
  );

  // TEST_SCENARIO: a caller that reaches every Agent of its owner is held to the owner alone, as before.
  it.each(Object.keys(CALLS).filter((call) => call !== "list"))(
    "%s is held to the owner alone when every Agent is in scope",
    async (call) => {
      const { repo, sent } = capturing();
      await CALLS[call]!(repo, { owner: "owner-1", agents: "*" });

      expect(sent).toHaveLength(1);
      const [{ sql, params }] = sent as [(typeof sent)[number]];
      expect(sql).toMatch(/"owner" = \$\d+/);
      expect(sql).not.toMatch(/"agent_id" in/);
      expect(params).toContain("owner-1");
    },
  );

  // TEST_SCENARIO: a caller that reaches no Agent matches no row: a list asks the database nothing, and every statement by id carries a condition that is false, with no owner or Agent to match.
  it.each(Object.keys(CALLS))(
    "%s matches nothing when no Agent is in scope",
    async (call) => {
      const { repo, sent } = capturing();
      await CALLS[call]!(repo, { owner: "owner-1", agents: [] });

      for (const { sql, params } of sent) {
        expect(sql).toMatch(/where .*false/);
        expect(params).not.toContain("owner-1");
      }
      if (call === "listForOwner") expect(sent).toEqual([]);
    },
  );
});
