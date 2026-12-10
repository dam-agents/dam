// TEST_OVERVIEW: the in-cluster Sentry API's list of Agents, over HTTP. `GET /internal/sentry/agents` answers exactly the Agents with Sentry on, each with its id, its name (its id when it has none) and its description as stored (the onboarder trims it, as it did the custom resource's), so Sentry's onboarding learns about Agents from the store `agentStore.authority` puts in charge and not from the Kubernetes API. The answer is the same whether the Agents are read from their custom resources (`crd`) or from the control rows they were copied into (`postgres`, `contract`), so a switch onboards no Agent again. A store that cannot be read fails the request and is never answered as an empty list; every request without the install's service token is refused.
import { describe, expect, it } from "vitest";
import { createSentryApi } from "../../apps/sentry-api/app.js";
import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import {
  resourceFromRows,
  rowsFromResource,
} from "../../modules/agent-store/rows.js";

const TOKEN = "sentry-service-token-of-the-install";
const DEFAULTS = { cpuLimit: "1", memoryLimit: "2Gi" };
const SWITCHED_AT = "2026-12-10T12:00:00.000Z";

const resource = (
  id: string,
  uid: string,
  spec: Record<string, unknown>,
): KubeObject =>
  ({
    metadata: {
      name: id,
      uid,
      generation: 3,
      creationTimestamp: "2026-12-01T08:00:00Z",
      labels: { "agent-platform.ai/owner": "sub-1" },
      annotations: {},
    },
    spec: {
      image: "agent:1",
      harness: "claude-code",
      backend: { type: "vm", vm: {} },
      ...spec,
    },
  }) as unknown as KubeObject;

const RESOURCES = [
  resource("agent-w", "0f8fad5b-d9cb-469f-a165-708677289501", {
    name: "Workbench",
    description: "  Reads and summarizes issues.\n",
    sentry: true,
  }),
  resource("agent-unnamed", "0f8fad5b-d9cb-469f-a165-708677289502", {
    description: "Posts comments.",
    sentry: true,
  }),
  resource("agent-empty-name", "0f8fad5b-d9cb-469f-a165-708677289503", {
    name: "",
    sentry: true,
  }),
  resource("agent-off", "0f8fad5b-d9cb-469f-a165-708677289504", {
    name: "Off",
    description: "x",
    sentry: false,
  }),
  resource("agent-unset", "0f8fad5b-d9cb-469f-a165-708677289505", {
    name: "Unset",
    description: "y",
  }),
];

const fromResources = () => RESOURCES.map((cr) => parseInfraAgent(cr));

const fromRows = () =>
  RESOURCES.map((cr) => {
    const mapped = rowsFromResource(cr, DEFAULTS, SWITCHED_AT);
    if (mapped.refusal !== undefined) throw new Error(mapped.refusal);
    return parseInfraAgent(resourceFromRows(mapped.rows!));
  });

const SENTRY_AGENTS = [
  {
    id: "agent-w",
    name: "Workbench",
    description: "  Reads and summarizes issues.\n",
  },
  {
    id: "agent-unnamed",
    name: "agent-unnamed",
    description: "Posts comments.",
  },
  { id: "agent-empty-name", name: "agent-empty-name", description: "" },
];

function world(list: () => Promise<ReturnType<typeof fromResources>>) {
  const reject = () => Promise.reject(new Error("not in this test"));
  const app = createSentryApi({
    token: TOKEN,
    agents: { list },
    toolRules: { targets: reject, write: reject },
    companyPolicy: { read: reject, write: reject },
    agentPolicy: { read: reject, write: reject },
  });
  return (token: string | null = TOKEN) =>
    app.request("/internal/sentry/agents", {
      headers: token !== null ? { authorization: `Bearer ${token}` } : {},
    });
}

describe("the Sentry API's list of Agents", () => {
  // TEST_SCENARIO: a request with no bearer, or with another token, is refused with 401 and the store is not read.
  it("refuses a request without the service token", async () => {
    let reads = 0;
    const get = world(async () => {
      reads += 1;
      return fromResources();
    });
    for (const token of [null, "someone-elses-token-of-16"])
      expect((await get(token)).status).toBe(401);
    expect(reads).toBe(0);
  });

  // TEST_SCENARIO: under `crd` the Agents come from their custom resources; only those with `spec.sentry` true are listed, a missing or empty name falls back to the id, as the onboarder did when it read the resources itself, and the description is trimmed.
  it("lists exactly the Agents with Sentry on, from the custom resources", async () => {
    const answer = await world(async () => fromResources())();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(await answer.json()).toEqual({ agents: SENTRY_AGENTS });
  });

  // TEST_SCENARIO: under `postgres` and `contract` the Agents come from the control rows they were copied into; a row's id is its resource's name, so the answer is the same as from the resources and a switch onboards no Agent again.
  it("lists the same Agents from the control rows", async () => {
    const answer = await world(async () => fromRows())();
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ agents: SENTRY_AGENTS });
  });

  // TEST_SCENARIO: a store that cannot be read fails the request with a 5xx, so the onboarder keeps what it decided; an empty list would drop every Agent from its state.
  it("fails, and never answers an empty list, when the store cannot be read", async () => {
    const answer = await world(() =>
      Promise.reject(new Error("the store is down")),
    )();
    expect(answer.status).toBeGreaterThanOrEqual(500);
    const body = await answer.text();
    expect(body).not.toContain('"agents"');
  });
});
