import { randomBytes } from "node:crypto";
import type { LinkTicket, MachineLinksService } from "api-server-api";
import { err, ok } from "../../../core/result.js";
import type { RunnerEndpoint } from "../../agents/infrastructure/runner-endpoint.js";
import {
  LINK_TICKET_LIFETIME_S,
  signLinkTicket,
} from "../domain/link-ticket.js";

export interface LinkTicketsDeps {
  /* UNIT_BOUNDARY_DESCRIPTION: the runner the account's machines run on, or null when it has none. */
  runner: () => Promise<RunnerEndpoint | null>;
  now?: () => Date;
  nonce?: () => string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Gives a link ticket. It decides nothing: the
 * procedure that calls it has already been allowed `terminal:manage` on the
 * target for this caller, and passes the Agent and the key that
 * authentication proved, never one a caller named. The ticket is signed for
 * the runner the account's machines run on, so it opens nothing on another
 * runner. Every ticket has a nonce of its own from the system's random
 * source and lives LINK_TICKET_LIFETIME_S.
 */
export function createLinkTickets(deps: LinkTicketsDeps): MachineLinksService {
  const now = deps.now ?? (() => new Date());
  const nonce = deps.nonce ?? (() => randomBytes(16).toString("hex"));
  return {
    ticket: async ({ dialer, target, key }) => {
      const runner = await deps.runner();
      if (!runner?.ticketKey) return err({ type: "NoRunner" });
      const expires =
        Math.floor(now().getTime() / 1000) + LINK_TICKET_LIFETIME_S;
      const ticket: LinkTicket = {
        ticket: signLinkTicket(runner.ticketKey, {
          dialer,
          target,
          key,
          nonce: nonce(),
          expires,
        }),
        expiresAt: new Date(expires * 1000).toISOString(),
      };
      return ok(ticket);
    },
  };
}
