import { TRPCClientError } from "@trpc/client";
import { isPermission, type Permission } from "api-server-api";
import { type ApiClient, createApiClient } from "e2e-shared";
import type { Person } from "./people.js";
import type { World } from "./world.js";

/** UNIT_BOUNDARY_DESCRIPTION: the API keys an example's persons hold, by the name the feature file gives each, and the client that acts with one. */
export interface HeldKey {
  id: string;
  api: ApiClient;
}

/** UNIT_BOUNDARY_DESCRIPTION: what the last call made with a key came to: its result, or the tRPC code it was refused with. */
export interface Outcome {
  value?: unknown;
  refused?: string;
  message?: string;
}

/** UNIT_BOUNDARY_DESCRIPTION: a permission as a feature file names it, such as "schedules:manage". A name the permission table does not have is a mistake in the feature file, so it stops the example rather than reach the API. */
export function permission(name: string): Permission {
  if (!isPermission(name))
    throw new Error(`"${name}" is not a permission of the permission table`);
  return name;
}

/** UNIT_BOUNDARY_DESCRIPTION: what the API says when it refuses to make a key that holds a permission no key of its kind may hold (ADR-143): one that an Agent may never hold, or one that only a person signed in may use. The Then steps read the wording from here only. */
export const keyRefusal = {
  agentMayNeverHold: (name: string) => `An agent may never hold "${name}"`,
  onlyPersonSignedIn: (name: string) =>
    `Only a person signed in may use "${name}"`,
};

/** UNIT_BOUNDARY_DESCRIPTION: makes a key of the person's, through the browser-only procedure a signed-in person uses, and revokes it when the example ends. With an agent, the key acts as that agent and holds the permissions on it. */
export async function makeKey(
  world: World,
  keys: Map<string, HeldKey>,
  person: Person,
  name: string,
  scopes: Permission[],
  agentId?: string,
): Promise<void> {
  const { key, plaintext } = await person.api.apiKeys.create.mutate({
    name: world.unique(name),
    scopes,
    ...(agentId === undefined ? {} : { agentId }),
  });
  keys.set(name, { id: key.id, api: createApiClient(plaintext) });
  world.undo.push(() => person.api.apiKeys.revoke.mutate({ id: key.id }));
  world.note({ step: "key made", name, scopes, agentId });
}

/** UNIT_BOUNDARY_DESCRIPTION: runs one call and keeps what it came to, a refusal included, for the Then that reads it. */
export async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (error) {
    if (error instanceof TRPCClientError) {
      const status = (error.meta?.response as { status?: number } | undefined)
        ?.status;
      return {
        refused: String(
          error.data?.code ?? (status === 401 ? "UNAUTHORIZED" : error.message),
        ),
        message: error.message,
      };
    }
    throw error;
  }
}
