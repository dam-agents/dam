import { createHmac } from "node:crypto";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The link ticket: the access decision's answer
 * that one machine may open one link into another, in a form the VM runner
 * checks without asking anyone. It is the text
 * `linkticket1.<dialer>.<target>.<key>.<nonce>.<expires>.<mac>`: the machine
 * that dials, the machine it reaches, the id of the API key the decision was
 * made with, 32 hex digits no ticket shares, the Unix second it expires at,
 * and an HMAC-SHA256 under the runner's ticket key over everything before the
 * last dot. The runner admits a ticket only from the machine it names, once,
 * before it expires. Signing refuses a field that is not in its one
 * spelling, so no field can carry a dot and stand for two. Held to the
 * runner's contract/link-ticket.json with the runner's own check.
 */
export interface LinkTicketClaims {
  dialer: string;
  target: string;
  key: string;
  nonce: string;
  expires: number;
}

/* UNIT_BOUNDARY_DESCRIPTION: how long a ticket lives: long enough to carry it from the answer to the dial inside one machine, and no longer. The runner refuses one that claims more than two minutes. */
export const LINK_TICKET_LIFETIME_S = 30;

const PREFIX = "linkticket1";
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NONCE = /^[0-9a-f]{32}$/;
const TICKET_KEY = /^[0-9a-f]{64}$/;

function keyBytes(ticketKey: string): Buffer {
  if (!TICKET_KEY.test(ticketKey)) throw new Error("not a runner ticket key");
  return Buffer.from(ticketKey, "hex");
}

export function signLinkTicket(
  ticketKey: string,
  claims: LinkTicketClaims,
): string {
  const { dialer, target, key, nonce, expires } = claims;
  const spelled =
    ID.test(dialer) &&
    ID.test(target) &&
    ID.test(key) &&
    NONCE.test(nonce) &&
    Number.isSafeInteger(expires) &&
    expires > 0;
  if (!spelled) throw new Error("a link ticket field is not in its spelling");
  const signed = [PREFIX, dialer, target, key, nonce, String(expires)].join(
    ".",
  );
  const mac = createHmac("sha256", keyBytes(ticketKey))
    .update(signed)
    .digest("hex");
  return `${signed}.${mac}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the bearer the runner's link routes ask for, which lists the open links and closes them and opens nothing else. Derived from the ticket key, so whoever may sign a ticket may also close a link, and nobody else. */
export function linksCapabilityOf(ticketKey: string): string {
  const mac = createHmac("sha256", keyBytes(ticketKey))
    .update("links")
    .digest("hex");
  return `linkscap1.${mac}`;
}
