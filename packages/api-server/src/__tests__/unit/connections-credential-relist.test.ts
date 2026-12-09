/**
 * TEST_OVERVIEW: a Connection's key is replaced in place, and the gateway
 * injects it on the next request. The Agents that hold the Connection would
 * still wait minutes for their model catalog to list again, so a model
 * provider's new key also sends each of them one event that names the
 * Connection — and nothing of the key — while a Connection no model catalog
 * lists sends nothing.
 */
import { describe, expect, it } from "vitest";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { serviceHarness } from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(buildCatalog());

function harness() {
  const events: { agentId: string; kind: string; payload: unknown }[] = [];
  const world = serviceHarness({
    templates,
    brandName: "Test",
    fanOutEvent: async (agentId, event) =>
      void events.push({ agentId, ...event }),
  });
  return { ...world, events };
}

describe("a replaced connection key", () => {
  /** TEST_SCENARIO: The key of the agent's model provider is replaced. The
   * Agent gets one event that names the Connection and carries no secret, so
   * its model catalog lists the provider again at once. */
  it("sends each granted agent one relist event", async () => {
    const { svc, events } = harness();
    const id = await svc.createFromTemplate({
      templateId: "ibm-litellm",
      name: "ibm",
      authKind: "header",
      value: "old-key",
    });
    events.length = 0;

    await svc.update(id, { value: "new-key" });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      agentId: "agent-1",
      kind: "connection-credential-changed",
      payload: { connectionId: id },
    });
    expect(JSON.stringify(events)).not.toContain("new-key");
  });

  /** TEST_SCENARIO: A Connection no model catalog lists (a header credential
   * for a host of the owner's own) is rotated. No Agent is told to list
   * models, because nothing about its model catalog changed. */
  it("sends nothing for a connection no model catalog lists", async () => {
    const { svc, events } = harness();
    const id = await svc.createFromTemplate({
      templateId: "custom-header",
      name: "mine",
      authKind: "header",
      host: "api.example.com",
      headerName: "Authorization",
      value: "old-key",
    });
    events.length = 0;

    await svc.update(id, { value: "new-key" });

    expect(events).toEqual([]);
  });
});
