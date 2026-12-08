import type { RedisBus } from "../../../core/redis-bus.js";
import { getLogger } from "../../../core/logger.js";
import { events$, EventType } from "../../../events.js";

const CHANNEL = "agent-access:changed";

export interface AccessChanges {
  /* UNIT_BOUNDARY_DESCRIPTION: calls `onChange` whenever who may reach the Agent changes, on any replica, until the returned function is called. */
  watch(agentId: string, onChange: () => void): () => void;
  close(): void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Tells the sockets open to an Agent, on every
 * replica, that who may reach it changed: its Editor List changed, or it was
 * deleted. The replica that sees the change asks every replica over the bus,
 * and each calls every watcher of that Agent, which decides its socket again
 * at once. So an editor the owner removes loses an open chat now, not at the
 * socket's next minute. A lost message only delays the close to that minute.
 */
export function createAccessChanges(deps: { bus: RedisBus }): AccessChanges {
  const watchers = new Map<string, Set<() => void>>();

  const unsubscribe = deps.bus.subscribe(CHANNEL, (payload) => {
    let agentId: unknown;
    try {
      agentId = (JSON.parse(payload) as { agentId?: unknown }).agentId;
    } catch {
      return;
    }
    if (typeof agentId !== "string") return;
    for (const onChange of watchers.get(agentId) ?? []) {
      try {
        onChange();
      } catch (err) {
        getLogger().warn({ err, agentId }, "access_changes.watcher_failed");
      }
    }
  });

  const changes = events$().subscribe((event) => {
    if (
      event.type !== EventType.AgentEditorsChanged &&
      event.type !== EventType.AgentDeleted
    )
      return;
    deps.bus
      .publish(CHANNEL, JSON.stringify({ agentId: event.agentId }))
      .catch((err: unknown) =>
        getLogger().warn(
          { err, agentId: event.agentId },
          "access_changes.publish_failed",
        ),
      );
  });

  return {
    watch(agentId, onChange) {
      const forAgent = watchers.get(agentId) ?? new Set<() => void>();
      forAgent.add(onChange);
      watchers.set(agentId, forAgent);
      return () => {
        forAgent.delete(onChange);
        if (forAgent.size === 0 && watchers.get(agentId) === forAgent)
          watchers.delete(agentId);
      };
    },
    close() {
      unsubscribe();
      changes.unsubscribe();
    },
  };
}
