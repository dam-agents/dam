import { mkdirSync } from "node:fs";

import { type Browser, expect, type Page } from "@playwright/test";
import { test as base } from "playwright-bdd";
import {
  connectionEgressPlaceholder,
  E2E_PERFORM_FETCH_MAX_TIMEOUT_MS,
} from "api-server-api";
import { signInViaUi } from "e2e-shared";

import { acpRequest, promptOnce, promptWhenSettled } from "./acp.js";
import { browserControl, watchBrowser } from "./browser.js";
import { mockTemplateId } from "./config.js";
import { requestOf, waitingApprovals } from "./egress.js";
import { apiDriver } from "./drivers/api/index.js";
import type { Driver, Surface } from "./drivers/driver.js";
import { uiDriver } from "./drivers/ui/index.js";
import type { Pages } from "./drivers/ui/pages.js";
import {
  emailOf,
  type Persona,
  type Person,
  personas,
  preparePerson,
  warmMockAgent,
} from "./people.js";
import { customHeader, World } from "./world.js";
import { publishing } from "./scripted.js";

export type { Surface } from "./drivers/driver.js";

const mockReplyEnv = "MOCK_DEFAULT_REPLY";
const mockToolEnv = "MOCK_TOOL_CALL";
const mockShellEnv = "MOCK_SHELL";
const requireConnectionAddressEnv = "PLATFORM_REQUIRE_CONNECTION_ADDRESS";

/** UNIT_BOUNDARY_DESCRIPTION: waits until the agent's harness reads `value` for `envName` (`null`: unset), so a change that restarts the agent's machine has restarted it by the time this returns. */
async function untilHarnessSees(
  world: World,
  owner: Person,
  agentId: string,
  envName: string,
  value: string | null,
): Promise<void> {
  let lastAnswer: Record<string, unknown> = { answer: "none yet" };
  try {
    await expect
      .poll(
        async () => {
          try {
            const got =
              (await owner.api.e2e.getEnv.query({ agentId, name: envName }))
                ?.value ?? null;
            lastAnswer = { answer: got };
            return got;
          } catch (error) {
            lastAnswer = { error: String(error) };
            return null;
          }
        },
        {
          timeout: 120_000,
          intervals: [250, 500, 1_000],
          message: `${owner.persona}'s agent never took ${envName}`,
        },
      )
      .toBe(value);
  } catch (error) {
    const why = await whyNotTaken(owner, agentId, lastAnswer);
    world.note({
      step: "agent never took its environment",
      agentId,
      envName,
      ...why,
    });
    throw new Error(
      `${owner.persona}'s agent never took ${envName}; it says ${JSON.stringify(why)}`,
      { cause: error },
    );
  }
}

async function setAndVerifyEnv(
  world: World,
  owner: Person,
  agentId: string,
  wanted: ReadonlyMap<string, string | null>,
  agentName?: string,
): Promise<void> {
  const env = (await owner.api.agents.get.query({ id: agentId })).env ?? [];
  await owner.api.agents.setEnv.mutate({
    id: agentId,
    env: [
      ...env.filter((v) => !wanted.has(v.name)),
      ...[...wanted]
        .filter(([, value]) => value !== null)
        .map(([envName, value]) => ({ name: envName, value: value! })),
    ],
  });
  for (const [envName, value] of wanted)
    await untilHarnessSees(world, owner, agentId, envName, value);
  for (const [envName, value] of wanted) {
    const expected =
      value === null ? `[env ${envName} unset]` : `[env ${envName}] ${value}`;
    await expect
      .poll(
        async () => {
          const turn = await promptWhenSettled(
            agentId,
            await owner.token(),
            `__ENV__ ${envName}`,
          ).catch(() => undefined);
          if (turn === undefined) return "";
          if (agentName !== undefined) {
            world.opened(
              owner.persona,
              agentName,
              `__ENV__ ${envName}`,
              turn.sessionId,
            );
          } else {
            world.made.push({
              kind: "session",
              owner: owner.persona,
              id: turn.sessionId,
              agentId,
            });
          }
          return turn.reply.trim();
        },
        {
          timeout: 120_000,
          intervals: [2_000],
          message: `${owner.persona}'s agent never ran with ${envName}`,
        },
      )
      .toBe(expected);
  }
}

interface Cast {
  person(persona: Persona): Promise<Person>;
  storageState(persona: Persona): Promise<string>;
  warmAgent(persona: Persona, index: number): Promise<string>;
  /** UNIT_BOUNDARY_DESCRIPTION: takes a warm agent that did not wake out of use and puts it to sleep, so it frees its runner's memory, and keeps its disk, so a failed run's cluster dump still reads what its runtime logged. A person's next preparation deletes it, as every agent that is not warm. */
  retireWarm(persona: Persona, id: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: puts every warm agent of the slot to sleep that the running example does not hold, and answers how many it put to sleep. The next example that takes one wakes it again. */
  makeRoom(keep: ReadonlySet<string>): Promise<number>;
}

/** UNIT_BOUNDARY_DESCRIPTION: what a request an example makes an agent send carries beside its address. */
export interface SentRequest {
  method: string;
  headers?: Record<string, string>;
  body?: string;
}

interface Setup {
  connection(
    persona: Persona,
    name: string,
    kind:
      | { host: string; variable?: boolean; key?: string; envName?: string }
      | {
          provider: "openai" | "anthropic";
          /** UNIT_BOUNDARY_DESCRIPTION: the host the provider's calls go to instead of the provider's own; the key is then unique to the run, and a grant waits until the agent's gateway puts it on a request to that host. */
          host?: string;
        }
      /** UNIT_BOUNDARY_DESCRIPTION: an MCP server on the host, reached with a key unique to the run, so its grants carry tool access. Nothing serves it: the examples read the tool access a grant stores, and call no tool. */
      | { mcpServer: string },
  ): Promise<void>;
  allowAll(persona: Persona, host: string, agent: string): Promise<void>;
  rule(
    persona: Persona,
    agent: string,
    rule: { method: string; host: string; pathPattern: string },
    verdict: "allow" | "deny",
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: makes the agent send a request that is held for its owner, the given number of times, and records the approval that waits. A request other than a GET names its method, headers and body. */
  hold(
    agent: string,
    url: string,
    times: number,
    sent?: SentRequest,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a restricted agent its owner makes for the example and waits for. An agent is restricted from its creation on, so no warm agent can be one: the example makes its own, and it is deleted when the example ends. */
  restrictedAgent(persona: Persona, name: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: makes the agent send one request and waits for what it got back, which a step reads from the World. */
  fetch(agent: string, url: string, sent?: SentRequest): Promise<void>;
  flag(
    persona: Persona,
    feature:
      | "chat-network-approvals"
      | "restricted-agents"
      | "sealed-artifacts"
      | "page-conversations",
    enabled?: boolean,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an HTML artifact in a person's library, made through the API with the page's source as the example writes it. An artifact of an agent of the example is an interactive page of that agent, with the page data it names. */
  artifact(
    persona: Persona,
    title: string,
    page: {
      html: string;
      agent?: string;
      data?: { name: string; content: string }[];
    },
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a newer version of an artifact of the example, published by its owner through the API, so the version the artifact was made with becomes a past version. */
  artifactVersion(title: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an artifact of the example shared through its share link, by its owner through the API: restricted to one person of the example, or public to anyone who holds the link. */
  share(title: string, to: Persona | "public"): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an interactive page of an agent of the example that chats with it, made as `artifact` makes one; when the example ends, the Sessions of the page's conversations are deleted, so a warm agent does not keep them. */
  chatPage(agent: string, title: string, html: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a message the owner sent from the chat of a page of the example, as the page's app sends it: the server names the Session of the page's conversation "main", or how to start it, and the message goes into it as a chat prompt over the web UI's relay. It waits for the reply to end and answers with what the agent wrote. */
  pageMessage(title: string, text: string): Promise<string>;
  /** UNIT_BOUNDARY_DESCRIPTION: what a running agent of the example writes on every turn from now on, as the mock's script of session updates, each after its own wait; the example puts the agent's plain answer back when it ends. */
  reply(
    agent: string,
    updates: { delayMs?: number; update: Record<string, unknown> }[],
  ): Promise<void>;
  grant(persona: Persona, connection: string, agent: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a new agent of its own, never a warm one, so nothing an earlier example did with it counts, such as its spend that day. A running one is waited for, as a running sub-agent is. */
  agent(
    persona: Persona,
    name: string,
    state?: { running: boolean },
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a sub-agent its owner makes under an agent of the example, through the one call that makes sub-agents. A running one is waited for, since an example that scripts it or writes to it needs its machine up. */
  subAgent(
    parent: string,
    name: string,
    state?: { running: boolean; answer?: string },
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the command a running agent of the example runs on every turn from now on, as `runningAgent` sets it for an agent it takes; a function of the agent's own id when the command names the agent itself. */
  script(
    agent: string,
    shell: string | ((self: string) => string),
  ): Promise<void>;
  sleep(agent: string): Promise<void>;
  freshBrowser(agent: string): Promise<void>;
  browserTabs(agent: string, titles: string[], front: string): Promise<void>;
  closedTab(agent: string, title: string): Promise<void>;
  session(persona: Persona, agent: string, text: string): Promise<void>;
  runningAgent(
    persona: Persona,
    name: string,
    behaviour?: {
      answer?: string;
      publishes?: string;
      calls?: { name: string; arguments: Record<string, unknown> };
      /** UNIT_BOUNDARY_DESCRIPTION: the command the agent runs on every turn; a function of the agent's own id when the command names the agent itself, since which warm agent a Given takes is known only once it takes one. */
      shell?: string | ((self: string) => string);
      requiresNaming?: boolean;
    },
  ): Promise<void>;
}

/** UNIT_BOUNDARY_DESCRIPTION: what the platform is asked to make for a connection of an example, the host its requests go to, and the secret a grant waits to see the agent's gateway put on them, where the example's kind has one: a custom-header connection made with a key of its own, and a provider moved to another host. */
function connectionInput(
  world: World,
  name: string,
  kind: Parameters<Setup["connection"]>[2],
) {
  if ("mcpServer" in kind)
    return {
      input: {
        templateId: "custom-mcp-none",
        name: world.unique(name),
        authKind: "none" as const,
        url: `https://${kind.mcpServer}/mcp`,
        headerName: "x-api-key",
        value: world.unique("acceptance-mcp-key"),
      },
      host: kind.mcpServer,
      secret: undefined,
    };
  if ("provider" in kind) {
    const value =
      kind.host === undefined
        ? "sk-acceptance-second-key"
        : world.unique(`sk-acceptance-${kind.provider}`);
    return {
      input: {
        templateId: kind.provider,
        name: world.unique(name),
        authKind: "header" as const,
        value,
        ...(kind.host === undefined ? {} : { host: kind.host }),
      },
      host: kind.host,
      secret: kind.host === undefined ? undefined : value,
    };
  }
  const input = customHeader(world, name, kind.host, kind);
  return {
    input,
    host: input.host,
    secret: kind.key === undefined ? undefined : input.value,
  };
}

/** UNIT_BOUNDARY_DESCRIPTION: the fields of an agent's view that explain why the platform has not brought it up, the empty ones left out, so a failed wake names its cause and not only the state it stayed in. */
const startFields = [
  "state",
  "error",
  "startWaitMessage",
  "notReadyMessage",
  "startFailure",
  "podTerminationReason",
  "podTerminationCode",
  "podRestartReason",
  "gatewayFailure",
  "overBudgetMessage",
  "contributionFailures",
];

function whyNotRunning(agent: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(agent).filter(
      ([key, value]) =>
        startFields.includes(key) &&
        value !== undefined &&
        !(Array.isArray(value) && value.length === 0),
    ),
  );
}

/** UNIT_BOUNDARY_DESCRIPTION: wakes an agent and waits up to four minutes for it to run. The CI node's memory is shared by every persona's runner, and the platform frees room only among one owner's agents, so a start the platform holds for room asks `makeRoom` once to put the other idle agents to sleep. A start still held a minute after that fails then, not at the timeout, since nothing more frees. Returns nothing once it runs, else what the platform says about it. */
/** UNIT_BOUNDARY_DESCRIPTION: what explains an env change the agent did not take in time: the last answer the agent gave to the env read, or the error that read got, and the agent's state with the fields that say why it does not run. A running agent that answers the old value has not been delivered the change, as when its runtime has not said hello to the api-server. */
async function whyNotTaken(
  owner: Person,
  agentId: string,
  lastAnswer: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const agent = await owner.api.agents.get
    .query({ id: agentId })
    .catch((error: unknown) => ({ error: String(error) }));
  return { lastAnswer, ...whyNotRunning(agent) };
}

async function untilRunning(
  owner: Person,
  id: string,
  makeRoom: () => Promise<number>,
): Promise<Record<string, unknown> | null> {
  await owner.api.agents.wake.mutate({ id }).catch(() => {});
  const deadline = Date.now() + 240_000;
  let roomMade: { at: number; slept: number } | null = null;
  for (;;) {
    const agent = await owner.api.agents.get.query({ id });
    if (agent.state === "running") return null;
    const held = agent.overBudget || Boolean(agent.startWaitMessage);
    if (held && roomMade === null) {
      roomMade = { at: Date.now(), slept: await makeRoom() };
      await owner.api.agents.wake.mutate({ id }).catch(() => {});
    }
    const heldTooLong =
      held && roomMade !== null && Date.now() - roomMade.at > 60_000;
    if (heldTooLong || Date.now() > deadline)
      return {
        ...whyNotRunning(agent),
        ...(roomMade === null ? {} : { idleAgentsPutToSleep: roomMade.slept }),
      };
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

async function signIn(
  browser: Browser,
  person: Person,
  path: string,
): Promise<string> {
  const context = await browser.newContext();
  try {
    await signInViaUi(await context.newPage(), person.account, {
      acceptTerms: person.acceptedTerms,
    });
    await context.storageState({ path });
  } finally {
    await context.close();
  }
  return path;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the fixtures every example and journey runs on. A worker owns the accounts of its parallel slot and signs each persona in once. The slot keeps booted mock Agents per persona, marked by their description, which the Given steps rename and script and later workers of the slot wake and reuse, so an example costs seconds instead of a machine boot. A Given step scripts an Agent through its environment, which every harness process the mock starts reads: its answer, `MOCK_DEFAULT_REPLY`, and a platform tool it calls on every turn, `MOCK_TOOL_CALL`; it sets the answer when the example names one, sets or clears the tool call on every warm Agent it takes, and waits until the Agent reports them. What a test makes beyond the warm Agents, connections and agents alike, is deleted when it ends, so a machine it booted does not hold its runner's memory. A test owns its World, its Driver, which the project's `surface` option picks, and one browser page per persona, which Playwright traces and a sign-in step replaces with a fresh one; a scenario tagged `@wip` is expected to fail until the behaviour it states exists; when it fails, a screenshot of each page, the World's evidence and the state of every Agent it named are attached to it.
 */
export const test = base.extend<
  {
    surface: Surface;
    world: World;
    setup: Setup;
    pages: Pages;
    wip: void;
    driver: Driver;
    given: Driver;
    person: (persona: Persona) => Promise<Person>;
  },
  { cast: Cast }
>({
  surface: ["api", { option: true }],

  cast: [
    async ({ browser }, use, workerInfo) => {
      const slot = workerInfo.parallelIndex;
      const people = new Map<Persona, Promise<Person>>();
      const states = new Map<Persona, Promise<string>>();
      const warm = new Map<Persona, string[]>();
      mkdirSync(".auth", { recursive: true });
      const person = (persona: Persona) => {
        if (!people.has(persona))
          people.set(persona, preparePerson(persona, slot));
        return people.get(persona)!;
      };
      await use({
        person,
        storageState: (persona) => {
          if (!states.has(persona))
            states.set(
              persona,
              person(persona).then((p) =>
                signIn(browser, p, `.auth/${p.account.username}.json`),
              ),
            );
          return states.get(persona)!;
        },
        retireWarm: async (persona, id) => {
          const owner = await person(persona);
          await owner.api.agents.update
            .mutate({ id, description: "retired: did not wake" })
            .catch(() => {});
          await owner.api.agents.sleep.mutate({ id }).catch(() => {});
          const agents = warm.get(persona) ?? [];
          const index = agents.indexOf(id);
          if (index >= 0) delete agents[index];
        },
        makeRoom: async (keep) => {
          let slept = 0;
          for (const [persona, agents] of warm) {
            const owner = await person(persona);
            for (const id of agents) {
              if (id === undefined || keep.has(id)) continue;
              const { state } = await owner.api.agents.get.query({ id });
              if (state === "hibernated") continue;
              await owner.api.agents.sleep.mutate({ id }).catch(() => {});
              slept++;
            }
          }
          return slept;
        },
        warmAgent: async (persona, index) => {
          const agents = warm.get(persona) ?? [];
          warm.set(persona, agents);
          if (agents[index] === undefined)
            agents[index] = await warmMockAgent(await person(persona), index);
          return agents[index];
        },
      });
    },
    { scope: "worker", timeout: 600_000 },
  ],

  person: async ({ cast }, use) =>
    use((persona) => {
      if (!personas.includes(persona))
        throw new Error(
          `"${persona}" is no persona of the examples: use one of ${personas.join(", ")}`,
        );
      return cast.person(persona);
    }),

  world: async ({ cast }, use, testInfo) => {
    const world = new World();
    await use(world);
    for (const close of world.closers) close();
    if (testInfo.status === testInfo.expectedStatus) return;
    const agents = [];
    for (const record of world.agents.values()) {
      const owner = await cast.person(record.owner);
      agents.push(
        await owner.api.agents.get
          .query({ id: record.id })
          .catch((error: unknown) => ({ record, error: String(error) })),
      );
    }
    await testInfo.attach("evidence.json", {
      contentType: "application/json",
      body: JSON.stringify(
        { run: world.run, evidence: world.evidence, agents },
        null,
        2,
      ),
    });
  },

  setup: async ({ cast, world }, use) => {
    const allocated = new Map<Persona, number>();
    const makeRoomFor = (id: string) => () =>
      cast.makeRoom(
        new Set([id, ...[...world.agents.values()].map((agent) => agent.id)]),
      );
    const makeArtifact: Setup["artifact"] = async (
      persona,
      title,
      { html, agent, data },
    ) => {
      const owner = await cast.person(persona);
      const unique = world.unique(title);
      const { id } = await owner.api.artifactLibrary.create.mutate({
        title: unique,
        content: html,
        kind: "html",
        ...(agent === undefined
          ? {}
          : { agentId: world.agent(agent).id, interactive: true }),
        ...(data === undefined ? {} : { data }),
      });
      world.artifacts.set(title, { owner: persona, title: unique, id });
      world.made.push({ kind: "artifact", owner: persona, id });
      world.note({ step: "artifact made", persona, title: unique, id });
    };
    await use({
      connection: async (persona, name, kind) => {
        const owner = await cast.person(persona);
        const unique = world.unique(name);
        const { input, host, secret } = connectionInput(world, name, kind);
        const made = await owner.api.connections.create.mutate(input);
        world.connections.set(name, {
          owner: persona,
          name: unique,
          id: made.id,
          host,
          secret,
          envName: "envName" in input ? input.envName : undefined,
        });
        world.made.push({ kind: "connection", owner: persona, id: made.id });
        world.note({
          step: "connection made",
          persona,
          name: unique,
          id: made.id,
        });
      },
      grant: async (persona, connection, agent) => {
        const owner = await cast.person(persona);
        const agentId = world.agent(agent).id;
        const connectionId = world.connection(connection).id;
        // UNIT_BOUNDARY_DESCRIPTION: a warm agent may still hold a connection an earlier example made, while its removal reaches the agent; one to the same host is let go first, so the grant meets only what this example made.
        const grantedHost = world.connection(connection).host;
        const owned = await owner.api.connections.list.query();
        const ours = new Set([...world.connections.values()].map((c) => c.id));
        const stale = (
          await owner.api.connections.getAgentConnections.query({ agentId })
        ).connections
          .map((c) => owned.find((o) => o.id === c.connectionId))
          .filter(
            (c) =>
              c !== undefined &&
              !ours.has(c.id) &&
              c.templateId === "custom-header" &&
              grantedHost !== undefined &&
              JSON.stringify(c).includes(grantedHost),
          )
          .map((c) => c!.id);
        await owner.api.connections.updateAgentConnections.mutate({
          agentId,
          grant: [connectionId],
          revoke: stale,
        });
        await expect
          .poll(
            async () =>
              (
                await owner.api.connections.getAgentConnections.query({
                  agentId,
                })
              ).connections.map((c) => c.connectionId),
            { timeout: 30_000, message: `${agent} never held ${connection}` },
          )
          .toContain(connectionId);
        const { host, secret, envName } = world.connection(connection);
        if (host === undefined || secret === undefined) return;
        const placeholder = connectionEgressPlaceholder(connectionId);
        await expect
          .poll(
            async () =>
              (
                await owner.api.e2e.performFetch
                  .mutate({
                    agentId,
                    url: `https://${host}/headers`,
                    headers: { "x-api-key": placeholder },
                  })
                  .catch(() => ({ body: "" }))
              ).body,
            {
              timeout: 180_000,
              intervals: [3_000],
              message: `${agent}'s gateway never put ${connection}'s secret on a request to ${host}`,
            },
          )
          .toContain(secret);
        if (envName === undefined) return;
        await expect
          .poll(
            async () => {
              const turn = await promptWhenSettled(
                agentId,
                await owner.token(),
                `__ENV__ ${envName}`,
              ).catch(() => undefined);
              if (turn === undefined) return "";
              world.made.push({
                kind: "session",
                owner: persona,
                id: turn.sessionId,
                agentId,
              });
              return turn.reply.trim();
            },
            {
              timeout: 120_000,
              intervals: [3_000],
              message: `${agent} never ran with ${connection}'s placeholder in ${envName}`,
            },
          )
          .toBe(`[env ${envName}] ${placeholder}`);
      },
      allowAll: async (persona, host, agent) => {
        const owner = await cast.person(persona);
        const rule = await owner.api.egressRules.create.mutate({
          agentId: world.agent(agent).id,
          host,
          verdict: "allow",
        });
        world.undo.push(() =>
          owner.api.egressRules.revoke.mutate({ id: rule.id }),
        );
        const agentId = world.agent(agent).id;
        await expect
          .poll(
            async () =>
              (
                await owner.api.e2e.performFetch
                  .mutate({
                    agentId,
                    url: `https://${host}/status/204`,
                    timeoutMs: 15_000,
                  })
                  .catch(() => ({ status: 0 }))
              ).status,
            {
              timeout: 120_000,
              intervals: [3_000],
              message: `${agent}'s rule for all of ${host} never took effect`,
            },
          )
          .not.toBe(0);
        world.note({ step: "egress allowed", host, agent, rule: rule.id });
      },
      agent: async (persona, name, { running } = { running: false }) => {
        const owner = await cast.person(persona);
        const made = await owner.api.agents.create.mutate({
          name: world.unique(name),
          templateId: mockTemplateId,
        });
        world.agents.set(name, {
          owner: persona,
          name: made.name,
          id: made.id,
        });
        world.made.push({ kind: "agent", owner: persona, id: made.id });
        world.note({
          step: "agent made",
          persona,
          name: made.name,
          id: made.id,
        });
        if (!running) return;
        const why = await untilRunning(owner, made.id, makeRoomFor(made.id));
        if (why)
          throw new Error(
            `the agent ${made.name} did not start; the platform says ${JSON.stringify(why)}`,
          );
      },
      subAgent: async (
        parent,
        name,
        { running, answer } = { running: false },
      ) => {
        const above = world.agent(parent);
        const owner = await cast.person(above.owner);
        const made = await owner.api.agents.createSubAgent.mutate({
          parentId: above.id,
          name: world.unique(name),
        });
        world.agents.set(name, {
          owner: above.owner,
          name: made.name,
          id: made.id,
        });
        world.made.push({ kind: "agent", owner: above.owner, id: made.id });
        world.note({
          step: "sub-agent made",
          parent: above.name,
          name: made.name,
          id: made.id,
        });
        if (!running) return;
        const why = await untilRunning(owner, made.id, makeRoomFor(made.id));
        if (why)
          throw new Error(
            `the sub-agent ${made.name} did not start; the platform says ${JSON.stringify(why)}`,
          );
        if (answer !== undefined)
          await setAndVerifyEnv(
            world,
            owner,
            made.id,
            new Map([[mockReplyEnv, world.unique(answer)]]),
            name,
          );
      },
      script: async (agent, shell) => {
        const record = world.agent(agent);
        const owner = await cast.person(record.owner);
        await setAndVerifyEnv(
          world,
          owner,
          record.id,
          new Map([
            [
              mockShellEnv,
              typeof shell === "function" ? shell(record.id) : shell,
            ],
          ]),
          agent,
        );
      },
      session: async (persona, agent, text) => {
        const owner = await cast.person(persona);
        const turn = await promptOnce(
          world.agent(agent).id,
          await owner.token(),
          world.unique(text),
        );
        world.opened(persona, agent, text, turn.sessionId);
      },
      freshBrowser: async (agent) => {
        const record = world.agent(agent);
        const owner = await cast.person(record.owner);
        const cleared = await browserControl(owner, record.id, "clearData");
        expect(cleared.code, cleared.message).toBeUndefined();
      },
      browserTabs: async (agent, titles, front) => {
        const record = world.agent(agent);
        const owner = await cast.person(record.owner);
        await browserControl(owner, record.id, "clearData");
        const watch = await watchBrowser(owner, record.id);
        world.closers.push(watch.close);
        await expect
          .poll(() => watch.latest()?.state, {
            timeout: 120_000,
            message: `the browser of ${agent} never came up`,
          })
          .toBe("ready");
        const title = (t: string) =>
          `agent-browser eval 'document.title="${world.unique(t)}"'`;
        const script = titles
          .map((t, i) =>
            i === 0
              ? title(t)
              : `agent-browser tab new about:blank && ${title(t)}`,
          )
          .join(" && ");
        const env =
          (await owner.api.agents.get.query({ id: record.id })).env ?? [];
        const previous =
          env.find((v) => v.name === mockShellEnv)?.value ?? null;
        await setAndVerifyEnv(
          world,
          owner,
          record.id,
          new Map([[mockShellEnv, script]]),
          agent,
        );
        const turn = await promptWhenSettled(
          record.id,
          await owner.token(),
          world.unique("open the tabs"),
        );
        world.opened(record.owner, agent, "open the tabs", turn.sessionId);
        await setAndVerifyEnv(
          world,
          owner,
          record.id,
          new Map([[mockShellEnv, previous]]),
          agent,
        );
        let frontId = "";
        await expect
          .poll(
            () => {
              const tabs = watch.latest()?.tabs ?? [];
              frontId =
                tabs.find((t) => t.title === world.unique(front))?.id ?? "";
              return titles.every((t) =>
                tabs.some((tab) => tab.title === world.unique(t)),
              );
            },
            {
              timeout: 60_000,
              message: `the browser of ${agent} never showed its tabs`,
            },
          )
          .toBe(true);
        const named = (tab: { title: string }) =>
          titles.some((t) => tab.title === world.unique(t));
        for (const stray of (watch.latest()?.tabs ?? []).filter(
          (tab) => !named(tab),
        ))
          await browserControl(owner, record.id, "closeTab", { tab: stray.id });
        await expect
          .poll(() => watch.latest()?.tabs.length, {
            timeout: 30_000,
            message: `the browser of ${agent} kept a tab the example does not name`,
          })
          .toBe(titles.length);
        await browserControl(owner, record.id, "selectTab", { tab: frontId });
      },
      closedTab: async (agent, title) => {
        const record = world.agent(agent);
        const owner = await cast.person(record.owner);
        const watch = await watchBrowser(owner, record.id);
        world.closers.push(watch.close);
        let id = "";
        await expect
          .poll(
            () => {
              id =
                watch
                  .latest()
                  ?.tabs.find((t) => t.title === world.unique(title))?.id ?? "";
              return id;
            },
            { timeout: 60_000 },
          )
          .not.toBe("");
        await browserControl(owner, record.id, "closeTab", { tab: id });
        world.browserTabs.set(`${agent}/${title}`, id);
      },
      sleep: async (name) => {
        const agent = world.agent(name);
        const owner = await cast.person(agent.owner);
        await owner.api.agents.sleep.mutate({ id: agent.id });
        await expect
          .poll(
            async () =>
              (await owner.api.agents.get.query({ id: agent.id })).state,
            {
              timeout: 120_000,
              intervals: [1_000, 2_000],
              message: `${agent.name} did not fall asleep`,
            },
          )
          .toBe("hibernated");
        world.note({ step: "agent asleep", name: agent.name });
        world.undo.push(async () => {
          const why = await untilRunning(
            owner,
            agent.id,
            makeRoomFor(agent.id),
          );
          const { description } = await owner.api.agents.get.query({
            id: agent.id,
          });
          if (!why || description?.endsWith(" kb")) return;
          // UNIT_BOUNDARY_DESCRIPTION: a warm agent that does not come back from its sleep is retired, so the examples after this one get a new one instead of waiting on it; this example's own steps have already failed if the wake mattered to it.
          world.note({ step: "warm agent did not wake", id: agent.id, ...why });
          await cast.retireWarm(agent.owner, agent.id);
        });
      },
      rule: async (persona, agent, { method, host, pathPattern }, verdict) => {
        const owner = await cast.person(persona);
        const agentId = world.agent(agent).id;
        const made = await owner.api.egressRules.create.mutate({
          agentId,
          host,
          method,
          pathPattern,
          verdict,
        });
        world.undo.push(() =>
          owner.api.egressRules.revoke.mutate({ id: made.id }),
        );
        const covered = `https://${host}${pathPattern === "*" ? "/status/204" : pathPattern.replaceAll("*", "204")}`;
        await expect
          .poll(
            async () =>
              (
                await owner.api.e2e.performFetch
                  .mutate({ agentId, url: covered, timeoutMs: 5_000 })
                  .catch(() => ({ status: 0 }))
              ).status,
            {
              timeout: 180_000,
              intervals: [3_000],
              message: `${agent}'s rule for ${host}${pathPattern} never took effect`,
            },
          )
          .toBe(
            verdict === "deny"
              ? 403
              : covered.includes("/status/204")
                ? 204
                : 200,
          );
        for (const a of await waitingApprovals(owner, agentId))
          await owner.api.approvals.dismiss.mutate({ id: a.id });
      },
      hold: async (agent, url, times, sent) => {
        const record = world.agent(agent);
        const owner = await cast.person(record.owner);
        for (const a of await waitingApprovals(owner, record.id))
          await owner.api.approvals.dismiss.mutate({ id: a.id });
        const request = requestOf(`${sent?.method ?? "GET"} ${url}`);
        const results: Promise<{ status: number; body: string }>[] = [];
        for (let i = 0; i < times; i++) {
          results.push(
            owner.api.e2e.performFetch
              .mutate({
                agentId: record.id,
                url,
                ...sent,
                timeoutMs: E2E_PERFORM_FETCH_MAX_TIMEOUT_MS,
              })
              .then(
                (r) => ({ status: r.status, body: r.body }),
                () => ({ status: 0, body: "" }),
              ),
          );
          let approvalId = "";
          await expect
            .poll(
              async () => {
                const waiting = await waitingApprovals(
                  owner,
                  record.id,
                  request,
                );
                approvalId = waiting[0]?.id ?? "";
                return waiting.length;
              },
              {
                timeout: 20_000,
                message: `${agent}'s request to ${url} was not held`,
              },
            )
            .toBe(1);
          world.held.set(agent, { approvalId, url, results });
        }
        // UNIT_BOUNDARY_DESCRIPTION: a request that joins a waiting approval files nothing of its own, so the time it takes to reach the gateway is waited out rather than seen. Ceiling: a second request that takes longer than this to arrive would find the rule an allow always wrote, so that example could pass with one waiter; the upgrade is a waiter count on the approval that the spec can read.
        if (times > 1)
          await new Promise((resolve) => setTimeout(resolve, 5_000));
        world.undo.push(async () => {
          for (const a of await waitingApprovals(owner, record.id))
            await owner.api.approvals.dismiss.mutate({ id: a.id });
        });
      },
      fetch: async (agent, url, sent) => {
        const record = world.agent(agent);
        const owner = await cast.person(record.owner);
        const got = await owner.api.e2e.performFetch.mutate({
          agentId: record.id,
          url,
          ...sent,
          timeoutMs: E2E_PERFORM_FETCH_MAX_TIMEOUT_MS,
        });
        world.fetched.set(agent, { status: got.status, body: got.body });
        world.note({ step: "agent fetched", agent, url, status: got.status });
      },
      restrictedAgent: async (persona, name) => {
        const owner = await cast.person(persona);
        await owner.api.features.setFlag.mutate({
          feature: "restricted-agents",
          enabled: true,
        });
        world.undo.push(() =>
          owner.api.features.setFlag.mutate({
            feature: "restricted-agents",
            enabled: false,
          }),
        );
        const made = await owner.api.agents.create.mutate({
          name: world.unique(name),
          templateId: mockTemplateId,
          restricted: true,
        });
        world.agents.set(name, {
          owner: persona,
          name: made.name,
          id: made.id,
        });
        world.made.push({ kind: "agent", owner: persona, id: made.id });
        world.note({ step: "restricted agent made", persona, id: made.id });
        const why = await untilRunning(owner, made.id, makeRoomFor(made.id));
        if (why)
          throw new Error(
            `the restricted agent ${made.name} did not start; the platform says ${JSON.stringify(why)}`,
          );
      },
      flag: async (persona, feature, enabled = true) => {
        const owner = await cast.person(persona);
        await owner.api.features.setFlag.mutate({ feature, enabled });
        if (enabled)
          world.undo.push(() =>
            owner.api.features.setFlag.mutate({ feature, enabled: false }),
          );
      },
      artifact: makeArtifact,
      artifactVersion: async (title) => {
        const artifact = world.artifact(title);
        const owner = await cast.person(artifact.owner);
        const { version } = await owner.api.artifactLibrary.update.mutate({
          id: artifact.id,
          content: `<h1>${artifact.title}</h1><p>A newer version.</p>`,
        });
        world.note({ step: "artifact version", id: artifact.id, version });
      },
      share: async (title, to) => {
        const artifact = world.artifact(title);
        const owner = await cast.person(artifact.owner);
        const { shareUrl } = await owner.api.artifactLibrary.setSharing.mutate(
          to === "public"
            ? { id: artifact.id, visibility: "public" }
            : {
                id: artifact.id,
                visibility: "restricted",
                viewers: [await emailOf(await cast.person(to))],
              },
        );
        if (shareUrl === null)
          throw new Error(`${artifact.title} has no share link once shared`);
        world.artifacts.set(title, { ...artifact, shareUrl });
        world.note({ step: "artifact shared", id: artifact.id, to, shareUrl });
      },
      chatPage: async (agent, title, html) => {
        const persona = world.agent(agent).owner;
        await makeArtifact(persona, title, { agent, html });
        const owner = await cast.person(persona);
        const artifactId = world.artifact(title).id;
        world.undo.push(async () => {
          const listed =
            await owner.api.artifactLibrary.listConversations.query({
              artifactId,
            });
          if (!listed.ok) return;
          for (const { sessionId } of listed.conversations)
            await acpRequest(
              listed.agentId,
              await owner.token(),
              "platform/deleteSession",
              { sessionId },
            ).catch(() => {});
        });
      },
      pageMessage: async (title, text) => {
        const artifact = world.artifact(title);
        const owner = await cast.person(artifact.owner);
        const opened = await owner.api.artifactLibrary.openConversation.mutate({
          artifactId: artifact.id,
          conversation: "main",
        });
        if (!opened.ok)
          throw new Error(
            `${artifact.title} cannot open its conversation: ${opened.reason}`,
          );
        const turn = await promptOnce(
          opened.agentId,
          await owner.token(),
          text,
          opened.sessionId ?? undefined,
          {
            asChat: true,
            ...(opened.sessionId === null
              ? { platform: { mode: "chat", ...opened.start.platform } }
              : {}),
          },
        );
        world.made.push({
          kind: "session",
          owner: artifact.owner,
          id: turn.sessionId,
          agentId: opened.agentId,
        });
        world.note({ step: "page message sent", id: artifact.id, turn });
        return turn.reply;
      },
      reply: async (agent, updates) => {
        const { owner: persona, id } = world.agent(agent);
        const owner = await cast.person(persona);
        const answer = await owner.api.e2e.getEnv.query({
          agentId: id,
          name: mockReplyEnv,
        });
        const plain = answer?.value ?? "";
        world.undo.push(() =>
          owner.api.e2e.setScript.mutate({
            agentId: id,
            script: {
              entries:
                plain === ""
                  ? []
                  : [
                      {
                        sessionUpdate: {
                          sessionUpdate: "agent_message_chunk",
                          content: { type: "text", text: plain },
                        },
                      },
                    ],
            },
          }),
        );
        await owner.api.e2e.setScript.mutate({
          agentId: id,
          script: {
            entries: updates.map(({ delayMs, update }) => ({
              ...(delayMs === undefined ? {} : { delayMs }),
              sessionUpdate: update,
            })),
          },
        });
        world.note({ step: "agent's reply scripted", agent, id });
      },
      runningAgent: async (
        persona,
        name,
        { answer, publishes, calls, shell, requiresNaming } = {},
      ) => {
        const index = allocated.get(persona) ?? 0;
        allocated.set(persona, index + 1);
        const id = await cast.warmAgent(persona, index);
        const owner = await cast.person(persona);
        if ((await owner.api.agents.get.query({ id })).state !== "running") {
          const why = await untilRunning(owner, id, makeRoomFor(id));
          // UNIT_BOUNDARY_DESCRIPTION: a warm agent that does not wake is retired, so the next example that asks for one gets a new one instead of waiting four more minutes on the same agent; the failure carries what the platform said about it.
          if (why) {
            world.note({
              step: "warm agent did not wake",
              persona,
              id,
              ...why,
            });
            await cast.retireWarm(persona, id);
            throw new Error(
              `${persona}'s warm agent did not wake, and is retired; the platform says ${JSON.stringify(why)}`,
            );
          }
        }
        const unique = world.unique(name);
        await owner.api.agents.update.mutate({ id, name: unique });
        const wanted = new Map<string, string | null>([
          ...(answer === undefined
            ? []
            : [[mockReplyEnv, world.unique(answer)] as [string, string]]),
          [mockToolEnv, calls === undefined ? null : JSON.stringify(calls)],
        ]);
        wanted.set(
          mockShellEnv,
          publishes === undefined
            ? ((typeof shell === "function" ? shell(id) : shell) ?? null)
            : publishing(world.unique(publishes)),
        );
        world.agents.set(name, { owner: persona, name: unique, id });
        await setAndVerifyEnv(world, owner, id, wanted);
        // UNIT_BOUNDARY_DESCRIPTION: a warm agent goes on to the next example, so every approval of any kind that still waits on it when this one ends is dismissed: a card left behind would show under the next example's name for the agent.
        world.undo.unshift(async () => {
          const ids = (
            await owner.api.approvals.listForInstance.query({ agentId: id })
          )
            .filter((a) => a.status === "pending")
            .map((a) => a.id);
          if (ids.length > 0)
            await owner.api.approvals.dismissMany.mutate({ ids });
        });
        // UNIT_BOUNDARY_DESCRIPTION: the machine reads whether the agent requires naming from its env, and an env change restarts the machine. So the change, and the undo that sets it back for the next example, each waits until the harness reads the new value: else the example's session deletes reach a machine that is still restarting.
        const requireNaming = async (value: boolean) => {
          await owner.api.agents.setCredentialInjection.mutate({
            id,
            requireConnectionAddress: value,
          });
          await untilHarnessSees(
            world,
            owner,
            id,
            requireConnectionAddressEnv,
            String(value),
          );
        };
        if (requiresNaming !== undefined) {
          await requireNaming(requiresNaming);
          if (!requiresNaming) world.undo.push(() => requireNaming(true));
        }
        world.note({ step: "agent ready", persona, name: unique, id });
      },
    });
    for (const undo of world.undo.reverse()) await undo().catch(() => {});
    for (const item of world.made.reverse()) {
      const owner = await cast.person(item.owner);
      if (item.kind === "agent")
        await owner.api.agents.delete.mutate({ id: item.id }).catch(() => {});
      else if (item.kind === "session")
        await acpRequest(
          item.agentId!,
          await owner.token(),
          "platform/deleteSession",
          { sessionId: item.id },
        ).catch(() => {});
      else if (item.kind === "artifact")
        await owner.api.artifactLibrary.delete
          .mutate({ id: item.id })
          .catch(() => {});
      else
        await owner.api.connections.delete
          .mutate({ id: item.id })
          .catch(() => {});
    }
  },

  pages: async ({ browser, cast }, use, testInfo) => {
    const open = new Map<Persona, Page>();
    const pageIn = async (person: Person, storageState?: string) => {
      const page = await (await browser.newContext({ storageState })).newPage();
      await open.get(person.persona)?.context().close();
      open.set(person.persona, page);
      return page;
    };
    await use({
      of: async (person) =>
        open.get(person.persona) ??
        pageIn(person, await cast.storageState(person.persona)),
      fresh: (person) => pageIn(person),
    });
    const failed = testInfo.status !== testInfo.expectedStatus;
    for (const [persona, page] of open) {
      if (failed)
        await testInfo.attach(`${persona}-screenshot.png`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: "image/png",
        });
      await page.context().close();
    }
  },

  wip: [
    async ({}, use, testInfo) => {
      testInfo.fail(
        testInfo.tags.includes("@wip"),
        "@wip: expected to fail until the behaviour it states exists",
      );
      await use();
    },
    { auto: true },
  ],

  driver: async ({ surface, world, pages }, use) => {
    await use(
      surface === "ui" ? uiDriver(world, pages) : apiDriver(world, pages),
    );
  },

  // UNIT_BOUNDARY_DESCRIPTION: the driver a Given step sets state with: the API's whatever the surface, so a web UI example never prepares by clicking, and its Given steps take the same path as the API example's. On the API surface it is the example's own driver, so a Then reads what a Given sent.
  given: async ({ surface, driver, world, pages }, use) => {
    await use(surface === "api" ? driver : apiDriver(world, pages));
  },
});
