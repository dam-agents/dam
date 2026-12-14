import { sql, type DbTx } from "db";
import type { HarnessConfigEventPayload } from "agent-runtime-api";
import type { OutboxRepo } from "../../runtime-delivery/index.js";
import {
  EVENT_TTL_MS,
  harnessConfigEvent,
} from "../domain/harness-config-event.js";

export type QueueHarnessConfigEvent = (
  tx: DbTx,
  agentId: string,
  change: HarnessConfigEventPayload,
) => Promise<void>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: writes a harness-config event on the caller's
 * transaction. The event id carries the Agent's dedupe timestamp, and the
 * runtime skips an event that is not newer than the last one it ran, so the
 * timestamp is allocated under the outbox row lock and above every
 * harness-config event the Agent already holds.
 */
export function createHarnessConfigEventWriter(deps: {
  outboxRepo: OutboxRepo;
  now?: () => number;
}): QueueHarnessConfigEvent {
  const now = deps.now ?? (() => Date.now());

  return async (tx, agentId, change) => {
    const version = await deps.outboxRepo.bumpVersion(agentId, tx, false);
    const rows = (await tx.execute(sql`
      SELECT coalesce(max(substring(id from '([0-9]+)$')::bigint), 0) AS at
      FROM runtime_events
      WHERE agent_id = ${agentId} AND kind = 'harness-config'
    `)) as unknown as { at: string }[];
    const at = Math.max(now(), Number(rows[0]?.at ?? 0) + 1);
    await deps.outboxRepo.insertEvent(
      {
        ...harnessConfigEvent(agentId, change, at, new Date(at + EVENT_TTL_MS)),
        agentId,
        version,
      },
      tx,
    );
  };
}
