// TEST_OVERVIEW: How one Agent calls the platform, set as the Agent's own scope on its grant of the platform's own connection. With --agent the scope command shows it; --as-itself gives the Agent a key of its own, which holds what an agent may do, and --as-owner gives it its owner's access again; --switch-off, --switch-on and --all-switches-on switch what that key may do, keeping every switch they do not name. The flags apply to that one connection and one Agent, and what the server stored is what the command reports. The server refuses --as-owner on an Agent with Agent Editors, and the command passes its reason on.
import {
  DAM_TEMPLATE_ID,
  KEY_SWITCHES,
  keyNarrowingOf,
  SHARED_NOT_AS_OWNER,
  type GrantScope,
} from "api-server-api";

const OWN_SCOPE: GrantScope = { kind: "platform", reach: "own" };
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildScopeCommand } from "../modules/connection/commands/scope.js";
import type { AgentGrant } from "../modules/connection/domain/default-account.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../modules/shared/exit-codes.js";
import { err } from "../result.js";
import {
  captureOutput,
  type ConnectionStubs,
  deps,
  ok,
  output,
  run,
  slack,
  view,
} from "./connection-commands.js";

captureOutput();

const HELPER = "agent-000000000000000a";

const helper: AgentView = {
  id: HELPER,
  name: "helper",
  templateId: null,
  image: "",
  state: "running",
  channels: [],
};
const agents = { list: async () => ok([helper]) };

const own = view({
  id: "conn-dam",
  name: "dam",
  templateId: DAM_TEMPLATE_ID,
  authKind: "header",
});

const grant = (itself: boolean, held: GrantScope = OWN_SCOPE): AgentGrant => ({
  connectionId: "conn-dam",
  grantedAt: "2026-11-26T09:00:00Z",
  preferred: false,
  ...(itself && { scope: held }),
});
const allBut = (...off: string[]): GrantScope => ({
  ...OWN_SCOPE,
  narrowed: keyNarrowingOf(
    new Set(KEY_SWITCHES.map((s) => s.id).filter((id) => !off.includes(id))),
  ),
});

const service = (...reads: (readonly AgentGrant[])[]) => {
  const agentGrants = vi.fn<NonNullable<ConnectionStubs["agentGrants"]>>();
  for (const read of reads) agentGrants.mockResolvedValueOnce(ok(read));
  return {
    list: async () => ok([own, slack]),
    agentGrants,
    setGrantScope: vi.fn(async () => ok(undefined)),
    setGrantToolAccess: vi.fn(async () => ok(undefined)),
  };
};

const scope = (svc: ConnectionStubs) => buildScopeCommand(deps(svc, agents));

describe("dam connection scope --agent on the platform's own connection", () => {
  // TEST_SCENARIO: an owner checks how an Agent calls the platform before changing anything. A grant that stores no access means the Agent acts as its owner, and the command says how to change that.
  it("shows an agent that acts as its owner", async () => {
    const svc = service([grant(false)]);
    const out = await run(scope(svc), ["dam", "--agent", "helper"]);
    expect(out).toBe(
      "dam (conn-dam): helper acts as you: it can do on the platform whatever you can\n",
    );
    expect(output.stderr).toContain("--as-itself");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the owner gives the Agent its own identity. The command sends the one access the first step knows, for that Agent's grant alone, and reports what the server stored.
  it("makes an agent call the platform as itself", async () => {
    const svc = service([grant(false)], [grant(true)]);
    const out = await run(scope(svc), [
      "dam",
      "--agent",
      "helper",
      "--as-itself",
    ]);
    expect(svc.setGrantScope).toHaveBeenCalledExactlyOnceWith({
      agentId: HELPER,
      connectionId: "conn-dam",
      scope: OWN_SCOPE,
    });
    expect(out).toMatch(
      /^✓ Set dam \(conn-dam\): helper acts as itself, with a key of its own: it may do everything an agent may on itself and its sub-agents\n {2}On itself:\n/,
    );
  });

  // TEST_SCENARIO: the owner takes the Agent off the scale again. The access is cleared, not replaced, so the grant is back to what a new grant is.
  it("gives an agent its owner's access again", async () => {
    const svc = service([grant(true)], [grant(false)]);
    const out = await run(scope(svc), [
      "dam",
      "--agent",
      "helper",
      "--as-owner",
    ]);
    expect(svc.setGrantScope).toHaveBeenCalledExactlyOnceWith({
      agentId: HELPER,
      connectionId: "conn-dam",
      scope: null,
    });
    expect(out).toContain("helper acts as you");
  });

  // TEST_SCENARIO: the Agent has Agent Editors, so the server refuses to make it act as its owner, since each editor could then act as the owner too. The command says why in the server's words, reports nothing as set, and fails.
  it("passes on the refusal for an agent with editors", async () => {
    const svc = {
      ...service([grant(true)]),
      setGrantScope: vi.fn(async () =>
        err({
          kind: "transport" as const,
          reason: SHARED_NOT_AS_OWNER,
          serverCode: "PRECONDITION_FAILED",
        }),
      ),
    };
    const out = await run(
      scope(svc),
      ["dam", "--agent", "helper", "--as-owner"],
      EXIT_RUNTIME_FAILURE,
    );
    expect(output.stderr).toBe(`error: ${SHARED_NOT_AS_OWNER}\n`);
    expect(out).not.toContain("✓ Set");
  });

  // TEST_SCENARIO: a script reads the result. The JSON names the kind and carries the access as stored, null when the Agent acts as its owner.
  it("emits the stored access as JSON", async () => {
    const svc = service([grant(false)], [grant(true)]);
    const out = await run(scope(svc), [
      "dam",
      "--agent",
      "helper",
      "--as-itself",
      "--json",
    ]);
    expect(JSON.parse(out)).toEqual({
      ok: true,
      id: "conn-dam",
      name: "dam",
      kind: "grant-scope",
      agentId: HELPER,
      agentName: "helper",
      scope: OWN_SCOPE,
    });
  });

  // TEST_SCENARIO: an access needs a grant to sit on. An Agent that does not hold the connection is told so, with the command that grants it, and nothing is sent.
  it("refuses an agent that does not hold the connection", async () => {
    const svc = service([]);
    await run(
      scope(svc),
      ["dam", "--agent", "helper", "--as-itself"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("helper does not hold dam");
    expect(output.stderr).toContain("dam connection grant helper");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the two flags are the two answers to one question, so passing both is a mistake the command names before it asks the server anything.
  it("refuses --as-itself together with --as-owner", async () => {
    const svc = service([grant(false)]);
    await run(
      scope(svc),
      ["dam", "--agent", "helper", "--as-itself", "--as-owner"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("pass one of them");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: only the platform's own connection has this setting. On any other connection, or with no Agent named, the flag is refused and says where it belongs.
  it.each([
    [["slack", "--agent", "helper", "--as-itself"]],
    [["dam", "--as-itself"]],
  ])("refuses the flag where it does not apply: %j", async (args) => {
    const svc = service([grant(false)]);
    await run(scope(svc), args, EXIT_INVALID_INPUT);
    expect(output.stderr).toContain(
      "with --agent <agent> on the platform's own connection",
    );
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the issue's acceptance, from the CLI: Ada switches off managing schedules on helper's sub-agents. The command sends a narrowing with that one switch off and every other on, and lists the switches as the server stored them.
  it("switches off one thing the agent's key may do", async () => {
    const after = allBut("sub-agent-schedules");
    const svc = service([grant(true)], [grant(true, after)]);
    const out = await run(scope(svc), [
      "dam",
      "--agent",
      "helper",
      "--switch-off",
      "sub-agent-schedules",
    ]);
    expect(svc.setGrantScope).toHaveBeenCalledExactlyOnceWith({
      agentId: HELPER,
      connectionId: "conn-dam",
      scope: after,
    });
    expect(out).toContain("1 of 13 switches are off");
    expect(out).toMatch(
      / {4}off {2}sub-agent-schedules +Manage their schedules\n/,
    );
    expect(out).toMatch(/ {4}on {3}schedules +Manage its schedules\n/);
  });

  // TEST_SCENARIO: a switch change keeps what it does not name, and turning the last switch back on narrows nothing again, so the key grows with what an agent may do; --all-switches-on does the same at once.
  it("keeps the switches it does not name, and narrows nothing with all on", async () => {
    const svc = service(
      [grant(true, allBut("skills", "sub-agent-files"))],
      [grant(true, allBut("sub-agent-files"))],
    );
    await run(scope(svc), [
      "dam",
      "--agent",
      "helper",
      "--switch-on",
      "skills",
    ]);
    expect(svc.setGrantScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: allBut("sub-agent-files") }),
    );
    const again = service(
      [grant(true, allBut("skills", "sub-agent-files"))],
      [grant(true)],
    );
    await run(scope(again), ["dam", "--agent", "helper", "--all-switches-on"]);
    expect(again.setGrantScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: OWN_SCOPE }),
    );
  });

  // TEST_SCENARIO: --as-itself on an agent that already acts as itself keeps its switches rather than turning them all on.
  it("keeps the switches on --as-itself", async () => {
    const narrowed = allBut("apps");
    const svc = service([grant(true, narrowed)], [grant(true, narrowed)]);
    await run(scope(svc), ["dam", "--agent", "helper", "--as-itself"]);
    expect(svc.setGrantScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: narrowed }),
    );
  });

  // TEST_SCENARIO: the switch flags name only switches, never a raw permission, never one both on and off, and never with --as-owner, which takes the key away; each mistake is named before the server is asked.
  it.each([
    [
      ["--switch-off", "schedules:manage"],
      'no switch is called "schedules:manage"',
    ],
    [["--switch-off", "apps", "--switch-on", "apps"], "both name"],
    [["--switch-off", "apps", "--as-owner"], "pass one of them"],
    [["--switch-off", "apps", "--all-switches-on"], "leave out --switch-off"],
  ])("refuses a switch change it cannot send: %j", async (flags, message) => {
    const svc = service([grant(true)]);
    await run(
      scope(svc),
      ["dam", "--agent", "helper", ...flags],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain(message);
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the platform's own connection has neither a scope nor tool access, so a flag that sets one of those is a mistake, not something to ignore.
  it("refuses tool access flags on the platform's own connection", async () => {
    const svc = service([grant(false)]);
    await run(
      scope(svc),
      ["dam", "--agent", "helper", "--write", "ask"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("neither a scope nor tool access");
    expect(svc.setGrantToolAccess).not.toHaveBeenCalled();
  });
});
