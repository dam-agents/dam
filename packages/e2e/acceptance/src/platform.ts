import { expect } from "@playwright/test";
import {
  DAM_TEMPLATE_ID,
  KEY_SWITCHES,
  type KeySwitch,
  type KeySwitchSide,
} from "api-server-api";

import type { Person } from "./people.js";

/** UNIT_BOUNDARY_DESCRIPTION: the id of the platform's own Connection among a person's Connections, which the install makes for every owner. */
export async function platformConnection(person: Person): Promise<string> {
  const held = (await person.api.connections.list.query()).find(
    (c) => c.templateId === DAM_TEMPLATE_ID,
  );
  expect(held, `${person.persona} has no platform connection`).toBeDefined();
  return held!.id;
}

/** UNIT_BOUNDARY_DESCRIPTION: the switch of an agent's own key that turns one permission on, on the agent itself or on its sub-agents. */
export function keySwitchOf(
  side: KeySwitchSide,
  permission: string,
): KeySwitch {
  const found = KEY_SWITCHES.find(
    (s) => s.side === side && s.permissions.some((p) => p === permission),
  );
  expect(found, `no switch turns on "${permission}" for ${side}`).toBeDefined();
  return found!;
}
