import type { PendingEventRow } from "../infrastructure/outbox-repo.js";

export type EventLifecycleTransition = "settled" | "expired";

export type EventLifecycleListener = (
  event: PendingEventRow,
  transition: EventLifecycleTransition,
) => Promise<void>;

export type EventLifecycleNotifier = (
  events: readonly PendingEventRow[],
  transition: EventLifecycleTransition,
) => Promise<readonly PendingEventRow[]>;

export function createEventLifecycleNotifier(
  listenerFor: (kind: string) => EventLifecycleListener | undefined,
  log: (msg: string) => void,
): EventLifecycleNotifier {
  return async (events, transition) => {
    const notified: PendingEventRow[] = [];
    for (const event of events) {
      const listener = listenerFor(event.kind);
      if (!listener) {
        notified.push(event);
        continue;
      }
      try {
        await listener(event, transition);
        notified.push(event);
      } catch (err) {
        log(
          `[runtime-lifecycle] ${event.agentId}: ${transition} listener for ${event.id} failed: ${(err as Error).message}`,
        );
      }
    }
    return notified;
  };
}

export async function ownerForEvent(
  agentId: string,
  resolveOwner: (agentId: string) => Promise<string | null>,
  log: (msg: string) => void,
  failure: string,
): Promise<string | null> {
  try {
    return await resolveOwner(agentId);
  } catch (err) {
    log(`${failure}: ${(err as Error).message}`);
    return null;
  }
}
