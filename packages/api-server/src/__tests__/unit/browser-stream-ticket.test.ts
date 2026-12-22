// TEST_OVERVIEW: The browser panel's stream page draws what an Agent's machine sends, so it never holds the person's sign-in. It holds a ticket: a name the platform keeps for a few minutes for one person and one Agent. The stream's socket is admitted by that ticket alone, as the person it was given to, and still only where that person may reach the Agent.
import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import {
  BROWSER_STREAM_TICKET_TTL_MS,
  createBrowserStreamTickets,
  type StreamTicketHolder,
} from "../../apps/api-server/agent-proxies/browser-stream-tickets.js";
import { createRelayAdmission } from "../../apps/api-server/agent-proxies/upgrade.js";
import {
  noAccessChanges,
  signedIn,
  verified,
  worldEnforcement,
} from "../helpers/caller-context.js";

const SIGN_IN = "the-persons-access-token";

function world(now: { ms: number } = { ms: 0 }) {
  const tickets = createBrowserStreamTickets({
    held: createMemoryTtlStore<StreamTicketHolder>(
      BROWSER_STREAM_TICKET_TTL_MS,
      () => now.ms,
    ),
  });
  const admission = createRelayAdmission({
    authenticate: async (token) =>
      token === SIGN_IN
        ? { ok: true, principal: verified(signedIn("alice")) }
        : { ok: false, kind: "unauthorized" },
    ...worldEnforcement("alice"),
    accessChanges: noAccessChanges,
    isTermsAccepted: async () => true,
    surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
    ticket: tickets.redeem,
  });
  const open = (agentId: string, token: string | null, bearer?: string) =>
    admission(
      {
        headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
        socket: {},
      } as IncomingMessage,
      new URL(
        `http://x/api/public/browser-stream/${agentId}/api/websockets${token === null ? "" : `?token=${encodeURIComponent(token)}`}`,
      ),
      agentId,
      { kind: "browser", permission: "sessions:manage" },
    );
  const mint = (agentId: string, sub = "alice") =>
    tickets.mint({
      agentId,
      caller: signedIn(sub),
      surface: "ui",
      viewerOrigin: "https://app.example.test",
    });
  return { tickets, open, mint, now };
}

describe("a ticket for the browser stream", () => {
  // TEST_SCENARIO: the page opens its socket with the ticket in its address, and opens it again with the same one whenever the stream closes. The socket is admitted each time as the person the ticket was given to, from the client that asked.
  it("opens the Agent's stream as the person it was given to, more than once", async () => {
    const { open, mint } = world();
    const ticket = await mint("bot");
    expect(ticket).toMatch(/^bst_[A-Za-z0-9_-]{43}$/);
    for (const _ of [1, 2])
      expect(await open("bot", ticket)).toMatchObject({
        ok: true,
        caller: { principal: { kind: "user", id: "alice" } },
        surface: "ui",
      });
  });

  // TEST_SCENARIO: whatever runs in the stream page can read the page's address. A ticket taken from it opens no other Agent's stream, an invented one opens nothing, and one past its few minutes opens nothing.
  it("opens nothing for another Agent, when unknown, or past its time", async () => {
    const { open, mint, now } = world();
    const ticket = await mint("bot");
    expect(await open("other", ticket)).toEqual({
      ok: false,
      kind: "unauthorized",
    });
    expect(await open("bot", `bst_${"A".repeat(43)}`)).toEqual({
      ok: false,
      kind: "unauthorized",
    });
    expect(await open("bot", null)).toEqual({
      ok: false,
      kind: "missing-token",
    });
    now.ms += BROWSER_STREAM_TICKET_TTL_MS + 1;
    expect(await open("bot", ticket)).toEqual({
      ok: false,
      kind: "unauthorized",
    });
  });

  // TEST_SCENARIO: the stream page must never need the person's sign-in, so the stream's socket takes none: a sign-in that every other relay admits is refused here, in the address and in a header.
  it("refuses a sign-in where a ticket is asked", async () => {
    const { open } = world();
    expect(await open("bot", SIGN_IN)).toEqual({
      ok: false,
      kind: "unauthorized",
    });
    expect(await open("bot", null, SIGN_IN)).toEqual({
      ok: false,
      kind: "unauthorized",
    });
  });

  // TEST_SCENARIO: a ticket names who asks, never what they may do: the socket is still decided where every call on the Agent is. A ticket given to a person who may not reach the Agent opens nothing.
  it("is still decided on the Agent", async () => {
    const { open, mint } = world();
    const ticket = await mint("bot", "mallory");
    expect(await open("bot", ticket)).toMatchObject({ ok: false });
  });
});
