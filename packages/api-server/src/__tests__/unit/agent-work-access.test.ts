// TEST_OVERVIEW: who may call each procedure that took the place of a platform tool an Agent called on itself, decided by the real enforcement point over one account. Each is a plain call on the Agent its input names, with one permission from the role table: the Agent's own key on itself, its owner signed in or through the owner's own key, and an editor are allowed; its parent's key on it is allowed exactly where `parentAgent` holds the permission; the key of an Agent that is neither the Agent nor its parent, and a person of another account, are refused; and an Agent's key whose owner switched off what the permission belongs to is refused, on itself and on its sub-agent.
import { TRPCError } from "@trpc/server";
import {
  ALL_KEY_SWITCH_IDS,
  keySwitchPermissions,
  platformKeyScopes,
  type Authenticated,
  type Permission,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../core/security-log.js", () => ({ securityLog: vi.fn() }));

import { DAM_KEY_PERMISSIONS } from "../../modules/connections/domain/dam-connection.js";
import {
  agentKeyCaller,
  callerContext,
  signedIn,
  userKeyCaller,
} from "../helpers/caller-context.js";

/* UNIT_BOUNDARY_DESCRIPTION: Ada's account: builder holds tester; stranger is another Agent of hers; kims is an Agent of Kim's account. Ben edits builder and tester. */
const OWNERS: Record<string, string> = {
  builder: "ada",
  tester: "ada",
  stranger: "ada",
  kims: "kim",
};
const WORLD = {
  ownerOf: (id: string) => OWNERS[id] ?? null,
  parents: { tester: "builder" },
  editors: {
    builder: ["ben@example.test"],
    tester: ["ben@example.test"],
  },
};

/* UNIT_BOUNDARY_DESCRIPTION: the key the platform issues an Agent of Ada's, holding what the switches its owner left on give it. */
const platformKey = (
  agentId: string,
  switches: readonly string[] = ALL_KEY_SWITCH_IDS,
): Authenticated => {
  const held = platformKeyScopes(keySwitchPermissions(switches));
  return agentKeyCaller(agentId, held.itself, {
    subAgents: held.subAgents,
    ownerSub: "ada",
  });
};

const everySwitchBut = (id: string) =>
  ALL_KEY_SWITCH_IDS.filter((s) => s !== id);

/* UNIT_BOUNDARY_DESCRIPTION: every service a procedure below reaches, each answering what its interface promises, and remembering the Agent it was called for. */
function services() {
  const agentOf = vi.fn();
  const record =
    <T>(value: T) =>
    async (agentId: string | { agentId: string }) => {
      agentOf(typeof agentId === "string" ? agentId : agentId.agentId);
      return value;
    };
  return {
    agentOf,
    services: {
      kitReports: {
        setOnboardingChecklist: record([]),
        completeOnboardingStep: record([]),
        completeOnboarding: record(undefined),
        reportUpdated: record(undefined),
        cancelUpdate: record(undefined),
      },
      caseStudyAgent: {
        submit: record({
          id: "ed-1",
          editionWeekStart: "2026-12-07",
          status: "pending",
        }),
        baseline: record(null),
        released: record([]),
        releasedEdition: record(null),
      },
      kbShares: { refresh: record({ agentId: "x" }) },
      agentSessions: {
        list: record({ sessions: [] }),
        rename: record({ sessionId: "s-1", title: "t" }),
        sendMessage: record({ queued: true }),
      },
      agentSecretRequests: {
        options: record({ templates: [], connections: [] }),
        request: record({ requestId: "r", url: "u", expiresAt: "e" }),
        status: record({ status: "pending" }),
      },
      egressProposals: {
        propose: record({ id: "p", status: "pending" }),
        status: record({ id: "p", status: "pending" }),
      },
    },
  };
}

type Api = ReturnType<typeof appRouter.createCaller>;

/* UNIT_BOUNDARY_DESCRIPTION: one procedure under test: the permission it declares, the switch on the Agent itself and the one on a sub-agent that turn it on (none for a read, which no switch turns off), whether `parentAgent` holds it, and a valid call on an Agent. */
interface Row {
  procedure: string;
  permission: Permission;
  ownSwitch: string | null;
  subAgentSwitch: string | null;
  parent: boolean;
  call: (api: Api, agentId: string) => Promise<unknown>;
}

const COMMIT = "b".repeat(40);
const SUBMISSION = {
  content: "What changed",
  window_start: "2026-12-07",
  window_end: "2026-12-11",
};

const ROWS: Row[] = [
  ...(
    [
      [
        "starterKits.setOnboardingChecklist",
        (api: Api, agentId: string) =>
          api.starterKits.setOnboardingChecklist({
            agentId,
            steps: [{ id: "repo", label: "Name the repository" }],
          }),
      ],
      [
        "starterKits.completeOnboardingStep",
        (api: Api, agentId: string) =>
          api.starterKits.completeOnboardingStep({ agentId, id: "repo" }),
      ],
      [
        "starterKits.completeOnboarding",
        (api: Api, agentId: string) =>
          api.starterKits.completeOnboarding({ agentId }),
      ],
      [
        "starterKits.reportUpdated",
        (api: Api, agentId: string) =>
          api.starterKits.reportUpdated({ agentId, commit: COMMIT }),
      ],
      [
        "starterKits.cancelUpdate",
        (api: Api, agentId: string) =>
          api.starterKits.cancelUpdate({ agentId }),
      ],
    ] as const
  ).map(([procedure, call]): Row => ({
    procedure,
    permission: "schedules:manage",
    ownSwitch: "schedules",
    subAgentSwitch: "sub-agent-schedules",
    parent: true,
    call,
  })),
  {
    procedure: "caseStudies.submit",
    permission: "artifacts:manage",
    ownSwitch: "artifacts",
    subAgentSwitch: null,
    parent: false,
    call: (api, agentId) => api.caseStudies.submit({ agentId, ...SUBMISSION }),
  },
  {
    procedure: "kbShares.republish",
    permission: "artifacts:manage",
    ownSwitch: "artifacts",
    subAgentSwitch: null,
    parent: false,
    call: (api, agentId) => api.kbShares.republish({ agentId }),
  },
  ...(
    [
      [
        "caseStudies.baseline",
        (api: Api, agentId: string) => api.caseStudies.baseline({ agentId }),
      ],
      [
        "caseStudies.released",
        (api: Api, agentId: string) => api.caseStudies.released({ agentId }),
      ],
      [
        "caseStudies.releasedEdition",
        (api: Api, agentId: string) =>
          api.caseStudies.releasedEdition({ agentId, id: "ed-1" }),
      ],
    ] as const
  ).map(([procedure, call]): Row => ({
    procedure,
    permission: "caseStudies:read",
    ownSwitch: null,
    subAgentSwitch: null,
    parent: true,
    call,
  })),
  {
    procedure: "sessions.list",
    permission: "sessions:read",
    ownSwitch: null,
    subAgentSwitch: null,
    parent: true,
    call: (api, agentId) => api.sessions.list({ agentId }),
  },
  {
    procedure: "sessions.rename",
    permission: "sessionMessages:manage",
    ownSwitch: "session-messages",
    subAgentSwitch: "sub-agent-sessions",
    parent: true,
    call: (api, agentId) =>
      api.sessions.rename({ agentId, sessionId: "s-1", title: "Nightly" }),
  },
  {
    procedure: "sessions.sendMessage",
    permission: "sessionMessages:manage",
    ownSwitch: "session-messages",
    subAgentSwitch: "sub-agent-sessions",
    parent: true,
    call: (api, agentId) =>
      api.sessions.sendMessage({
        agentId,
        sessionId: "s-2",
        text: "The plan changed",
        fromSessionId: "s-1",
      }),
  },
  {
    procedure: "connections.agentSecretOptions",
    permission: "connections:read",
    ownSwitch: null,
    subAgentSwitch: null,
    parent: true,
    call: (api, agentId) => api.connections.agentSecretOptions({ agentId }),
  },
  {
    procedure: "connections.requestAgentSecret",
    permission: "ownerRequests:manage",
    ownSwitch: "owner-requests",
    subAgentSwitch: "sub-agent-sessions",
    parent: true,
    call: (api, agentId) =>
      api.connections.requestAgentSecret({
        agentId,
        templateId: "openai",
        name: "OpenAI",
      }),
  },
  {
    procedure: "connections.agentSecretRequestStatus",
    permission: "connections:read",
    ownSwitch: null,
    subAgentSwitch: null,
    parent: true,
    call: (api, agentId) =>
      api.connections.agentSecretRequestStatus({ agentId, requestId: "r" }),
  },
  {
    procedure: "egressRules.propose",
    permission: "ownerRequests:manage",
    ownSwitch: "owner-requests",
    subAgentSwitch: "sub-agent-sessions",
    parent: true,
    call: (api, agentId) =>
      api.egressRules.propose({
        agentId,
        host: "api.example.com",
        reason: "The nightly job reads its API",
      }),
  },
  {
    procedure: "egressRules.proposalStatus",
    permission: "egressRules:read",
    ownSwitch: null,
    subAgentSwitch: null,
    parent: true,
    call: (api, agentId) =>
      api.egressRules.proposalStatus({ agentId, id: "p" }),
  },
];

/* UNIT_BOUNDARY_DESCRIPTION: what one caller is answered calling the row's procedure on one Agent, and the Agents the services were called for. */
async function outcome(
  row: Row,
  caller: Authenticated,
  agentId: string,
): Promise<{ answer: string; calledFor: unknown[] }> {
  const { services: s, agentOf } = services();
  const ctx = callerContext(s, caller, WORLD);
  markTermsProven(ctx);
  const answer = await row.call(appRouter.createCaller(ctx), agentId).then(
    () => "allowed",
    (err: unknown) => {
      if (!(err instanceof TRPCError)) throw err;
      return err.code;
    },
  );
  return { answer, calledFor: agentOf.mock.calls.map((c) => c[0]) };
}

describe.each(ROWS)("$procedure, on $permission", (row) => {
  // TEST_SCENARIO: the procedure declares the permission the row names, so what the role table says of that permission is what decides it.
  it("declares its permission on the Agent the input names", () => {
    const [router, name] = row.procedure.split(".") as [string, string];
    const procedures = (
      appRouter._def.record as unknown as Record<
        string,
        Record<string, { _def: { meta?: unknown } }>
      >
    )[router];
    expect(procedures?.[name]?._def.meta).toEqual({
      permission: row.permission,
      on: "agent",
    });
  });

  // TEST_SCENARIO: the Agent's own key on itself, the owner signed in, the owner's own key that an Agent acting as its owner holds, and an editor are each allowed, and the service is called for the Agent the input names.
  it("allows the Agent itself, its owner and an editor", async () => {
    for (const caller of [
      platformKey("builder"),
      signedIn("ada"),
      userKeyCaller(DAM_KEY_PERMISSIONS, "ada"),
      signedIn("ben", { email: "ben@example.test" }),
    ])
      expect(await outcome(row, caller, "builder")).toEqual({
        answer: "allowed",
        calledFor: ["builder"],
      });
  });

  // TEST_SCENARIO: builder's key on tester, its sub-agent, is allowed exactly where `parentAgent` holds the permission, and refused before any service is called where it does not.
  it("allows a parent where parentAgent holds the permission", async () => {
    expect(await outcome(row, platformKey("builder"), "tester")).toEqual(
      row.parent
        ? { answer: "allowed", calledFor: ["tester"] }
        : { answer: "FORBIDDEN", calledFor: [] },
    );
  });

  // TEST_SCENARIO: builder's key on stranger, which it does not hold, and on Kim's Agent, tester's key on builder, its own parent, and Kim signed in on builder are each refused as if the Agent were not there, and no service is called.
  it("refuses an Agent that is neither the Agent nor its parent, and another account", async () => {
    for (const [caller, agentId] of [
      [platformKey("builder"), "stranger"],
      [platformKey("builder"), "kims"],
      [platformKey("tester"), "builder"],
      [signedIn("kim"), "builder"],
    ] as const)
      expect(await outcome(row, caller, agentId)).toEqual({
        answer: "NOT_FOUND",
        calledFor: [],
      });
  });

  // TEST_SCENARIO: with the switch that turns the permission on switched off, the Agent's key is refused on itself, and on its sub-agent with the sub-agent switch off; a read, which no switch turns off, stays allowed.
  it("refuses the Agent's key once its owner switches the permission off", async () => {
    expect(
      (
        await outcome(
          row,
          platformKey("builder", everySwitchBut(row.ownSwitch ?? "")),
          "builder",
        )
      ).answer,
    ).toBe(row.ownSwitch === null ? "allowed" : "FORBIDDEN");
    if (!row.parent) return;
    expect(
      (
        await outcome(
          row,
          platformKey("builder", everySwitchBut(row.subAgentSwitch ?? "")),
          "tester",
        )
      ).answer,
    ).toBe(row.subAgentSwitch === null ? "allowed" : "FORBIDDEN");
  });
});
