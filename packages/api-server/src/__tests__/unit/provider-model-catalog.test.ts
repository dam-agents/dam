import {
  type Connection,
  type HarnessCatalog,
  harnessCatalogOf,
  type HarnessView,
  type ModelDiscovery,
  type PriceTable,
} from "api-server-api";
import { describe, expect, it } from "vitest";
import {
  memorySecretStore,
  newConnectionsStore,
  serviceHarness,
  type StoredSecret,
} from "../helpers/connections-service.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { createProviderModelCatalog } from "../../modules/connections/services/provider-model-catalog.js";
import {
  loadShippedHarnessFacts,
  type ShippedHarnessFacts,
} from "../../modules/connections/infrastructure/shipped-harness-manifests.js";

const SECRET_PATH = "connection:anthropic";
const CREDENTIAL = "sk-ant-test";

const harness = (
  name: HarnessView["name"],
  providers: HarnessView["providers"],
): HarnessView => ({
  name,
  displayName: name,
  providers,
  tags: [],
  experimental: false,
});

const harnesses: Pick<HarnessCatalog, "default" | "harnesses"> = {
  default: "claude-code",
  harnesses: [
    harness("claude-code", ["anthropic", "openai", "bedrock"]),
    harness("pi", ["anthropic", "openai", "bedrock"]),
    harness("codex", ["openai"]),
    harness("bob", ["bob"]),
  ],
};

const shipped: Record<string, ShippedHarnessFacts> = Object.fromEntries(
  harnesses.harnesses.map((h) => [
    h.name,
    {
      name: h.name,
      modelRouter: true,
      harnessConfig: true,
      sessionModel: true,
      sessionSettings: ["mode", "effort"],
      derivedStartMode: ["mode"],
      catalog: {
        options: [
          {
            id: "effort",
            name: "Effort",
            category: "thought_level",
            choices: [{ value: "high", name: "High" }],
          },
        ],
      },
      ...(h.name === "claude-code" && {
        native: {
          templates: ["bedrock"],
          models: ["fable", "opus", "sonnet", "haiku"],
        },
      }),
      ...(h.name === "pi" && {
        native: { templates: ["bedrock"], models: "listed" as const },
      }),
    },
  ]),
);

const table: PriceTable = {
  source: { url: "test", commit: "test", committedAt: "2026-10-26" },
  models: {},
};

const secrets = new Map<string, StoredSecret>([
  [
    SECRET_PATH,
    {
      fields: { "": CREDENTIAL },
      annotations: {},
      purpose: "connection:anthropic",
    },
  ],
]);

const connection = (input: {
  id: string;
  templateId: string;
  env?: Record<string, string>;
}): Connection => ({
  id: input.id,
  ownerId: "owner",
  templateId: input.templateId,
  name: input.id,
  inputs: {},
  auth: {
    kind: "header",
    valueRef: { storeId: "test", path: SECRET_PATH, field: "" },
    headerName: "x-api-key",
    valueFormat: "{value}",
  },
  contributions: Object.entries(input.env ?? {}).map(([name, placeholder]) => ({
    kind: "env" as const,
    name,
    placeholder,
  })),
});

const observed =
  (entries: { id: string; contextWindow?: number }[]): ModelDiscovery =>
  async () => ({
    status: "observed",
    via: "ANTHROPIC_BASE_URL",
    models: entries.map((e) => ({ value: e.id, name: e.id })),
    entries: entries.map((e) => ({
      id: e.id,
      name: e.id,
      ...(e.contextWindow !== undefined && {
        info: { contextWindow: e.contextWindow },
      }),
    })),
  });

describe("the owner's provider model catalog", () => {
  it("lists a connection's models with the harnesses that can run them", async () => {
    const calls: { env: Record<string, string> }[] = [];
    const catalog = createProviderModelCatalog({
      secretStore: memorySecretStore(secrets),
      discover: async (spec, env) => {
        calls.push({ env });
        return observed([
          { id: "claude-sonnet-5", contextWindow: 200_000 },
          { id: "claude-tiny", contextWindow: 8_000 },
        ])(spec, env);
      },
      table,
      shipped,
    });
    const view = await catalog.read(
      [connection({ id: "conn-1", templateId: "anthropic" })],
      harnesses,
    );

    expect(view.defaultHarness).toBe("claude-code");
    expect(view.modelRouter).toBe(true);
    expect(view.harnesses.find((h) => h.name === "claude-code")).toMatchObject({
      sessionSettings: ["mode", "effort"],
      nativeTemplates: ["bedrock"],
    });
    expect(view.providers).toHaveLength(1);
    expect(view.providers[0]).toMatchObject({
      connectionId: "conn-1",
      alias: "anthropic",
      template: "anthropic",
      status: "listed",
      harnesses: ["claude-code", "pi"],
    });
    expect(view.providers[0]!.models.map((m) => m.name)).toEqual([
      "anthropic/claude-sonnet-5",
      "anthropic/claude-tiny",
    ]);
    expect(view.providers[0]!.models[0]!.harnesses).toEqual([
      "claude-code",
      "pi",
    ]);
    expect(view.providers[0]!.models[1]!.harnesses).toEqual([]);
    expect(calls[0]!.env.ANTHROPIC_BASE_URL).toBe("https://api.anthropic.com");
    expect(calls[0]!.env.ANTHROPIC_API_KEY).toBe(CREDENTIAL);
  });

  it("skips a connection whose template is not a model provider", async () => {
    const catalog = createProviderModelCatalog({
      secretStore: memorySecretStore(secrets),
      discover: observed([]),
      table,
      shipped,
    });
    const view = await catalog.read(
      [connection({ id: "conn-github", templateId: "github" })],
      harnesses,
    );

    expect(view.providers).toEqual([]);
  });

  /** TEST_SCENARIO: the router never lists Bedrock, so Claude Code is offered its own tier names there and Pi the inference profiles the Connection's region lists but its image models, each model to the harness that runs it. */
  it("offers each harness a natively run Connection's models its own way", async () => {
    const specs: string[] = [];
    const catalog = createProviderModelCatalog({
      secretStore: memorySecretStore(secrets),
      discover: async (spec, env) => {
        specs.push(
          `${env.AWS_ENDPOINT_URL_BEDROCK} ${env.AWS_BEARER_TOKEN_BEDROCK}`,
        );
        const ids = [
          "us.anthropic.claude-opus-5-5",
          "us.stability.stable-outpaint-v1:0",
        ];
        return {
          status: "observed",
          via: "AWS_ENDPOINT_URL_BEDROCK",
          models: ids.map((id) => ({ value: id, name: id })),
          entries: ids.map((id) => ({ id, name: id })),
        };
      },
      table,
      shipped,
    });
    const view = await catalog.read(
      [
        connection({
          id: "conn-bedrock",
          templateId: "bedrock",
          env: {
            AWS_ENDPOINT_URL_BEDROCK: "https://bedrock.us-east-1.amazonaws.com",
          },
        }),
      ],
      harnesses,
    );

    expect(specs).toEqual([
      `https://bedrock.us-east-1.amazonaws.com ${CREDENTIAL}`,
    ]);
    expect(view.providers[0]).toMatchObject({
      status: "listed",
      harnesses: ["claude-code", "pi"],
    });
    expect(view.providers[0]!.models.map((m) => [m.name, m.harnesses])).toEqual(
      [
        ["bedrock/fable", ["claude-code"]],
        ["bedrock/opus", ["claude-code"]],
        ["bedrock/sonnet", ["claude-code"]],
        ["bedrock/haiku", ["claude-code"]],
        ["bedrock/us.anthropic.claude-opus-5-5", ["pi"]],
      ],
    );
  });

  /** TEST_SCENARIO: a Bedrock key that may not list profiles still offers Pi the model the Connection pins, so an agent without a model can get one. */
  it("offers Pi a Bedrock Connection's pinned model when the listing fails", async () => {
    const catalog = createProviderModelCatalog({
      secretStore: memorySecretStore(secrets),
      discover: async () => ({ status: "unavailable" }),
      table,
      shipped,
    });
    const view = await catalog.read(
      [
        connection({
          id: "conn-bedrock",
          templateId: "bedrock",
          env: {
            AWS_ENDPOINT_URL_BEDROCK: "https://bedrock.us-east-1.amazonaws.com",
            AWS_BEDROCK_MODEL: "us.anthropic.claude-sonnet-5-5",
          },
        }),
      ],
      harnesses,
    );
    expect(harnessCatalogOf(view, "pi").providers[0]).toMatchObject({
      status: "listed",
      models: [{ name: "bedrock/us.anthropic.claude-sonnet-5-5" }],
    });
  });

  /** TEST_SCENARIO: Bob's gateway speaks a dialect Pi speaks, but the installed harness catalog runs Bob's provider on Bob alone, so Pi is never offered a Bob model and a pick from it cannot be dropped. */
  it("offers a Bob model to Bob and never to Pi", async () => {
    const catalog = createProviderModelCatalog({
      secretStore: memorySecretStore(secrets),
      discover: observed([{ id: "granite-4-1-8b" }]),
      table,
      shipped,
    });
    const view = await catalog.read(
      [connection({ id: "conn-bob", templateId: "bob" })],
      harnesses,
    );
    expect(view.providers[0]!.harnesses).toEqual(["bob"]);
    expect(harnessCatalogOf(view, "bob").providers[0]!.models).toHaveLength(1);
    expect(harnessCatalogOf(view, "pi").providers[0]).toMatchObject({
      status: "unsupported",
      models: [],
    });
  });

  /** TEST_SCENARIO: an agent's picker lists only the providers granted to that agent; the owner's other Connections stay out of its catalog. */
  it("lists an agent's catalog from its granted connections alone", async () => {
    const store = newConnectionsStore();
    for (const id of ["conn-granted", "conn-other"])
      store.rows.set(id, connection({ id, templateId: "anthropic" }));
    store.grants.add("conn-granted|agent-1");
    const read: string[][] = [];
    const { svc } = serviceHarness({
      templates: createConnectionTemplateRegistry(buildCatalog()),
      store,
      brandName: "Acme",
      providerModelCatalog: {
        read: async (connections) => {
          read.push(connections.map((c) => c.id));
          return {
            defaultHarness: "claude-code",
            modelRouter: true,
            harnesses: [],
            providers: [],
          };
        },
        inHouse: async () => ({ kind: "unknown" }),
      },
    });
    await svc.modelCatalog("agent-1");
    await svc.modelCatalog();
    expect(read).toEqual([["conn-granted"], ["conn-granted", "conn-other"]]);
  });

  it("keeps the last good list when a later listing fails", async () => {
    let fail = false;
    let calls = 0;
    let at = 1_000;
    const catalog = createProviderModelCatalog({
      secretStore: memorySecretStore(secrets),
      discover: async () => {
        calls++;
        return fail
          ? { status: "unavailable" }
          : {
              status: "observed",
              via: "x",
              models: [],
              entries: [{ id: "claude-sonnet-5", name: "claude-sonnet-5" }],
            };
      },
      table,
      shipped,
      now: () => new Date(at),
      refreshMs: 1_000,
    });
    const connections = [connection({ id: "conn-1", templateId: "anthropic" })];
    await catalog.read(connections, harnesses);
    fail = true;
    at += 2_000;
    await catalog.read(connections, harnesses);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const view = await catalog.read(connections, harnesses);

    expect(calls).toBeGreaterThan(1);
    expect(view.providers[0]!.status).toBe("unavailable");
    expect(view.providers[0]!.models.map((m) => m.name)).toEqual([
      "anthropic/claude-sonnet-5",
    ]);
  });

  it("lists a connection once within the refresh window", async () => {
    let calls = 0;
    const catalog = createProviderModelCatalog({
      secretStore: memorySecretStore(secrets),
      discover: async () => {
        calls++;
        return { status: "observed", via: "x", models: [], entries: [] };
      },
      table,
      shipped,
    });
    const connections = [connection({ id: "conn-1", templateId: "anthropic" })];
    await catalog.read(connections, harnesses);
    await catalog.read(connections, harnesses);

    expect(calls).toBe(1);
  });
});

describe("the shipped harness manifests", () => {
  it("carries the settings catalog and the native tiers from the agent manifests", () => {
    const facts = loadShippedHarnessFacts();

    expect(Object.keys(facts).sort()).toEqual(
      expect.arrayContaining(["claude-code", "codex", "pi", "bob", "copilot"]),
    );
    expect(facts["claude-code"]?.native).toEqual({
      templates: ["bedrock"],
      models: ["fable", "opus", "sonnet", "haiku"],
    });
    expect(facts["pi"]?.native).toEqual({
      templates: ["bedrock"],
      models: "listed",
    });
    expect(
      facts["codex"]?.catalog?.options.some((o) => o.id === "effort"),
    ).toBe(true);
    expect(facts["claude-code"]?.sessionSettings).toContain("effort");
  });
});
