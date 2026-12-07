// TEST_OVERVIEW: An Agent Editor opens a Shared Agent's live sockets only as far as the scopes they hold reach, by the same list and the same `holds` as every other check. The chat, the runtime's tRPC socket and the browser stream need `sessions:manage`; a terminal and SSH need `terminal:manage`. Every editor holds the list of the Agent's own key, which names neither, so today an editor opens none of them and the owner opens all. An editor whose list did hold the scope would be let in, with an audit record. When the owner removes the editor, or deletes the Agent, every replica closes that editor's open sockets with "access revoked".
import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { WebSocket } from "ws";
import { EDITOR_SCOPES, type Scope } from "api-server-api";
import { createRelayAdmission } from "../../apps/api-server/agent-proxies/upgrade.js";
import { person } from "../helpers/callers.js";
import {
  ACCESS_REVOKED_CODE,
  createEditorSockets,
} from "../../apps/api-server/agent-proxies/editor-sockets.js";
import type { RedisBus } from "../../core/redis-bus.js";
import { emit, EventType } from "../../events.js";

const securityLog = vi.hoisted(() => vi.fn());
vi.mock("../../core/security-log.js", () => ({ securityLog }));

const RELAYS: { kind: string; needs: Scope }[] = [
  { kind: "acp", needs: "sessions:manage" },
  { kind: "trpc", needs: "sessions:manage" },
  { kind: "browser", needs: "sessions:manage" },
  { kind: "terminal", needs: "terminal:manage" },
  { kind: "ssh", needs: "terminal:manage" },
];

function admission(editorScopes: readonly Scope[]) {
  return createRelayAdmission({
    authenticate: async (token) =>
      ({
        ok: true,
        principal: {
          user: person(token ?? undefined),
          azp: "platform-ui",
          roles: [],
        },
      }) as never,
    standingOf: async (_agentId, user) =>
      user.sub === "bob"
        ? {
            role: "editor",
            email: "bob@example.com",
            ownerSub: "alice",
            scopes: editorScopes,
          }
        : user.sub === "alice"
          ? { role: "owner" }
          : null,
    editorSockets: { track: () => {}, close: () => {} },
    isTermsAccepted: async () => true,
    surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
  });
}

const admit = (
  who: string,
  relay: { kind: string; needs: Scope },
  editorScopes: readonly Scope[] = EDITOR_SCOPES,
) =>
  admission(editorScopes)(
    { headers: {}, socket: {} } as IncomingMessage,
    new URL(`http://x/api/agents/bot/${relay.kind}?token=${who}`),
    "bot",
    relay,
  );

describe("who opens a shared agent's live sockets", () => {
  // TEST_SCENARIO: every editor holds the list of the Agent's own key, which names neither the chat nor the terminal. An editor is refused each live socket with 403, and each refusal is an audit record naming the editor, the owner and the scope asked.
  it.each(RELAYS)("refuses an editor the $kind socket", async (relay) => {
    securityLog.mockClear();
    expect(await admit("bob", relay)).toEqual({
      ok: false,
      kind: "not-permitted",
    });
    expect(securityLog).toHaveBeenCalledWith(
      "warn",
      "agent.editor_act",
      expect.objectContaining({
        actor: "bob",
        decision: "deny",
        detail: { ownerSub: "alice", scope: relay.needs, relay: relay.kind },
      }),
    );
  });

  // TEST_SCENARIO: the owner opens every live socket, and a stranger reads as an agent that does not exist.
  it.each(RELAYS)(
    "admits the owner to the $kind socket, and no stranger",
    async (relay) => {
      expect(await admit("alice", relay)).toMatchObject({
        ok: true,
        editor: null,
      });
      expect(await admit("carol", relay)).toEqual({
        ok: false,
        kind: "not-owner",
      });
    },
  );

  // TEST_SCENARIO: the check is the list, not the role. An editor whose list held `sessions:manage` would open the chat: the relay learns who the owner is and what the editor holds, and the admission is an audit record. The same list opens no terminal.
  it("admits an editor whose list holds the scope the socket needs", async () => {
    securityLog.mockClear();
    const held: Scope[] = [...EDITOR_SCOPES, "sessions:manage"];
    const chat = { kind: "acp", needs: "sessions:manage" } as const;
    expect(await admit("bob", chat, held)).toMatchObject({
      ok: true,
      editor: { email: "bob@example.com", ownerSub: "alice", scopes: held },
    });
    expect(securityLog).toHaveBeenCalledWith(
      "info",
      "agent.editor_act",
      expect.objectContaining({
        actor: "bob",
        detail: { ownerSub: "alice", scope: "sessions:manage", relay: "acp" },
      }),
    );
    expect(
      await admit("bob", { kind: "terminal", needs: "terminal:manage" }, held),
    ).toEqual({ ok: false, kind: "not-permitted" });
  });
});

function memoryBus(): RedisBus {
  const listeners = new Map<string, Set<(payload: string) => void>>();
  const publish = async (channel: string, payload: string) => {
    for (const listener of listeners.get(channel) ?? []) listener(payload);
  };
  return {
    publish,
    publishNow: publish,
    subscribe: (channel, listener) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
      return () => set.delete(listener);
    },
    close: async () => {},
  };
}

function fakeClient() {
  const client = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN as number,
    close: vi.fn(),
    terminate: vi.fn(),
  });
  return client;
}

describe("an editor losing access with a socket open", () => {
  // TEST_SCENARIO: The owner removes one of two editors while both have the chat open. Only the removed editor's socket closes, with "access revoked"; the editor still on the list keeps working.
  it("closes the removed editor's socket", async () => {
    const listed = new Set(["bob@example.com", "dan@example.com"]);
    const sockets = createEditorSockets({
      bus: memoryBus(),
      editorStanding: async (_agentId, caller) =>
        listed.has(caller.editorEmail)
          ? { ownerSub: "alice", scopes: EDITOR_SCOPES }
          : null,
    });
    const bob = fakeClient();
    const dan = fakeClient();
    sockets.track(
      "bot",
      { sub: "bob", email: "bob@example.com" },
      bob as unknown as WebSocket,
    );
    sockets.track(
      "bot",
      { sub: "dan", email: "dan@example.com" },
      dan as unknown as WebSocket,
    );

    listed.delete("bob@example.com");
    emit({
      type: EventType.AgentEditorsChanged,
      agentId: "bot",
      ownerSub: "alice",
      emails: ["bob@example.com"],
    });

    await vi.waitFor(() =>
      expect(bob.close).toHaveBeenCalledWith(
        ACCESS_REVOKED_CODE,
        "access revoked",
      ),
    );
    expect(dan.close).not.toHaveBeenCalled();
    sockets.close();
  });

  // TEST_SCENARIO: A socket that already closed is forgotten, so a later change to the list does not touch it.
  it("forgets a closed socket", async () => {
    const editorStanding = vi.fn(async () => null);
    const sockets = createEditorSockets({ bus: memoryBus(), editorStanding });
    const bob = fakeClient();
    sockets.track(
      "bot",
      { sub: "bob", email: "bob@example.com" },
      bob as unknown as WebSocket,
    );
    bob.emit("close");

    emit({ type: EventType.AgentDeleted, agentId: "bot", ownerSub: "alice" });
    await Promise.resolve();
    expect(editorStanding).not.toHaveBeenCalled();
    sockets.close();
  });
});
