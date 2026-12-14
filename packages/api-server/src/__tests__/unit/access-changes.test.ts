// TEST_OVERVIEW: a change to who may reach an Agent — its Editor List, or the Agent deleted — reaches the sockets open to that Agent on every replica: the replica that sees the change publishes it on the bus, and each replica calls the watchers of that Agent alone. A watcher that stops watching is called no more, and a message the bus mangles changes nothing.
import { afterEach, describe, expect, it } from "vitest";
import {
  createAccessChanges,
  type AccessChanges,
} from "../../apps/api-server/agent-proxies/access-changes.js";
import { emit, EventType } from "../../events.js";
import { makeFakeApprovalsBus } from "../helpers/approvals-fakes.js";

const CHANNEL = "agent-access:changed";

const opened: AccessChanges[] = [];

afterEach(() => {
  for (const changes of opened.splice(0)) changes.close();
});

function setup() {
  const fake = makeFakeApprovalsBus();
  const changes = createAccessChanges({ bus: fake.bus });
  opened.push(changes);
  return { ...fake, changes };
}

describe("changes to who may reach an Agent", () => {
  // TEST_SCENARIO: the owner changes an Agent's Editor List, or deletes it, on this replica; each change goes out on the bus for every replica, naming the Agent.
  it("publishes an Editor List change and a deletion to every replica", () => {
    const { publishes } = setup();
    emit({
      type: EventType.AgentEditorsChanged,
      agentId: "bot",
      emails: [],
    });
    emit({ type: EventType.AgentDeleted, agentId: "bot" });
    emit({ type: EventType.AgentUpdated, agentId: "bot", ownerSub: "ada" });
    expect(publishes).toEqual([
      { channel: CHANNEL, payload: JSON.stringify({ agentId: "bot" }) },
      { channel: CHANNEL, payload: JSON.stringify({ agentId: "bot" }) },
    ]);
  });

  // TEST_SCENARIO: a change to one Agent arrives from the bus; the sockets watching that Agent are told, those of another Agent are not, and a socket that stopped watching is not.
  it("calls the watchers of the changed Agent alone", () => {
    const { changes, fire } = setup();
    const calls: string[] = [];
    changes.watch("bot", () => calls.push("bot 1"));
    const stop = changes.watch("bot", () => calls.push("bot 2"));
    changes.watch("other", () => calls.push("other"));
    fire(CHANNEL, JSON.stringify({ agentId: "bot" }));
    stop();
    fire(CHANNEL, JSON.stringify({ agentId: "bot" }));
    expect(calls).toEqual(["bot 1", "bot 2", "bot 1"]);
  });

  // TEST_SCENARIO: a message that is not the change's shape, and a watcher that throws, stop no other watcher: each socket still gets its re-decision.
  it("ignores a mangled message and a watcher that throws", () => {
    const { changes, fire } = setup();
    const calls: string[] = [];
    changes.watch("bot", () => {
      throw new Error("socket gone");
    });
    changes.watch("bot", () => calls.push("bot"));
    fire(CHANNEL, "not json");
    fire(CHANNEL, JSON.stringify({ agentId: 7 }));
    fire(CHANNEL, JSON.stringify({ agentId: "bot" }));
    expect(calls).toEqual(["bot"]);
  });

  // TEST_SCENARIO: once closed, a replica publishes no change and calls no watcher.
  it("stops when closed", () => {
    const { changes, fire, publishes } = setup();
    const calls: string[] = [];
    changes.watch("bot", () => calls.push("bot"));
    changes.close();
    emit({ type: EventType.AgentDeleted, agentId: "bot" });
    fire(CHANNEL, JSON.stringify({ agentId: "bot" }));
    expect(publishes).toEqual([]);
    expect(calls).toEqual([]);
  });
});
