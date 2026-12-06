export interface ActingPerson {
  readonly sub: string;
  readonly username: string;
  readonly roles: readonly string[];
}

export interface ActingFor {
  promptRelayed(
    agentId: string,
    turn: string,
    sessionId: string,
    person: ActingPerson,
  ): void;
  joinedSession(agentId: string, sessionId: string, person: ActingPerson): void;
  turnEnded(agentId: string, turn: string): void;
  of(agentId: string, sessionId: string): ActingPerson[];
}

interface OpenTurn {
  sessionId: string;
  people: Map<string, ActingPerson>;
  expiresAt: number;
}

const JOINED = "joined:";

/**
 * UNIT_BOUNDARY_DESCRIPTION: whom each Agent acts for right now, as the ACP relay of this process sees it, for the tool-access policy. A prompt the relay stamps with a Sender opens a turn for that person, with the realm roles of their sign-in; a steer, a queue edit or a rewrite adds its Sender to every open turn of its Session, or opens one for the Session when none is open here; the prompt's response closes its turn. `of` answers the people of one Session's open turns, so a call is decided for the Session that made it and not for another person's turn in another Session. A turn whose end the relay never sees (its socket closed, or the answer went to another replica) expires after the time limit. Nothing the Agent sends can add a person. The record is in memory, for one api-server replica.
 */
export function createActingFor(options: {
  ttlMs: number;
  now?: () => number;
}): ActingFor {
  const now = options.now ?? Date.now;
  const turns = new Map<string, Map<string, OpenTurn>>();

  function openTurnsOf(agentId: string): Map<string, OpenTurn> {
    let open = turns.get(agentId);
    if (!open) {
      open = new Map();
      turns.set(agentId, open);
    }
    return open;
  }

  function dropExpired(agentId: string): Map<string, OpenTurn> | undefined {
    const open = turns.get(agentId);
    if (!open) return undefined;
    const at = now();
    for (const [key, turn] of open) if (turn.expiresAt <= at) open.delete(key);
    if (open.size === 0) {
      turns.delete(agentId);
      return undefined;
    }
    return open;
  }

  return {
    promptRelayed(agentId, turn, sessionId, person) {
      openTurnsOf(agentId).set(turn, {
        sessionId,
        people: new Map([[person.sub, person]]),
        expiresAt: now() + options.ttlMs,
      });
    },
    joinedSession(agentId, sessionId, person) {
      const open = openTurnsOf(agentId);
      const expiresAt = now() + options.ttlMs;
      let joined = false;
      for (const turn of open.values()) {
        if (turn.sessionId !== sessionId) continue;
        turn.people.set(person.sub, person);
        turn.expiresAt = Math.max(turn.expiresAt, expiresAt);
        joined = true;
      }
      if (!joined)
        open.set(`${JOINED}${sessionId}`, {
          sessionId,
          people: new Map([[person.sub, person]]),
          expiresAt,
        });
    },
    turnEnded(agentId, turn) {
      const open = turns.get(agentId);
      const ended = open?.get(turn);
      if (!open || !ended) return;
      open.delete(turn);
      for (const [key, other] of open)
        if (key.startsWith(JOINED) && other.sessionId === ended.sessionId)
          open.delete(key);
      if (open.size === 0) turns.delete(agentId);
    },
    of(agentId, sessionId) {
      const people = new Map<string, ActingPerson>();
      for (const turn of dropExpired(agentId)?.values() ?? []) {
        if (turn.sessionId !== sessionId) continue;
        for (const person of turn.people.values())
          people.set(person.sub, person);
      }
      return [...people.values()];
    },
  };
}
