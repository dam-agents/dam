// TEST_OVERVIEW: A link between two machines opens only on a ticket, and the api-server is the only one that gives a ticket, after its access decision allowed the link. These tests hold the whole of the api-server's part: the ticket's text against the document the runner is held to; who gets a ticket through the API and for which machines, with the real decision; that the dialing machine and the key in a ticket are the ones authentication proved; and that an open link is closed once the same decision, made again, no longer allows it.
import { readFileSync } from "node:fs";
import {
  accountOfUser,
  PLATFORM_AGENT_KEY_SCOPES,
  platformKeyScopes,
  type Authenticated,
  type MachineLinksService,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLinkStanding } from "../../apps/api-server/agent-proxies/link-standing.js";
import {
  callRunner,
  type RunnerEndpoint,
} from "../../modules/agents/infrastructure/runner-endpoint.js";
import type { ApiKeyRow } from "../../modules/api-keys/domain/types.js";
import type { ValidatedApiKey } from "../../modules/api-keys/index.js";
import { createLiveApiKeyById } from "../../modules/api-keys/services/api-key-validator.js";
import { configureLogger } from "../../core/logger.js";
import {
  linksCapabilityOf,
  signLinkTicket,
  LINK_TICKET_LIFETIME_S,
} from "../../modules/machine-links/domain/link-ticket.js";
import {
  closeLinks,
  listOpenLinks,
  parseOpenLinks,
  type OpenLink,
} from "../../modules/machine-links/infrastructure/runner-links.js";
import { createLinkTickets } from "../../modules/machine-links/services/link-tickets.js";
import {
  createLinkWatch,
  LINK_RECHECK_MS,
} from "../../modules/machine-links/services/link-watch.js";
import {
  agentKeyCaller,
  callerContext,
  signedIn,
  userKeyCaller,
  worldEnforcement,
  type AccessWorld,
} from "../helpers/caller-context.js";

vi.mock(
  "../../modules/agents/infrastructure/runner-endpoint.js",
  async (original) => ({
    ...(await original<
      typeof import("../../modules/agents/infrastructure/runner-endpoint.js")
    >()),
    callRunner: vi.fn(),
  }),
);

interface Contract {
  token: string;
  ticketKey: string;
  linksCapability: string;
  ticket: {
    dialer: string;
    target: string;
    key: string;
    nonce: string;
    expires: number;
    text: string;
  };
  open: unknown;
}

const contract = JSON.parse(
  readFileSync(
    new URL("../../../../vm-runner/contract/link-ticket.json", import.meta.url),
    "utf8",
  ),
) as Contract;

const OWNER = "owner-1";
const PARENT = "agent-parent";
const CHILD = "agent-child";
const SIBLING = "agent-sibling";
const STRANGER = "agent-stranger";
const OTHERS_CHILD = "agent-others-child";

/* UNIT_BOUNDARY_DESCRIPTION: one account's Agents: a parent with two sub-agents, and another top-level Agent with a sub-agent of its own. */
const world: AccessWorld = {
  parents: {
    [CHILD]: PARENT,
    [SIBLING]: PARENT,
    [OTHERS_CHILD]: STRANGER,
  },
};

/* UNIT_BOUNDARY_DESCRIPTION: the caller the key the platform issues to an Agent proves. */
const platformKey = (agentId: string): Authenticated =>
  agentKeyCaller(agentId, PLATFORM_AGENT_KEY_SCOPES.itself, {
    subAgents: PLATFORM_AGENT_KEY_SCOPES.subAgents,
    ownerSub: OWNER,
  });

describe("the link ticket's text", () => {
  // TEST_SCENARIO: the api-server signs a ticket in TypeScript and the runner checks it in Rust, held together only by the shared document: the same key and fields give exactly its text.
  it("is what the runner's contract says", () => {
    const { text, ...claims } = contract.ticket;
    expect(signLinkTicket(contract.ticketKey, claims)).toBe(text);
  });

  // TEST_SCENARIO: the bearer that lists and closes links is derived from the ticket key, to the same value the runner derives from its token.
  it("comes with the links capability the contract says", () => {
    expect(linksCapabilityOf(contract.ticketKey)).toBe(
      contract.linksCapability,
    );
    expect(linksCapabilityOf(contract.ticketKey)).not.toContain(
      contract.ticketKey,
    );
  });

  // TEST_SCENARIO: the runner's list of open links reads as the document states it, each link with the key its ticket was decided with.
  it("reads the runner's open links", () => {
    const { dialer, target, key, nonce } = contract.ticket;
    expect(parseOpenLinks(contract.open)).toEqual([
      { id: nonce, dialer, target, key },
    ]);
    expect(() => parseOpenLinks({ links: [{ id: nonce }] })).toThrow();
  });

  // TEST_SCENARIO: a field that is not in its one spelling is never signed: an id with a dot, a space, an upper-case letter or nothing in it, a nonce of another length, an expiry that is not a whole second, and a ticket key that is not 32 bytes of hex. So a field cannot carry a separator and read as two.
  it.each([
    ["a dialer with a dot", { dialer: "agent.x" }],
    ["an empty dialer", { dialer: "" }],
    ["a target with a space", { target: "agent x" }],
    ["a target in upper case", { target: "Agent-X" }],
    ["a key with a dot", { key: "key.1" }],
    ["a short nonce", { nonce: "00" }],
    ["an upper-case nonce", { nonce: "000102030405060708090A0B0C0D0E0F" }],
    ["a fractional expiry", { expires: 1800000030.5 }],
    ["a negative expiry", { expires: -1 }],
  ])("refuses to sign %s", (_name, change) => {
    const { text: _text, ...claims } = contract.ticket;
    expect(() =>
      signLinkTicket(contract.ticketKey, { ...claims, ...change }),
    ).toThrow();
  });

  it("refuses a ticket key that is not one", () => {
    const { text: _text, ...claims } = contract.ticket;
    for (const key of ["", "00", contract.token.toUpperCase(), "zz".repeat(32)])
      expect(() => signLinkTicket(key, claims)).toThrow();
  });
});

describe("who gets a link ticket", () => {
  function setup(caller: Authenticated) {
    const machineLinks = {
      ticket: vi.fn<MachineLinksService["ticket"]>(async () => ({
        ok: true,
        value: { ticket: "linkticket1.x", expiresAt: "2026-12-09T12:00:30Z" },
      })),
    };
    const ctx = callerContext({ machineLinks }, caller, world);
    markTermsProven(ctx);
    return { api: appRouter.createCaller(ctx), machineLinks };
  }

  // TEST_SCENARIO: a parent asks for a link into its sub-agent with the key the platform issued it. The ticket names the parent as the dialer and that key, both from what authentication proved.
  it("gives a parent a ticket into its own sub-agent, made out to the parent and its key", async () => {
    const { api, machineLinks } = setup(platformKey(PARENT));
    await expect(api.agents.linkTicket({ id: CHILD })).resolves.toEqual({
      ticket: "linkticket1.x",
      expiresAt: "2026-12-09T12:00:30Z",
    });
    expect(machineLinks.ticket.mock.calls).toEqual([
      [{ dialer: PARENT, target: CHILD, key: "key-1" }],
    ]);
  });

  // TEST_SCENARIO: the call has one input, the target. A caller that sends a dialer or a key of its choosing changes nothing: the ticket is still made out to itself.
  it("takes the dialer and the key from the caller, never from the input", async () => {
    const { api, machineLinks } = setup(platformKey(PARENT));
    await api.agents.linkTicket({
      id: CHILD,
      dialer: STRANGER,
      key: "key-of-another",
    } as never);
    expect(machineLinks.ticket.mock.calls).toEqual([
      [{ dialer: PARENT, target: CHILD, key: "key-1" }],
    ]);
  });

  // TEST_SCENARIO: an Agent gets no ticket into its parent, its sibling, another Agent or another Agent's sub-agent, and none into an Agent that does not exist. Each is answered as not found, and no ticket is signed.
  it.each([
    ["a sub-agent into its parent", CHILD, PARENT],
    ["a sub-agent into its sibling", CHILD, SIBLING],
    ["an Agent into another Agent", PARENT, STRANGER],
    ["an Agent into another Agent's sub-agent", PARENT, OTHERS_CHILD],
  ])("refuses %s", async (_name, from, into) => {
    const { api, machineLinks } = setup(platformKey(from));
    await expect(api.agents.linkTicket({ id: into })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(machineLinks.ticket).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Agent gets no ticket into its own machine, a parent and a sub-agent alike: it sees itself, so it is told no, and no ticket is signed.
  it.each([
    ["a parent", PARENT],
    ["a sub-agent", CHILD],
  ])("refuses %s a ticket into itself", async (_name, self) => {
    const { api, machineLinks } = setup(platformKey(self));
    await expect(api.agents.linkTicket({ id: self })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(machineLinks.ticket).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Agent's key that does not hold `terminal:manage` on its sub-agents gets no ticket, though the Agent is the parent.
  it("refuses a parent whose key does not hold the machine on its sub-agents", async () => {
    const narrow = agentKeyCaller(PARENT, ["agents:read"], {
      subAgents: ["agents:read", "sessions:manage"],
      ownerSub: OWNER,
    });
    const { api, machineLinks } = setup(narrow);
    await expect(api.agents.linkTicket({ id: CHILD })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(machineLinks.ticket).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a person may control the machine of their Agent, and still gets no ticket: a ticket is made out to a machine, and a person has none.
  it("refuses a person, who has no machine to dial from", async () => {
    const { api, machineLinks } = setup(signedIn(OWNER));
    await expect(api.agents.linkTicket({ id: CHILD })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(machineLinks.ticket).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a person's own API key that holds the machine is refused as the person is. So is the same key in an Agent's hands, as an Agent holds it that acts as its owner: the caller it proves is the person.
  it("refuses a person's API key, also one that holds the machine", async () => {
    const { api, machineLinks } = setup(
      userKeyCaller(["agents:read", "terminal:manage"], OWNER),
    );
    await expect(api.agents.linkTicket({ id: CHILD })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(machineLinks.ticket).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an account whose machines have no runner that opens links is told so, rather than handed a ticket nothing would take.
  it("says so when no runner opens links", async () => {
    const { api, machineLinks } = setup(platformKey(PARENT));
    machineLinks.ticket.mockResolvedValueOnce({
      ok: false,
      error: { type: "NoRunner" },
    });
    await expect(api.agents.linkTicket({ id: CHILD })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });
});

describe("giving a ticket", () => {
  const runner: RunnerEndpoint = {
    url: "https://runner.test:8443",
    ca: "ca",
    usageCapability: "usagecap1.x",
    ticketKey: contract.ticketKey,
  };
  const link = { dialer: PARENT, target: CHILD, key: "key-1" };

  // TEST_SCENARIO: a ticket is signed with the ticket key of the runner the account's machines run on, names the link it was asked for, and expires half a minute from now.
  it("signs for the account's runner and expires in half a minute", async () => {
    const now = new Date("2026-12-09T12:00:00Z");
    const tickets = createLinkTickets({
      runner: async () => runner,
      now: () => now,
      nonce: () => contract.ticket.nonce,
    });
    const expires = now.getTime() / 1000 + LINK_TICKET_LIFETIME_S;
    await expect(tickets.ticket(link)).resolves.toEqual({
      ok: true,
      value: {
        ticket: signLinkTicket(contract.ticketKey, {
          ...link,
          nonce: contract.ticket.nonce,
          expires,
        }),
        expiresAt: "2026-12-09T12:00:30.000Z",
      },
    });
    expect(LINK_TICKET_LIFETIME_S).toBe(30);
  });

  // TEST_SCENARIO: every ticket has a nonce of its own, so two tickets for the same link are two tickets, each good once.
  it("gives every ticket a nonce of its own", async () => {
    const tickets = createLinkTickets({ runner: async () => runner });
    const seen = new Set<string>();
    for (let i = 0; i < 64; i++) {
      const res = await tickets.ticket(link);
      if (!res.ok) throw new Error("no ticket");
      const nonce = res.value.ticket.split(".")[4] ?? "";
      expect(nonce).toMatch(/^[0-9a-f]{32}$/);
      seen.add(nonce);
    }
    expect(seen.size).toBe(64);
  });

  // TEST_SCENARIO: an account with no runner, or with a runner whose Secret holds no ticket key because an older controller wrote it, gets no ticket.
  it("gives none without a runner that holds a ticket key", async () => {
    for (const found of [null, { ...runner, ticketKey: "" }]) {
      const tickets = createLinkTickets({ runner: async () => found });
      await expect(tickets.ticket(link)).resolves.toEqual({
        ok: false,
        error: { type: "NoRunner" },
      });
    }
  });
});

describe("whether an open link may stay open", () => {
  const KEY = "key-1";
  const open: OpenLink = {
    id: "a".repeat(32),
    dialer: PARENT,
    target: CHILD,
    key: KEY,
  };
  const platformKeyRow = (agentId: string): ValidatedApiKey => ({
    id: KEY,
    ownerSub: OWNER,
    holder: { kind: "agent", agentId, scopes: PLATFORM_AGENT_KEY_SCOPES },
  });

  function standing(
    options: {
      key?: ValidatedApiKey | null;
      ownerMayAct?: boolean;
      world?: AccessWorld;
      decide?: () => Promise<never>;
    } = {},
  ) {
    const enforcement = worldEnforcement(OWNER, options.world ?? world);
    const decide = vi.fn(options.decide ?? enforcement.decide);
    const liveKey = vi.fn(async () =>
      options.key === undefined ? platformKeyRow(PARENT) : options.key,
    );
    return {
      decide,
      liveKey,
      stillAllowed: createLinkStanding({
        liveKey,
        decide,
        ownerMayAct: async () => options.ownerMayAct ?? true,
      }),
    };
  }

  // TEST_SCENARIO: a link from a parent into its sub-agent, opened with the parent's live key, stays open: the decision is asked for the machine on the target, for the dialing Agent, with the key the ticket named.
  it("keeps a parent's link into its sub-agent", async () => {
    const { stillAllowed, decide, liveKey } = standing();
    await expect(stillAllowed(open)).resolves.toBe(true);
    expect(liveKey).toHaveBeenCalledWith(KEY);
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: expect.objectContaining({
          kind: "agent",
          id: PARENT,
        }) as object,
        credential: expect.objectContaining({
          kind: "agentKey",
          id: KEY,
        }) as object,
      }),
      "terminal:manage",
      { on: "agent", agent: { kind: "agent", agentId: CHILD } },
      expect.anything(),
    );
  });

  // TEST_SCENARIO: once the key is revoked, expired or gone, the link is closed without asking anything more.
  it("closes a link whose key is no longer live", async () => {
    const { stillAllowed, decide } = standing({ key: null });
    await expect(stillAllowed(open)).resolves.toBe(false);
    expect(decide).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the key a link names must be the dialing Agent's own. A key of another Agent, though that Agent may enter the target, and a person's key keep no link open.
  it("closes a link whose key is not the dialing Agent's", async () => {
    const anothers = standing({
      key: platformKeyRow(STRANGER),
      world: { parents: { [CHILD]: STRANGER } },
    });
    await expect(anothers.stillAllowed(open)).resolves.toBe(false);
    expect(anothers.decide).not.toHaveBeenCalled();

    const persons = standing({
      key: {
        id: KEY,
        ownerSub: OWNER,
        holder: { kind: "user", scopes: ["terminal:manage"] },
      },
    });
    await expect(persons.stillAllowed(open)).resolves.toBe(false);
    expect(persons.decide).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: when the person who answers for the Agent may no longer act, the link is closed.
  it("closes a link whose owner may no longer act", async () => {
    const { stillAllowed } = standing({ ownerMayAct: false });
    await expect(stillAllowed(open)).resolves.toBe(false);
  });

  // TEST_SCENARIO: the real decision closes what it no longer allows: a target that is not the dialer's sub-agent, a target that is gone, and a key that no longer holds the machine on sub-agents.
  it("closes a link the decision no longer allows", async () => {
    const notItsChild = standing({ world: { parents: { [CHILD]: STRANGER } } });
    await expect(notItsChild.stillAllowed(open)).resolves.toBe(false);

    const gone = standing({
      world: { ownerOf: (id) => (id === CHILD ? null : OWNER) },
    });
    await expect(gone.stillAllowed(open)).resolves.toBe(false);

    const narrowed = standing({
      key: {
        id: KEY,
        ownerSub: OWNER,
        holder: {
          kind: "agent",
          agentId: PARENT,
          scopes: { itself: ["agents:read"], subAgents: ["sessions:manage"] },
        },
      },
    });
    await expect(narrowed.stillAllowed(open)).resolves.toBe(false);
  });

  // TEST_SCENARIO: a decision that cannot be made, because the store is down, closes the link, as a socket through the api-server is closed when its check fails.
  it("closes a link when the decision cannot be made", async () => {
    const { stillAllowed } = standing({
      decide: async () => {
        throw new Error("database is down");
      },
    });
    await expect(stillAllowed(open)).resolves.toBe(false);
  });

  // TEST_SCENARIO: the account the dialing Agent acts in is its owner's, taken from the key's row.
  it("decides inside the key owner's account", async () => {
    const { stillAllowed, decide } = standing();
    await stillAllowed(open);
    expect(decide.mock.calls[0]?.[0]).toMatchObject({
      principal: { account: { id: accountOfUser(OWNER), owner: OWNER } },
    });
  });
});

describe("the watch over open links", () => {
  const runnerA: RunnerEndpoint = {
    url: "https://a",
    ca: "",
    usageCapability: "",
    ticketKey: "k",
  };
  const runnerB: RunnerEndpoint = {
    url: "https://b",
    ca: "",
    usageCapability: "",
    ticketKey: "k",
  };
  /* UNIT_BOUNDARY_DESCRIPTION: an open link decided with a key of its own, so each link here gets a decision of its own. */
  const link = (id: string, key = `key-${id}`): OpenLink => ({
    id,
    dialer: PARENT,
    target: CHILD,
    key,
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /* UNIT_BOUNDARY_DESCRIPTION: every line the logger writes from here on, debug included, until the test puts the logger back. */
  function captureLogs() {
    const lines: { level: string; msg: string; url?: string }[] = [];
    configureLogger({
      level: "debug",
      write: (line) => lines.push(JSON.parse(line)),
    });
    return lines;
  }

  function watch(options: {
    links: Record<string, OpenLink[] | Error>;
    allowed: (link: OpenLink) => Promise<boolean>;
    runners?: () => Promise<RunnerEndpoint[]>;
    stepDeadlineMs?: number;
  }) {
    const revoked = new Set<() => void>();
    const close = vi.fn(
      async (_runner: RunnerEndpoint, ids: readonly string[]) => ids.length,
    );
    const openLinks = vi.fn(async (runner: RunnerEndpoint) => {
      const found = options.links[runner.url] ?? [];
      if (found instanceof Error) throw found;
      return found;
    });
    return {
      close,
      openLinks,
      revoked,
      watch: createLinkWatch({
        runners: options.runners ?? (async () => [runnerA, runnerB]),
        openLinks,
        close,
        stillAllowed: options.allowed,
        keyRevoked: (onRevoked) => {
          revoked.add(onRevoked);
          return () => revoked.delete(onRevoked);
        },
        stepDeadlineMs: options.stepDeadlineMs,
      }),
    };
  }

  // TEST_SCENARIO: one sweep asks every runner for its open links, decides each, and closes on its own runner exactly the ones no longer allowed.
  it("closes the links no longer allowed, on their own runner", async () => {
    const { watch: links, close } = watch({
      links: {
        "https://a": [link("keep-1"), link("drop-1"), link("drop-2")],
        "https://b": [link("keep-2")],
      },
      allowed: async ({ id }) => id.startsWith("keep"),
    });
    await links.sweep();
    expect(close.mock.calls).toEqual([[runnerA, ["drop-1", "drop-2"]]]);
  });

  // TEST_SCENARIO: with every link still allowed, nothing is closed and no runner is asked to close.
  it("closes nothing while every link is allowed", async () => {
    const { watch: links, close } = watch({
      links: { "https://a": [link("1")], "https://b": [link("2")] },
      allowed: async () => true,
    });
    await links.sweep();
    expect(close).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a link whose decision throws is closed, and the others are decided all the same.
  it("closes a link it could not decide", async () => {
    const { watch: links, close } = watch({
      links: { "https://a": [link("ok"), link("broken")] },
      allowed: async ({ id }) => {
        if (id === "broken") throw new Error("no answer");
        return true;
      },
    });
    await links.sweep();
    expect(close.mock.calls).toEqual([[runnerA, ["broken"]]]);
  });

  // TEST_SCENARIO: a runner that cannot be reached keeps its links, since nothing can close them, and the other runner's links are still decided and closed.
  it("goes on to the next runner when one cannot be reached", async () => {
    const { watch: links, close } = watch({
      links: { "https://a": new Error("timeout"), "https://b": [link("drop")] },
      allowed: async () => false,
    });
    await expect(links.sweep()).resolves.toBeUndefined();
    expect(close.mock.calls).toEqual([[runnerB, ["drop"]]]);
  });

  // TEST_SCENARIO: a runner that fails the same way on every sweep — its Service gone, or its Secret holding no ticket key — is tried on every sweep but warned about once; a new reason warns again, a runner that answers again is logged as recovered, and one that fails after that warns anew.
  it("warns once for each reason a runner keeps failing for", async () => {
    const lines = captureLogs();
    try {
      const links: Record<string, OpenLink[] | Error> = {
        "https://a": new Error("getaddrinfo ENOTFOUND a"),
        "https://b": [],
      };
      const { watch: sweeps, openLinks } = watch({
        links,
        allowed: async () => true,
      });
      const warned = () =>
        lines
          .filter(({ level }) => level === "warn")
          .map(({ msg, url }) => [msg, url]);

      await sweeps.sweep();
      await sweeps.sweep();
      await sweeps.sweep();
      expect(openLinks.mock.calls.filter(([r]) => r === runnerA)).toHaveLength(
        3,
      );
      expect(warned()).toEqual([["machine_links.sweep_failed", "https://a"]]);
      expect(
        lines.filter(
          ({ level, msg }) =>
            level === "debug" && msg === "machine_links.sweep_failed",
        ),
      ).toHaveLength(2);

      links["https://a"] = new Error("runner GET /links timed out");
      await sweeps.sweep();
      expect(warned()).toHaveLength(2);

      links["https://a"] = [];
      await sweeps.sweep();
      await sweeps.sweep();
      expect(
        lines
          .filter(({ msg }) => msg === "machine_links.sweep_recovered")
          .map(({ url }) => url),
      ).toEqual(["https://a"]);

      links["https://a"] = new Error("runner GET /links timed out");
      await sweeps.sweep();
      expect(warned()).toHaveLength(3);
    } finally {
      configureLogger({
        level: "info",
        write: (line) => process.stdout.write(line),
      });
    }
  });

  // TEST_SCENARIO: a runner that leaves the list and comes back failing the same way is warned about again: what is kept of a failing runner goes with it.
  it("forgets a failing runner that is no longer listed", async () => {
    const lines = captureLogs();
    try {
      let listed = [runnerA];
      const { watch: sweeps } = watch({
        links: { "https://a": new Error("no ticket key") },
        allowed: async () => true,
        runners: async () => listed,
      });
      await sweeps.sweep();
      listed = [];
      await sweeps.sweep();
      listed = [runnerA];
      await sweeps.sweep();
      expect(
        lines.filter(
          ({ level, msg }) =>
            level === "warn" && msg === "machine_links.sweep_failed",
        ),
      ).toHaveLength(2);
    } finally {
      configureLogger({
        level: "info",
        write: (line) => process.stdout.write(line),
      });
    }
  });

  // TEST_SCENARIO: a sweep asked for while one runs does not run beside it: one more sweep follows, so a change that arrived mid-sweep is still seen.
  it("runs once more after a sweep that was asked for meanwhile", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { watch: links, openLinks } = watch({
      links: { "https://a": [link("1")] },
      allowed: async () => {
        await gate;
        return true;
      },
    });
    const first = links.sweep();
    const second = links.sweep();
    const third = links.sweep();
    release();
    await Promise.all([first, second, third]);
    expect(openLinks.mock.calls.filter(([r]) => r === runnerA)).toHaveLength(2);
  });

  // TEST_SCENARIO: links that share a dialer, a target and a key share one decision: a machine that holds many links costs one answer, and all of them are closed or kept together.
  it("asks the decision once for links that share a dialer, a target and a key", async () => {
    const allowed = vi.fn(async ({ key }: OpenLink) => key === "kept");
    const { watch: links, close } = watch({
      links: {
        "https://a": [
          link("1", "kept"),
          link("2", "gone"),
          link("3", "kept"),
          link("4", "gone"),
        ],
      },
      allowed,
    });
    await links.sweep();
    expect(allowed).toHaveBeenCalledTimes(2);
    expect(close.mock.calls).toEqual([[runnerA, ["2", "4"]]]);
  });

  // TEST_SCENARIO: a decision that never answers is a decision that could not be made: past the deadline its link is closed, the others are decided, and the sweep ends.
  it("closes a link whose decision never answers, and ends the sweep", async () => {
    const { watch: links, close } = watch({
      links: { "https://a": [link("stuck"), link("ok")] },
      allowed: ({ id }) =>
        id === "stuck" ? new Promise<boolean>(() => {}) : Promise.resolve(true),
      stepDeadlineMs: 20,
    });
    await links.sweep();
    expect(close.mock.calls).toEqual([[runnerA, ["stuck"]]]);
  });

  // TEST_SCENARIO: a list of runners that never answers ends its sweep at the deadline with nothing closed, and the next sweep runs: a call that hangs cannot hold the watch still.
  it("ends a sweep whose list of runners never answers, and sweeps again", async () => {
    let hang = true;
    const {
      watch: links,
      close,
      openLinks,
    } = watch({
      links: { "https://a": [link("drop")] },
      allowed: async () => false,
      runners: () =>
        hang
          ? new Promise<RunnerEndpoint[]>(() => {})
          : Promise.resolve([runnerA]),
      stepDeadlineMs: 20,
    });
    await links.sweep();
    expect(openLinks).not.toHaveBeenCalled();
    hang = false;
    await links.sweep();
    expect(close.mock.calls).toEqual([[runnerA, ["drop"]]]);
  });

  // TEST_SCENARIO: once started, the watch sweeps every minute and at once when a key is revoked; once stopped, it does neither and no longer listens for revocations.
  it("sweeps every minute and at once on a revoked key, until it is stopped", async () => {
    vi.useFakeTimers();
    const {
      watch: links,
      openLinks,
      revoked,
    } = watch({
      links: {},
      allowed: async () => true,
      runners: async () => [runnerA],
    });
    const stop = links.start();
    expect(openLinks).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(LINK_RECHECK_MS);
    expect(openLinks).toHaveBeenCalledTimes(1);
    expect(revoked.size).toBe(1);
    for (const onRevoked of revoked) onRevoked();
    await vi.advanceTimersByTimeAsync(0);
    expect(openLinks).toHaveBeenCalledTimes(2);
    stop();
    expect(revoked.size).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * LINK_RECHECK_MS);
    expect(openLinks).toHaveBeenCalledTimes(2);
  });
});

describe("the runner's link routes", () => {
  const runner: RunnerEndpoint = {
    url: "https://runner.test:8443",
    ca: "ca",
    usageCapability: "usagecap1.x",
    ticketKey: contract.ticketKey,
  };
  const call = vi.mocked(callRunner);

  afterEach(() => {
    call.mockReset();
  });

  // TEST_SCENARIO: the list is a GET of /links with the bearer derived from the runner's ticket key, and reads as the document states it.
  it("lists a runner's open links with the links capability", async () => {
    call.mockResolvedValueOnce(JSON.stringify(contract.open));
    await expect(listOpenLinks(runner)).resolves.toEqual(
      parseOpenLinks(contract.open),
    );
    expect(call.mock.calls).toEqual([
      [
        runner,
        { method: "GET", path: "/links", bearer: contract.linksCapability },
      ],
    ]);
  });

  // TEST_SCENARIO: the close is a POST of /links/close with the same bearer and the ids, and answers how many the runner closed; with no id there is nothing to ask.
  it("closes links by their ids with the links capability", async () => {
    call.mockResolvedValueOnce(JSON.stringify({ closed: 2 }));
    await expect(closeLinks(runner, ["a", "b"])).resolves.toBe(2);
    expect(call.mock.calls).toEqual([
      [
        runner,
        {
          method: "POST",
          path: "/links/close",
          bearer: contract.linksCapability,
          body: JSON.stringify({ ids: ["a", "b"] }),
        },
      ],
    ]);
    await expect(closeLinks(runner, [])).resolves.toBe(0);
    expect(call).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: a runner whose Secret holds no ticket key may still hold links, so asking it is an error the watch logs, never an empty list that reads as "no links"; and an answer that is not the document's shape is an error too.
  it("fails rather than reading a runner it cannot ask as one with no links", async () => {
    const keyless = { ...runner, ticketKey: "" };
    await expect(listOpenLinks(keyless)).rejects.toThrow(/no ticket key/);
    await expect(closeLinks(keyless, ["a"])).rejects.toThrow(/no ticket key/);
    expect(call).not.toHaveBeenCalled();
    call.mockResolvedValueOnce(JSON.stringify({ links: [{ id: "a" }] }));
    await expect(listOpenLinks(runner)).rejects.toThrow();
  });
});

describe("a key read by its id", () => {
  const row = (change: Partial<ApiKeyRow> = {}): ApiKeyRow => ({
    id: "key-1",
    ownerSub: OWNER,
    name: "platform",
    hash: "hash",
    scopes: [],
    agentId: PARENT,
    subAgentScopes: [],
    expiresAt: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    lastUsedAt: null,
    revokedAt: null,
    revokedReason: null,
    holdsRoles: true,
    ...change,
  });
  const read = (found: ApiKeyRow | null) =>
    createLiveApiKeyById(async () => found)("key-1");

  // TEST_SCENARIO: a live key reads as authentication reads it: the Agent it was made for, in its owner's account, with the lists the platform's key holds: here no switch, so its roles' reads.
  it("reads a live key as authentication does", async () => {
    await expect(read(row())).resolves.toEqual({
      id: "key-1",
      ownerSub: OWNER,
      holder: {
        kind: "agent",
        agentId: PARENT,
        scopes: platformKeyScopes({ itself: [], subAgents: [] }),
      },
    });
  });

  // TEST_SCENARIO: a key that is revoked, expired or gone is no key: whatever was opened on its decision is closed.
  it.each([
    ["revoked", row({ revokedAt: new Date("2026-12-02T00:00:00Z") })],
    ["expired", row({ expiresAt: new Date("2026-12-02T00:00:00Z") })],
    ["gone", null],
  ])("reads a %s key as no key", async (_name, found) => {
    await expect(read(found)).resolves.toBeNull();
  });
});
