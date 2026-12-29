import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentsInstallSettings, loadConfig } from "../../config.js";

const REQUIRED_ENV: Record<string, string> = {
  PLATFORM_RELEASE_NAME: "platform",
  PLATFORM_HARNESS_SERVER_URL: "http://harness.local:8080",
  DATABASE_URL: "postgres://localhost:5432/test",
  ACTIVITY_HMAC_KEY: "test-activity-hmac-key",
  API_KEY_HMAC_KEY: "test-api-hmac-key",
  SHARE_BASE_URL: "http://share.localhost:4444",
  CONTENT_BASE_URL: "http://content.localhost:4444",
  TERMS_VERSION: "1",
  TERMS_TEXT: "terms",
};

const MANAGED_KEYS = [
  ...Object.keys(REQUIRED_ENV),
  "APPROVAL_HOLD_SECONDS",
  "ACP_TURN_STALL_PROBE_SECONDS",
];

describe("loadConfig — turn watch invariants", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of MANAGED_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const k of MANAGED_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("raises a stall probe below the approval hold to the hold", () => {
    process.env.APPROVAL_HOLD_SECONDS = "3600";
    process.env.ACP_TURN_STALL_PROBE_SECONDS = "1800";
    expect(loadConfig().acpTurnStallProbeSeconds).toBe(3600);
  });

  it("accepts the built-in defaults (30m probe, 30m hold)", () => {
    const config = loadConfig();
    expect(config.approvalHoldSeconds).toBe(1800);
    expect(config.acpTurnStallProbeSeconds).toBe(1800);
  });
});

describe("loadConfig — version", () => {
  const managed = [...Object.keys(REQUIRED_ENV), "PLATFORM_APP_VERSION"];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of managed) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const k of managed) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("recommends the CLI of a tagged release", () => {
    process.env.PLATFORM_APP_VERSION = "0.2.24";
    expect(loadConfig()).toMatchObject({
      appVersion: "0.2.24",
      recommendedClientCliVersion: "0.2.24",
    });
    process.env.PLATFORM_APP_VERSION = "0.2.24-rc3";
    expect(loadConfig().recommendedClientCliVersion).toBe("0.2.24-rc3");
  });

  // TEST_SCENARIO: a release branch cut after the spelling change reports `-rc.N`. The server must recommend that candidate like any other, or its clients are told nothing about the version to reach. A zero-padded number is not a semver identifier and npm refuses to publish it, so it is not recommended either.
  it("recommends the CLI of a release candidate spelled -rc.N", () => {
    process.env.PLATFORM_APP_VERSION = "0.2.25-rc.1";
    expect(loadConfig().recommendedClientCliVersion).toBe("0.2.25-rc.1");
    process.env.PLATFORM_APP_VERSION = "0.2.25-rc.10";
    expect(loadConfig().recommendedClientCliVersion).toBe("0.2.25-rc.10");
    for (const invalid of ["0.2.25-rc.01", "0.2.25-rc.09", "0.2.25-rc."]) {
      process.env.PLATFORM_APP_VERSION = invalid;
      expect(loadConfig().recommendedClientCliVersion).toBeUndefined();
    }
  });

  // TEST_SCENARIO: CD stamps a build from main `<version>-dev-<sha>`, a version npm never publishes. Recommending it would warn every CLI that is behind a release nobody can install.
  it("recommends no CLI for a build from main", () => {
    process.env.PLATFORM_APP_VERSION = "0.2.24-dev-db35e8abf4bd";
    const config = loadConfig();
    expect(config.appVersion).toBe("0.2.24-dev-db35e8abf4bd");
    expect(config.recommendedClientCliVersion).toBeUndefined();
  });
});

describe("loadConfig — Connection setup", () => {
  const saved: Record<string, string | undefined> = {};
  const SWITCHES = [
    "CONNECTIONS_OUTBOUND_ALLOW_PRIVATE_TARGETS",
    "CONNECTIONS_GITHUB_PERSONAL_ACCESS_TOKENS",
  ];

  beforeEach(() => {
    for (const name of SWITCHES) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const name of SWITCHES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  // TEST_SCENARIO: an install turns the private and cluster half of Connection setup on with one value, and naming it false keeps it off.
  it("parses CONNECTIONS_OUTBOUND_ALLOW_PRIVATE_TARGETS as a real boolean", () => {
    expect(loadConfig().connectionsOutboundAllowPrivateTargets).toBe(false);
    process.env.CONNECTIONS_OUTBOUND_ALLOW_PRIVATE_TARGETS = "true";
    expect(loadConfig().connectionsOutboundAllowPrivateTargets).toBe(true);
    process.env.CONNECTIONS_OUTBOUND_ALLOW_PRIVATE_TARGETS = "false";
    expect(loadConfig().connectionsOutboundAllowPrivateTargets).toBe(false);
  });

  // TEST_SCENARIO: GitHub personal access tokens are off unless the install turns them on; the chart's default is off too.
  it("parses CONNECTIONS_GITHUB_PERSONAL_ACCESS_TOKENS, off by default", () => {
    expect(loadConfig().connectionsGithubPersonalAccessTokens).toBe(false);
    process.env.CONNECTIONS_GITHUB_PERSONAL_ACCESS_TOKENS = "true";
    expect(loadConfig().connectionsGithubPersonalAccessTokens).toBe(true);
    const values = load(
      readFileSync(
        new URL("../../../../../helm/values.yaml", import.meta.url),
        "utf8",
      ),
    ) as { connections?: { githubPersonalAccessTokens?: boolean } };
    expect(values.connections?.githubPersonalAccessTokens).toBe(false);
  });

  // TEST_SCENARIO: a local cluster install, an Environment's included, reaches private addresses in Connection setup, because outside names resolve to the gateway's private address there; every other install keeps the chart's default, off.
  it("turns private targets on in the local overlay alone", () => {
    const read = (file: string) =>
      load(
        readFileSync(
          new URL(`../../../../../helm/${file}`, import.meta.url),
          "utf8",
        ),
      ) as { connections?: { outbound?: { allowPrivateTargets?: boolean } } };
    expect(read("values.yaml").connections?.outbound?.allowPrivateTargets).toBe(
      false,
    );
    expect(
      read("values-local.yaml").connections?.outbound?.allowPrivateTargets,
    ).toBe(true);
  });
});

describe("loadConfig — object storage", () => {
  const OBJECT_KEYS = [
    "OBJECT_STORAGE_ENDPOINT",
    "OBJECT_STORAGE_REGION",
    "OBJECT_STORAGE_BUCKET",
    "OBJECT_STORAGE_ACCESS_KEY_ID",
    "OBJECT_STORAGE_SECRET_ACCESS_KEY",
    "OBJECT_STORAGE_FORCE_PATH_STYLE",
    "MAX_ARTIFACT_BYTES",
  ];
  const managed = [...Object.keys(REQUIRED_ENV), ...OBJECT_KEYS];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of managed) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const k of managed) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("defaults the artifact cap to 1 GiB and the store group sanely", () => {
    process.env.OBJECT_STORAGE_ENDPOINT = "http://seaweedfs:8333";
    const config = loadConfig();
    expect(config.objectStorageEndpoint).toBe("http://seaweedfs:8333");
    expect(config.maxArtifactBytes).toBe(1024 ** 3);
    expect(config.objectStorageBucket).toBe("platform-artifacts");
    expect(config.objectStorageForcePathStyle).toBe(true);
  });

  it("lets an explicit MAX_ARTIFACT_BYTES win over the default", () => {
    process.env.OBJECT_STORAGE_ENDPOINT = "http://seaweedfs:8333";
    process.env.MAX_ARTIFACT_BYTES = "1048576";
    expect(loadConfig().maxArtifactBytes).toBe(1048576);
  });

  it("parses FORCE_PATH_STYLE=false as a real false", () => {
    process.env.OBJECT_STORAGE_ENDPOINT = "https://s3.us-east-1.amazonaws.com";
    process.env.OBJECT_STORAGE_FORCE_PATH_STYLE = "false";
    expect(loadConfig().objectStorageForcePathStyle).toBe(false);
  });

  it("rejects half a credential pair", () => {
    process.env.OBJECT_STORAGE_ENDPOINT = "http://seaweedfs:8333";
    process.env.OBJECT_STORAGE_ACCESS_KEY_ID = "platform";
    expect(() => loadConfig()).toThrow(/must be set together/);
  });
});

describe("agentsInstallSettings — what every agents module is built with", () => {
  const managed = [
    ...Object.keys(REQUIRED_ENV),
    "AGENT_DEFAULT_STORAGE_SIZE",
    "FEATURE_MODES",
    "FEATURE_DEFAULT_MODE",
    "CURVE_BENDER_DEPLOYMENT_API_KEY",
    "HARNESSES",
  ];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of managed) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const k of managed) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  // TEST_SCENARIO: the chart sets the disk default on the api-server. Every composition root takes the agents module's install facts from this one reading, so an Agent is stamped with the install's disk default rather than none, and holds at most ten sub-agents unless the operator says otherwise.
  it("carries the chart's disk default and the limit of sub-agents", () => {
    process.env.AGENT_DEFAULT_STORAGE_SIZE = "20Gi";
    expect(
      agentsInstallSettings(loadConfig(), {
        harnesses: [
          { name: "claude-code", runsRestricted: true },
          { name: "bob", runsRestricted: false },
        ],
      }),
    ).toEqual({
      defaultHarness: "claude-code",
      restrictedHarnesses: new Set(["claude-code"]),
      telemetry: false,
      agentDefaultStorageSize: "20Gi",
      subAgentsMax: 10,
    });
  });

  // TEST_SCENARIO: an operator sets the install's default mode off. It reaches the experimental Apps feature, and an internal feature still reads as each person's own switch.
  it("gives the default mode to an experimental feature and not to an internal one", () => {
    process.env.FEATURE_DEFAULT_MODE = "off";
    expect(loadConfig().featureModes).toMatchObject({
      apps: "off",
      processes: "user",
    });
  });

  // TEST_SCENARIO: an install's values still pin chat forms, which graduated, and the two features that graduated after it: the api-server starts, ignores the ids and keeps the other modes it names.
  it("ignores a feature the chart names after it graduated", () => {
    process.env.FEATURE_MODES = JSON.stringify({
      "chat-forms": "off",
      dambledore: "on",
      "custom-avatars": "on",
    });
    const modes = loadConfig().featureModes;
    expect(modes).not.toHaveProperty("chat-forms");
    expect(modes).not.toHaveProperty("dambledore");
    expect(modes).not.toHaveProperty("custom-avatars");
    expect(modes.processes).toBe("user");
  });

  // TEST_SCENARIO: an internal feature is each person's own to switch, whatever the install says. The install's default mode does not reach it, and values that name one are refused, so an operator does not believe in a pin that does nothing.
  it("leaves an internal feature to each user and refuses a mode for one", () => {
    process.env.FEATURE_DEFAULT_MODE = "off";
    expect(loadConfig().featureModes).toMatchObject({ hermes: "user" });
    process.env.FEATURE_MODES = JSON.stringify({ hermes: "off" });
    expect(() => loadConfig()).toThrow(/hermes is an internal feature/);
  });

  // TEST_SCENARIO: the per-user mode was named `experimental` before features had levels. Values written then still start the install and mean the same.
  it("reads the old name of the per-user mode", () => {
    process.env.FEATURE_DEFAULT_MODE = "experimental";
    process.env.FEATURE_MODES = JSON.stringify({
      dambledore: "experimental",
      "custom-avatars": "experimental",
    });
    expect(loadConfig().featureModes).toMatchObject({ processes: "user" });
  });

  // TEST_SCENARIO: the deployment's CurveBender is offered only where the install sets its key; without one the install configures no shared CurveBender rather than failing the boot.
  it("offers the deployment CurveBender only with its key", () => {
    expect(loadConfig().curveBenderDeployment).toBeNull();
    process.env.CURVE_BENDER_DEPLOYMENT_API_KEY = "sk-deployment";
    expect(loadConfig().curveBenderDeployment).toEqual({
      apiKey: "sk-deployment",
    });
  });

  // TEST_SCENARIO: the chart's own price list is what every install boots with, so each row must pass the config schema.
  it("accepts the chart's price list", () => {
    const values = load(
      readFileSync(
        new URL("../../../../../helm/values.yaml", import.meta.url),
        "utf8",
      ),
    ) as { apiServer: { spend: { priceOverrides: unknown[] } } };
    process.env.SPEND_PRICE_OVERRIDES = JSON.stringify(
      values.apiServer.spend.priceOverrides,
    );
    try {
      expect(loadConfig().spendPriceOverrides).toEqual(
        values.apiServer.spend.priceOverrides,
      );
    } finally {
      delete process.env.SPEND_PRICE_OVERRIDES;
    }
  });

  /** TEST_SCENARIO: The chart names the harness new agents start on, and any
   * harness with an export rail means new agents carry their name for
   * telemetry. */
  it("carries the chart's default harness and whether telemetry is on", () => {
    process.env.HARNESSES = JSON.stringify({
      default: "codex",
      catalog: {
        codex: { displayName: "Codex" },
        bob: {
          displayName: "Bob",
          telemetryEnv: [{ name: "BOB_TELEMETRY_URL", value: "https://c" }],
        },
      },
    });
    expect(
      agentsInstallSettings(loadConfig(), { harnesses: [] }),
    ).toMatchObject({
      defaultHarness: "codex",
      telemetry: true,
    });
  });
});

describe("loadConfig — backchannel addresses", () => {
  const BACKCHANNEL_ENV: Record<string, string> = {
    BACKCHANNEL_UI_BASE_URL: "http://localhost:4444",
    BACKCHANNEL_KEYCLOAK_URL: "http://keycloak.localhost:4444",
    BACKCHANNEL_SHARE_BASE_URL: "http://share.localhost:4444",
    BACKCHANNEL_CONTENT_BASE_URL: "http://content.localhost:4444",
  };
  const managed = [
    ...Object.keys(REQUIRED_ENV),
    ...Object.keys(BACKCHANNEL_ENV),
  ];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of managed) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const k of managed) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  /**
   * TEST_SCENARIO: The chart sets no backchannel env when the backchannel is
   * off, and the install then has its public addresses alone.
   */
  it("has no backchannel without its env", () => {
    expect(loadConfig().backchannel).toBeNull();
  });

  it("reads the four backchannel addresses the chart sets", () => {
    Object.assign(process.env, BACKCHANNEL_ENV);
    expect(loadConfig().backchannel).toEqual({
      uiBaseUrl: "http://localhost:4444",
      keycloakExternalUrl: "http://keycloak.localhost:4444",
      shareBaseUrl: "http://share.localhost:4444",
      contentBaseUrl: "http://content.localhost:4444",
    });
  });

  /**
   * TEST_SCENARIO: Part of a backchannel would leave its sign-in or its share
   * pages pointing at the public addresses, so it is refused at boot.
   */
  it("refuses part of a backchannel", () => {
    process.env.BACKCHANNEL_UI_BASE_URL = "http://localhost:4444";
    expect(() => loadConfig()).toThrow(/must be set together/);
  });
});

describe("loadConfig — outbound links", () => {
  const LINKS_ENV = {
    docs: "LINKS_DOCS",
    computeRequest: "LINKS_COMPUTE_REQUEST",
    slackInstallRequest: "LINKS_SLACK_INSTALL_REQUEST",
    community: "LINKS_COMMUNITY",
  } as const;
  const managed = [...Object.keys(REQUIRED_ENV), ...Object.values(LINKS_ENV)];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of managed) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const k of managed) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  // TEST_SCENARIO: an install that leaves the chart's links alone keeps the documentation and help addresses the UI had built in before they became configurable.
  it("serves the chart's default links as the UI linked them before", () => {
    const values = load(
      readFileSync(
        new URL("../../../../../helm/values.yaml", import.meta.url),
        "utf8",
      ),
    ) as { links: Record<keyof typeof LINKS_ENV, string> };
    for (const [key, env] of Object.entries(LINKS_ENV)) {
      const value = values.links[key as keyof typeof LINKS_ENV];
      if (value) process.env[env] = value;
    }
    expect(loadConfig().links).toEqual({
      docs: "https://dam-agents.github.io/docs/",
      computeRequest:
        "https://ibm-research.slack.com/archives/C0B3F03NB24/p1788879773235759",
      slackInstallRequest: null,
      community: null,
    });
  });

  // TEST_SCENARIO: the chart leaves out the env of a link set empty, and the server then serves no link, which the UI hides.
  it("serves no link for one the install does not set", () => {
    expect(loadConfig().links).toEqual({
      docs: null,
      computeRequest: null,
      slackInstallRequest: null,
      community: null,
    });
  });
});

describe("loadConfig — database pool", () => {
  const managed = [...Object.keys(REQUIRED_ENV), "DATABASE_POOL_MAX"];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of managed) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    Object.assign(process.env, REQUIRED_ENV);
  });

  afterEach(() => {
    for (const k of managed) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  // TEST_SCENARIO: a pool of one connection serves a lock and nothing else, so the read the lock's own work makes waits on the lock itself; the server refuses to start rather than stall on its first arrival.
  it("refuses a pool of one connection", () => {
    process.env.DATABASE_POOL_MAX = "1";
    expect(() => loadConfig()).toThrow(/DATABASE_POOL_MAX must be 2 or more/);
  });

  // TEST_SCENARIO: two connections are the floor, one for a lock and one for the read the work inside it makes.
  it("accepts the smallest pool that can hold a lock and its read", () => {
    process.env.DATABASE_POOL_MAX = "2";
    expect(loadConfig().databasePoolMax).toBe(2);
  });
});
