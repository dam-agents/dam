import type { SpendSessions } from "api-server-api";
import { foldSessions } from "../domain/sessions.js";
import type { CallWindow } from "../domain/ledger.js";
import type { SpendLedger } from "../infrastructure/spend-ledger.js";

export async function readSessionSpend(
  deps: { ledger: SpendLedger },
  query: {
    ownerSub: string;
    agentId: string;
    from: string;
    to: string;
    at?: CallWindow;
    sessionIds?: readonly string[];
    limit: number;
  },
): Promise<SpendSessions> {
  const { ownerSub, agentId, from, to, at, sessionIds, limit } = query;
  const own = await deps.ledger.sessionRows({
    ownerSub,
    callingAgentIds: [agentId],
    ...(sessionIds && { sessionIds }),
    withSessionOnly: true,
    from,
    to,
    ...(at && { at }),
  });
  return foldSessions({
    own,
    ...(sessionIds && { sessionIds }),
    limit,
  });
}
