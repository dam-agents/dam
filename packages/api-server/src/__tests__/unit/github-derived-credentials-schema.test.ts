// TEST_OVERVIEW: a GitHub sign-in or App installation keeps the derived credentials recorded with it when its record is read back. The schema the repository parses every stored record with drops a field it does not know, so a renewal that reads and writes the record would otherwise lose every derived credential on it.
import { connectionAuthConfigSchema } from "api-server-api";
import { describe, expect, it } from "vitest";

const DERIVED = [
  {
    key: "github-scope-1",
    valueRef: { storeId: "k8s", path: "conn-derived-1", field: "value" },
    inputs: { scope: '{"repositoryIds":[1]}' },
  },
];

describe("a GitHub parent's derived credentials", () => {
  // TEST_SCENARIO: a sign-in's record read back carries its derived credentials unchanged.
  it("survive a read of a GitHub sign-in", () => {
    const auth = {
      kind: "oauth" as const,
      clientId: "client",
      accessTokenRef: { storeId: "k8s", path: "conn-1", field: "access" },
      scopes: [],
      tokenUrl: "https://github.com/login/oauth/access_token",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      derived: DERIVED,
    };
    expect(connectionAuthConfigSchema.parse(auth)).toMatchObject({
      derived: DERIVED,
    });
  });

  // TEST_SCENARIO: an App installation's record read back carries its derived credentials unchanged.
  it("survive a read of a GitHub App installation", () => {
    const auth = {
      kind: "github-app" as const,
      appId: "1",
      installationId: "2",
      privateKeyRef: { storeId: "k8s", path: "conn-2", field: "key" },
      accessTokenRef: { storeId: "k8s", path: "conn-2", field: "token" },
      apiBaseUrl: "https://api.github.com",
      derived: DERIVED,
    };
    expect(connectionAuthConfigSchema.parse(auth)).toMatchObject({
      derived: DERIVED,
    });
  });
});
