// TEST_OVERVIEW: which client a request comes from. The web app and the CLI are told apart by the client a person signed in with. A request made with an API key, an owner key or an Agent key, is never the web app or the CLI, whatever client its token names, so the web app's own surfaces never answer a key.
import { describe, expect, it } from "vitest";

import {
  clientSurface,
  type VerifiedPrincipal,
} from "../../apps/api-server/admission/auth.js";

const ATTRIBUTION = { uiClientId: "dam-ui", cliClientId: "dam-cli" };

const person = (azp: string): VerifiedPrincipal => ({
  user: {
    sub: "owner-1",
    preferredUsername: "owner-1",
    holder: { kind: "person" },
    agentIds: "*",
  },
  azp,
  roles: [],
});

describe("the client a request comes from", () => {
  // TEST_SCENARIO: a person signed in to the web app or the CLI is that client; any other client is "other".
  it.each([
    ["dam-ui", "ui"],
    ["dam-cli", "cli"],
    ["something-else", "other"],
  ])("is %s's surface for a person", (azp, surface) => {
    expect(clientSurface(person(azp), ATTRIBUTION)).toBe(surface);
  });

  // TEST_SCENARIO: an owner key and an Agent key are "other" even when the client they carry is the web app's, as it would be on an install whose web app client is left empty.
  it.each([
    ["an owner key", { kind: "ownerKey", scopes: [] }],
    [
      "an agent key",
      { kind: "agentKey", agentId: "agent-a", itself: [], subAgents: [] },
    ],
  ] as const)("is other for %s", (_, holder) => {
    const key: VerifiedPrincipal = {
      ...person("dam-ui"),
      user: { ...person("dam-ui").user, holder, keyId: "key-1" },
    };
    expect(clientSurface(key, ATTRIBUTION)).toBe("other");
    expect(
      clientSurface({ ...key, azp: "" }, { ...ATTRIBUTION, uiClientId: "" }),
    ).toBe("other");
  });
});
