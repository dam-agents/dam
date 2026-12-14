// TEST_OVERVIEW: a Connection's credential was replaced, so the runtime lists that provider's models again, and the state apply that brought the event never waits for the listing.
import { describe, expect, it } from "vitest";
import type { EventContext } from "agent-runtime-api";
import { createConnectionCredentialChangedPlugin } from "../../modules/runtime-channel/drivers/connection-credential-changed-plugin.js";

const ctx: EventContext = {
  eventId: "connection-credential-changed:agent-1:conn-ibm:1",
  agentHome: "",
  pluginStateDir: "",
  log: () => {},
};

describe("the connection-credential-changed plugin", () => {
  // TEST_SCENARIO: The api-server pushes the event when a key is replaced. The handler starts one catalog refresh and returns at once, so the apply that carried the event does not wait for a gateway round trip.
  it("starts one refresh without waiting for it", async () => {
    let refreshes = 0;
    const handler = createConnectionCredentialChangedPlugin({
      refresh: () => {
        refreshes += 1;
        return new Promise<void>(() => {});
      },
    }).bindEvent!("connection-credential-changed", {
      impl: "connection-credential-changed",
    });

    await handler({ connectionId: "conn-ibm" }, ctx);

    expect(refreshes).toBe(1);
  });
});
