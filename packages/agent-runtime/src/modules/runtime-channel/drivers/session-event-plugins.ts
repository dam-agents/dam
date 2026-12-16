import type { OnceOriginSession, Plugin } from "agent-runtime-api";
import {
  initializationEventPayload,
  satelliteOutcomeEventPayload,
} from "agent-runtime-api";
import { SessionMode, SessionType } from "api-server-api";

import { eventPlugin } from "../infrastructure/plugin-registry.js";
import {
  PromptRefusedError,
  type TriggerSessionDriver,
} from "../../acp/index.js";

type SessionStart = Parameters<TriggerSessionDriver["start"]>[0];

function sessionEventPlugin(
  name: string,
  toStart: (payload: unknown) => SessionStart,
): (deps: { driver: TriggerSessionDriver }) => Plugin {
  return (deps) =>
    eventPlugin(name, name, async (payload) => {
      await deps.driver.start(toStart(payload));
    });
}

export const createInitializationPlugin = sessionEventPlugin(
  "initialization",
  (payload) => {
    const { task, purpose, title, ...pair } =
      initializationEventPayload.parse(payload);
    return {
      task,
      ...(purpose && { unattended: true }),
      platformMeta: {
        type: SessionType.Regular,
        mode: SessionMode.Chat,
        ...(purpose ? { purpose } : { initialization: true }),
        ...(title && { customTitle: title }),
        follows: "chat",
        ...pair,
      },
    };
  },
);

/**
 * UNIT_BOUNDARY_DESCRIPTION: Handles the satellite-outcome Event. A satellite
 * Job runs for as long as the machine needs, so it outlives the turn that
 * started it. When it ends, the api-server sends this Event carrying the same
 * text the wait tool would have returned, and this handler prompts the harness
 * with it in the Session whose call started the Job, so the Agent carries on
 * there with its context rather than in a second Session beside it.
 *
 * The prompt joins that Session's queue as a scheduled one does: a turn in
 * flight runs to its end first, and the outcome is the next turn. When the
 * Event names no Session, or one this runtime no longer holds, or the Session
 * refuses the prompt outright, the handler opens a new Session instead, so no
 * outcome is lost. That one is a regular chat Session on purpose: the turn
 * belongs in the list where a user looks for what their agent did.
 *
 * Any other failure to resume is thrown, so the Event is run again and finds
 * the Session afresh. A dropped connection or an accept that timed out says
 * nothing about whether the prompt was taken, and a second Session opened on
 * top of it could tell the outcome twice; one attempt also keeps the handler
 * inside the time the api-server waits for an Event.
 */
export function createSatelliteOutcomePlugin(deps: {
  driver: TriggerSessionDriver;
  findOriginSession?: (origin: OnceOriginSession) => string | undefined;
  log?: (msg: string) => void;
}): Plugin {
  return eventPlugin(
    "satellite-outcome",
    "satellite-outcome",
    async (payload) => {
      const { task, refs, sessionId, ...pair } =
        satelliteOutcomeEventPayload.parse(payload);
      const origin =
        sessionId === undefined
          ? undefined
          : deps.findOriginSession?.({ sessionId });
      if (origin !== undefined) {
        try {
          await deps.driver.start({
            task,
            resumeSessionId: origin,
            unattended: true,
            keepSessionModel: true,
          });
          return;
        } catch (err) {
          if (!(err instanceof PromptRefusedError)) throw err;
          deps.log?.(
            `[satellite-outcome] ${refs.join(", ")} refused by ${origin}, opening a new session: ${err.message}`,
          );
        }
      }
      await deps.driver.start({
        task,
        platformMeta: {
          type: SessionType.Regular,
          mode: SessionMode.Chat,
          follows: "chat",
          ...pair,
        },
      });
    },
  );
}
