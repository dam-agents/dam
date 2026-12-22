import crypto from "node:crypto";
import type { Authenticated } from "api-server-api";
import type { TtlStore } from "../../../core/ttl-store.js";

export const BROWSER_STREAM_TICKET_TTL_MS = 5 * 60_000;

const TICKET_PREFIX = "bst_";
const TICKET_SHAPE = /^bst_[A-Za-z0-9_-]{43}$/;

export interface StreamTicketHolder {
  agentId: string;
  caller: Authenticated;
  surface: string;
  viewerOrigin: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the tickets that open the browser panel's stream. The stream page draws what an Agent's machine sends and carries its credential in its own address, so it never holds the person's sign-in: it holds a ticket, a random name the platform keeps for a few minutes, for the one person who asked and the one Agent they asked for. A ticket opens that Agent's stream socket and nothing else, no API call reads it, and one for another Agent, an unknown one or one past its time opens nothing. A ticket is read, not spent, because the stream client opens its socket again with the same address whenever it closes. */
export interface BrowserStreamTickets {
  mint(holder: StreamTicketHolder): Promise<string>;
  redeem(
    ticket: string | null,
    agentId: string,
  ): Promise<Pick<
    StreamTicketHolder,
    "caller" | "surface" | "viewerOrigin"
  > | null>;
}

export function createBrowserStreamTickets(deps: {
  held: TtlStore<StreamTicketHolder>;
}): BrowserStreamTickets {
  return {
    async mint(holder) {
      const ticket =
        TICKET_PREFIX + crypto.randomBytes(32).toString("base64url");
      await deps.held.set(ticket, holder);
      return ticket;
    },
    async redeem(ticket, agentId) {
      if (ticket === null || !TICKET_SHAPE.test(ticket)) return null;
      const holder = await deps.held.peek(ticket);
      if (holder === null || holder.agentId !== agentId) return null;
      return {
        caller: holder.caller,
        surface: holder.surface,
        viewerOrigin: holder.viewerOrigin,
      };
    },
  };
}
