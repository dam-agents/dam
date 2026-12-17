import { expect } from "@playwright/test";

import { attempt } from "../../keys.js";
import type { Person } from "../../people.js";
import { keySwitchOf, platformConnection } from "../../platform.js";
import { customHeader, type World } from "../../world.js";
import type { ConnectionsDriver } from "../driver.js";

async function grantsOf(person: Person, agentId: string): Promise<string[]> {
  return (
    await person.api.connections.getAgentConnections.query({ agentId })
  ).connections.map((c) => c.connectionId);
}

export function apiConnections(world: World): ConnectionsDriver {
  const listings = new Map<string, string[]>();
  let refusal: string | undefined;
  const offers = new Map<
    string,
    { templates: string[]; refused: { connectionId: string }[] } | null
  >();
  return {
    async lookAt(person) {
      const names = (await person.api.connections.list.query()).map(
        (c) => c.name,
      );
      world.note({
        step: "connections listed",
        persona: person.persona,
        names,
      });
      listings.set(person.persona, names);
    },
    async expectListed(person, name, listed) {
      const names =
        listings.get(person.persona) ??
        (await person.api.connections.list.query()).map((c) => c.name);
      const shown = world.connections.get(name)?.name ?? name;
      expect(names.includes(shown)).toBe(listed);
    },
    async grant(person, connectionName, agentName) {
      refusal = undefined;
      try {
        await person.api.connections.updateAgentConnections.mutate({
          agentId: world.agent(agentName).id,
          grant: [world.connection(connectionName).id],
          revoke: [],
        });
      } catch (error) {
        refusal = error instanceof Error ? error.message : String(error);
      }
      world.note({ step: "grant", connectionName, agentName, refusal });
    },
    async lookForConnectionsToAdd(person, agentName) {
      const agentId = world.agent(agentName).id;
      offers.set(
        agentId,
        await person.api.connections.restrictedOffer.query({ agentId }),
      );
      world.note({ step: "connections to add looked at", agentName });
    },
    async expectNotOffered(_person, connectionName, agentName) {
      const agentId = world.agent(agentName).id;
      expect(
        offers.has(agentId),
        `nobody looked at ${agentName}'s connections`,
      ).toBe(true);
      const offer = offers.get(agentId);
      expect(offer, `${agentName} is offered every connection`).not.toBeNull();
      expect(offer!.refused.map((r) => r.connectionId)).toContain(
        world.connection(connectionName).id,
      );
    },
    async tryToAllowWrites(person, connectionName, agentName) {
      world.outcome = await attempt(() =>
        person.api.connections.setGrantToolAccess.mutate({
          agentId: world.agent(agentName).id,
          connectionId: world.connection(connectionName).id,
          access: { read: "allow", write: "allow", overrides: {} },
        }),
      );
      world.note({
        step: "writes allowed",
        connectionName,
        agentName,
        refused: world.outcome.refused,
      });
    },
    async take(person, connectionName, agentName) {
      await person.api.connections.updateAgentConnections.mutate({
        agentId: world.agent(agentName).id,
        grant: [],
        revoke: [world.connection(connectionName).id],
      });
      world.note({ step: "connection taken", connectionName, agentName });
    },
    async expectGrantRefused(_person, reason) {
      expect(refusal, "the grant was accepted").toBeDefined();
      expect(refusal!).toMatch(reason);
    },
    async make(person, name, host, forAgent) {
      const made = await person.api.connections.create.mutate(
        customHeader(world, name, host),
      );
      world.connections.set(name, {
        owner: person.persona,
        name: world.unique(name),
        id: made.id,
      });
      world.made.push({
        kind: "connection",
        owner: person.persona,
        id: made.id,
      });
      if (forAgent !== undefined)
        await person.api.connections.updateAgentConnections.mutate({
          agentId: world.agent(forAgent).id,
          grant: [made.id],
          revoke: [],
        });
      world.note({ step: "connection made", name, id: made.id, forAgent });
    },
    async remove(person, name) {
      await person.api.connections.delete.mutate({
        id: world.connection(name).id,
      });
      world.note({ step: "connection removed", name });
    },
    async replaceSecret(person, name) {
      await person.api.connections.update.mutate({
        id: world.connection(name).id,
        value: world.unique("acceptance-replaced-secret"),
      });
      world.note({ step: "secret replaced", name });
    },
    async lookAtAgent(person, agentName) {
      const held = await grantsOf(person, world.agent(agentName).id);
      world.note({ step: "agent's connections read", agentName, held });
    },
    async takePlatform(person, agentName) {
      const agentId = world.agent(agentName).id;
      const connectionId = await platformConnection(person);
      await person.api.connections.updateAgentConnections.mutate({
        agentId,
        grant: [],
        revoke: [connectionId],
      });
      world.undo.push(() =>
        person.api.connections.updateAgentConnections.mutate({
          agentId,
          grant: [connectionId],
          revoke: [],
        }),
      );
      world.note({ step: "platform connection taken", agentName });
    },
    async tryToHoldPlatformAsOwner(person, agentName) {
      const agentId = world.agent(agentName).id;
      const connectionId = await platformConnection(person);
      const held = (
        await person.api.connections.getAgentConnections.query({ agentId })
      ).connections.find((c) => c.connectionId === connectionId);
      expect(held, `${agentName} does not hold the platform`).toBeDefined();
      const before = held!.scope ?? null;
      world.outcome = await attempt(() =>
        person.api.connections.setGrantScope.mutate({
          agentId,
          connectionId,
          scope: null,
        }),
      );
      if (world.outcome.refused === undefined)
        world.undo.push(() =>
          person.api.connections.setGrantScope.mutate({
            agentId,
            connectionId,
            scope: before,
          }),
        );
      world.note({ step: "platform as owner tried", agentName });
    },
    async switchOffOnKey(person, agentName, side, permission) {
      const agentId = world.agent(agentName).id;
      const connectionId = await platformConnection(person);
      const held = (
        await person.api.connections.getAgentConnections.query({ agentId })
      ).connections.find((c) => c.connectionId === connectionId);
      expect(held?.scope?.kind, `${agentName} does not act as itself`).toBe(
        "platform",
      );
      const before = held!.scope!;
      const granted = before.kind === "platform" ? before.switches : [];
      const off = keySwitchOf(side, permission);
      expect(granted, `${agentName} has "${off.id}" off already`).toContain(
        off.id,
      );
      await person.api.connections.setGrantScope.mutate({
        agentId,
        connectionId,
        scope: {
          kind: "platform",
          reach: "own",
          switches: granted.filter((id) => id !== off.id),
        },
      });
      world.undo.push(() =>
        person.api.connections.setGrantScope.mutate({
          agentId,
          connectionId,
          scope: before,
        }),
      );
      world.note({ step: "key switch off", agentName, side, permission });
    },
    async switchOnKey(person, agentName, switchId) {
      const agentId = world.agent(agentName).id;
      const connectionId = await platformConnection(person);
      const held = (
        await person.api.connections.getAgentConnections.query({ agentId })
      ).connections.find((c) => c.connectionId === connectionId);
      expect(held?.scope?.kind, `${agentName} does not act as itself`).toBe(
        "platform",
      );
      const before = held!.scope!;
      const granted = before.kind === "platform" ? before.switches : [];
      await person.api.connections.setGrantScope.mutate({
        agentId,
        connectionId,
        scope: {
          kind: "platform",
          reach: "own",
          switches: [...new Set([...granted, switchId])],
        },
      });
      world.undo.push(() =>
        person.api.connections.setGrantScope.mutate({
          agentId,
          connectionId,
          scope: before,
        }),
      );
      world.note({ step: "key switch on", agentName, switchId });
    },
    async expectPlatformHeld(person, agentName, asItself) {
      const agentId = world.agent(agentName).id;
      const connectionId = await platformConnection(person);
      await expect
        .poll(
          async () => {
            const { connections } =
              await person.api.connections.getAgentConnections.query({
                agentId,
              });
            const grant = connections.find(
              (c) => c.connectionId === connectionId,
            );
            if (grant === undefined) return "not held";
            return grant.scope?.kind === "platform" &&
              grant.scope.reach === "own"
              ? "as itself"
              : "as its owner";
          },
          { timeout: 30_000, message: `how ${agentName} holds the platform` },
        )
        .toBe(asItself ? "as itself" : "not held");
    },
    async expectHeld(person, connectionName, agentName, held) {
      const agentId = world.agent(agentName).id;
      const connectionId = world.connection(connectionName).id;
      await expect
        .poll(
          async () => (await grantsOf(person, agentId)).includes(connectionId),
          {
            timeout: 30_000,
            message: `${agentName} ${held ? "does not hold" : "still holds"} ${connectionName}`,
          },
        )
        .toBe(held);
    },
  };
}
