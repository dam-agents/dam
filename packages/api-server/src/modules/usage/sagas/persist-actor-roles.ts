import { Subscription } from "rxjs";
import { mergeMap } from "rxjs/operators";
import {
  events$,
  ofType,
  EventType,
  type UserAuthenticated,
} from "../../../events.js";

export type PersistActorRolesDeps = {
  upsertActorRole: (actorSub: string, isCore: boolean) => Promise<void>;
};

const STREAM_CONCURRENCY = 8;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Records the core-role flag an actor carried at auth
 * time, which the usage views read to leave core-team activity out.
 */
export function startPersistActorRolesSaga(
  deps: PersistActorRolesDeps,
): Subscription {
  const sub = new Subscription();

  sub.add(
    events$()
      .pipe(
        ofType<UserAuthenticated>(EventType.UserAuthenticated),
        mergeMap(async (event) => {
          try {
            await deps.upsertActorRole(event.userSub, event.isCore);
          } catch (err) {
            process.stderr.write(
              `[usage/persist-actor-roles] upsert failed: ${err}\n`,
            );
          }
        }, STREAM_CONCURRENCY),
      )
      .subscribe(),
  );

  return sub;
}
