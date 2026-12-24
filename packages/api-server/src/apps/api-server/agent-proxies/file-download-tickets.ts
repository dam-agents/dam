import crypto from "node:crypto";
import type { Authenticated } from "api-server-api";
import type { TtlStore } from "../../../core/ttl-store.js";

export const FILE_DOWNLOAD_TICKET_TTL_MS = 60 * 60_000;

const TICKET_PREFIX = "fdt_";
const TICKET_SHAPE = /^fdt_[A-Za-z0-9_-]{43}$/;

export interface FileDownloadTicketHolder {
  caller: Authenticated;
  agentId: string;
  path: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the tickets a browser downloads an Agent's file with. A browser saves a file of any size to disk only when it opens the address itself, and it cannot send the person's sign-in with that, so the address carries a ticket: a random name the platform keeps for an hour, for one person and one file. A ticket is read, not spent, because the browser opens the same address again to resume a download that was cut. It grants nothing by itself: who holds it is decided on the Agent again each time it is used. */
export interface FileDownloadTickets {
  mint(holder: FileDownloadTicketHolder): Promise<string>;
  redeem(ticket: string | undefined): Promise<FileDownloadTicketHolder | null>;
}

export function createFileDownloadTickets(deps: {
  held: TtlStore<FileDownloadTicketHolder>;
}): FileDownloadTickets {
  return {
    async mint(holder) {
      const ticket =
        TICKET_PREFIX + crypto.randomBytes(32).toString("base64url");
      await deps.held.set(ticket, holder);
      return ticket;
    },
    async redeem(ticket) {
      return ticket !== undefined && TICKET_SHAPE.test(ticket)
        ? deps.held.peek(ticket)
        : null;
    },
  };
}
