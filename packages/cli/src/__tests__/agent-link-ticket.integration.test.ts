// TEST_OVERVIEW: `dam agent link-ticket` is how a machine gets the one-time ticket it shows its VM runner to open a link into another machine. It asks agents.linkTicket for the id it is given, with no lookup by name, and prints the ticket alone, since a program reads it. A refusal prints the reason and exits non-zero with nothing on stdout, so no caller mistakes it for a ticket.
import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";
import {
  accountOfUser,
  type Authenticated,
  type MachineLinksService,
} from "api-server-api";
import { withFakeApiServer } from "./fake-api-server.js";
import { runDam } from "./run-dam.js";

const TICKET =
  "linkticket1.agent-00000000000000aa.agent-00000000000000bb.key-1.000102030405060708090a0b0c0d0e0f.1800000030.ab";

/* UNIT_BOUNDARY_DESCRIPTION: the caller an Agent's own key proves, as the CLI inside that Agent's machine is seen by the server. */
const agentKey: Authenticated = {
  principal: {
    kind: "agent",
    id: "agent-00000000000000aa",
    account: {
      kind: "account",
      id: accountOfUser("fixture-user"),
      owner: "fixture-user",
    },
  },
  credential: {
    kind: "agentKey",
    id: "key-1",
    scopes: { itself: [], subAgents: ["terminal:manage"] },
  },
};

const withTickets = (
  ticket: MachineLinksService["ticket"],
  body: (env: Record<string, string>) => Promise<void>,
  caller: Authenticated | null = agentKey,
) =>
  withFakeApiServer(
    { ctx: { machineLinks: { ticket }, ...(caller && { caller }) } },
    ({ env }) => body(env),
  );

describe("dam agent link-ticket (integration)", () => {
  // TEST_SCENARIO: the ticket is printed alone on one line, for the id given, made out to the calling Agent and its key, without listing or reading any Agent first.
  it("prints the ticket alone", async () => {
    const asked: unknown[] = [];
    await withTickets(
      async (link) => {
        asked.push(link);
        return {
          ok: true,
          value: { ticket: TICKET, expiresAt: "2026-12-09T12:00:30.000Z" },
        };
      },
      async (env) => {
        const r = await runDam(
          ["agent", "link-ticket", "agent-00000000000000bb"],
          env,
        );
        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(r.stdout).toBe(`${TICKET}\n`);
        expect(asked).toEqual([
          {
            dialer: "agent-00000000000000aa",
            target: "agent-00000000000000bb",
            key: "key-1",
          },
        ]);
      },
    );
  });

  // TEST_SCENARIO: --json prints the ticket with its expiry, for a caller that wants both.
  it("prints the ticket and its expiry as JSON", async () => {
    await withTickets(
      async () => ({
        ok: true,
        value: { ticket: TICKET, expiresAt: "2026-12-09T12:00:30.000Z" },
      }),
      async (env) => {
        const r = await runDam(
          ["agent", "link-ticket", "agent-00000000000000bb", "--json"],
          env,
        );
        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(JSON.parse(r.stdout)).toEqual({
          ticket: TICKET,
          expiresAt: "2026-12-09T12:00:30.000Z",
        });
      },
    );
  });

  // TEST_SCENARIO: the platform answers not found for a machine the Agent may not enter; the command says what an Agent may enter and prints no ticket.
  it("prints no ticket for a machine the agent may not enter", async () => {
    await withTickets(
      async () => {
        throw new TRPCError({ code: "NOT_FOUND" });
      },
      async (env) => {
        const r = await runDam(
          ["agent", "link-ticket", "agent-00000000000000cc"],
          env,
        );
        expect(r.exitCode).not.toBe(0);
        expect(r.stdout).toBe("");
        expect(r.stderr).toContain(
          "an agent enters only its own sub-agents and Environments",
        );
      },
    );
  });

  // TEST_SCENARIO: a person's credential is refused by the platform with its reason, which is printed as it came, and no ticket is asked for.
  it("prints the platform's reason when it refuses a person", async () => {
    let asked = false;
    await withTickets(
      async () => {
        asked = true;
        return { ok: false, error: { type: "NoRunner" } };
      },
      async (env) => {
        const r = await runDam(
          ["agent", "link-ticket", "agent-00000000000000cc"],
          env,
        );
        expect(r.exitCode).not.toBe(0);
        expect(r.stdout).toBe("");
        expect(r.stderr).toContain("Only an agent opens a link");
        expect(asked).toBe(false);
      },
      null,
    );
  });
});
