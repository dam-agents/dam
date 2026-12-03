import { expect } from "@playwright/test";
import { DAM_TEMPLATE_ID } from "api-server-api";

import type { Person } from "./people.js";

/** UNIT_BOUNDARY_DESCRIPTION: the id of the platform's own Connection among a person's Connections, which the install makes for every owner. */
export async function platformConnection(person: Person): Promise<string> {
  const held = (await person.api.connections.list.query()).find(
    (c) => c.templateId === DAM_TEMPLATE_ID,
  );
  expect(held, `${person.persona} has no platform connection`).toBeDefined();
  return held!.id;
}
