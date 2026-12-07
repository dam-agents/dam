// TEST_OVERVIEW: Every way into the API server asks who is calling and what they hold, and each exception is named here with its reason. The test builds the server's real route table and its real table of socket paths from stand-ins, then asks each one as three callers: one with no credential, a key that holds nothing, and a key that belongs to an Agent. A route or socket that answers without a credential, or that answers a caller who holds nothing, must be in a list below; a name in a list that nothing answers to is stale and fails too. The procedures are observed one by one in procedure-access.test.ts: this test names the ones that any credential may call, and holds that the test hooks answer nothing on an install that runs no end-to-end tests.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { IncomingMessage } from "node:http";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { afterAll, describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import {
  AGENT_KEY_ACTIONS,
  type ApiContext,
  type UserIdentity,
} from "api-server-api";
import { composeApiServerApp } from "../../apps/api-server/app.js";
import { AGENT_KEY_REFUSAL } from "../../apps/api-server/admission/auth.js";
import type { ApiServerDeps } from "../../apps/api-server/deps.js";
import { createUpgradeHandler } from "../../apps/api-server/agent-proxies/upgrade.js";
import { createCaseStudiesRoutes } from "../../modules/case-studies/routes.js";
import { createTelemetryRoutes } from "../../modules/telemetry/routes.js";
import { createUsageRoutes } from "../../modules/usage/routes.js";
import { configureLogger } from "../../core/logger.js";

configureLogger({ level: "error", write: () => {} });

/* UNIT_BOUNDARY_DESCRIPTION: stands in for everything the server is built from. Any property is another stand-in, so the server builds; once it is built, calling one throws, so a request that gets past the checks is seen and nothing real runs. A stand-in that is handed the app would be mounting routes this test does not know of, and says so. */
class Reached extends Error {}
const built = { done: false };

function standIn(named: Record<string, unknown> = {}): never {
  const self: unknown = new Proxy(function () {}, {
    get: (_, key) =>
      key in named
        ? named[key as string]
        : key === "then" || typeof key === "symbol"
          ? undefined
          : self,
    apply: (_, __, args: unknown[]) => {
      if (args.some((arg) => arg instanceof Hono))
        throw new Error("something mounts routes that this test does not know");
      if (built.done) throw new Reached("a handler ran");
      return self;
    },
    construct: () => self as object,
  });
  return self as never;
}

const OWNER = "owner-1";
const HOLDS_NOTHING = "key-that-holds-nothing";
const AGENT_KEY = "key-of-an-agent";
const CALLERS: Record<string, UserIdentity> = {
  [HOLDS_NOTHING]: {
    sub: OWNER,
    preferredUsername: OWNER,
    scopes: [],
    agentIds: [],
    keyId: "key-1",
  },
  [AGENT_KEY]: {
    sub: OWNER,
    preferredUsername: OWNER,
    scopes: ["agents:read"],
    agentIds: ["agent-1"],
    keyId: "key-2",
    actingAgent: "agent-1",
    agentActions: AGENT_KEY_ACTIONS,
  },
};

const uiRoot = mkdtempSync(join(tmpdir(), "every-way-in-"));
writeFileSync(join(uiRoot, "index.html"), "<title></title>");

const passThrough = async (_: unknown, next: () => Promise<void>) => next();

const deps = standIn({
  config: standIn({
    uiRoot,
    brand: standIn({ name: "Platform", title: "Platform", short: "platform" }),
    agentSkillPath: fileURLToPath(
      new URL("../../../../../skills/dam/SKILL.md", import.meta.url),
    ),
    uiBaseUrl: "https://platform.test",
    keycloakSlackInstallerRole: "slack-installer",
    keycloakInspectorRole: "inspector",
    recommendedClientCliVersion: "1.0.0",
    namespace: "platform",
  }),
  auth: {
    verify: async (token: string) => {
      const user = CALLERS[token];
      if (!user) throw new Error("unknown token");
      return { user, azp: "", roles: [] };
    },
  },
  surfaceAttribution: { uiClientId: "ui", cliClientId: "cli" },
  environmentGate: { middleware: passThrough, handleUpgrade: () => false },
  shareHostGate: passThrough,
  terms: standIn({ isAccepted: async () => true }),
  isTermsAccepted: async () => true,
  agentsRepo: standIn({ isOwnedBy: async () => false }),
  addresses: standIn({ all: [] }),
  mountTelemetryRoutes: (app: Hono) =>
    app.route(
      "/",
      createTelemetryRoutes({
        reader: standIn(),
        listLiveAgentIds: standIn(),
        listRegisteredAgentIds: standIn(),
      }) as unknown as Hono,
    ),
  mountUsageRoutes: (app: Hono) =>
    app.route(
      "/",
      createUsageRoutes(
        standIn({ inspectorRole: "inspector" }),
      ) as unknown as Hono,
    ),
  mountCaseStudiesRoutes: (app: Hono) =>
    app.route(
      "/",
      createCaseStudiesRoutes({
        inspection: standIn(),
        inspectorRole: "inspector",
      }) as unknown as Hono,
    ),
}) as ApiServerDeps;

const server = composeApiServerApp(deps);
built.done = true;
server.app.onError((_, c) => c.text("a handler ran", 500));

afterAll(async () => {
  built.done = false;
  server.closeRelays();
  await server.trpcWs.close();
});

const SAMPLES: [RegExp, string][] = [
  [/:\w+\{\[0-9a-f\]\{64\}\}/, "a".repeat(64)],
  [/:\w+\{icon-.*?\$\}/, "icon-192.png"],
  [/:\w+/, "x1"],
  [/\*/, "x"],
];

function sampleOf(path: string): string {
  let out = path;
  for (const [pattern, sample] of SAMPLES)
    while (pattern.test(out)) out = out.replace(pattern, sample);
  return out;
}

interface Answer {
  status: number;
  text: string;
}

interface WayIn {
  name: string;
  ask(token?: string): Promise<Answer>;
}

function httpWayIn(route: { method: string; path: string }): WayIn {
  return {
    name: `${route.method} ${route.path}`,
    async ask(token) {
      const res = await server.app.request(sampleOf(route.path), {
        method: route.method === "ALL" ? "GET" : route.method,
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      return { status: res.status, text: await res.text() };
    },
  };
}

function socketWayIn(path: string): WayIn {
  return {
    name: `WS ${path}`,
    async ask(token) {
      const written: string[] = [];
      const duplex = Object.assign(new PassThrough(), {
        setTimeout: () => duplex,
        setNoDelay: () => duplex,
      });
      duplex.on("data", (chunk: Buffer) => written.push(chunk.toString()));
      const req = {
        url: sampleOf(path),
        method: "GET",
        headers: {
          host: "platform.test",
          upgrade: "websocket",
          connection: "Upgrade",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          "sec-websocket-version": "13",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as IncomingMessage;
      await createUpgradeHandler(server.sockets)(req, duplex, Buffer.alloc(0));
      await new Promise((resolve) => setTimeout(resolve, 5));
      const text = written.join("");
      return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? 0), text };
    },
  };
}

const WAYS_IN: WayIn[] = [
  ...[
    ...new Map(
      server.app.routes.map((r) => [`${r.method} ${r.path}`, r] as const),
    ).values(),
  ].map(httpWayIn),
  ...Object.keys(server.sockets).map(socketWayIn),
];

/* UNIT_BOUNDARY_DESCRIPTION: every route and socket that answers a caller with no credential, and why it may. A name that ends in `/**` names every route below that address. */
const NO_CREDENTIAL: Record<string, string> = {
  "ALL /*":
    "the gates and security headers in front of every route; they answer nothing of their own on this address",
  "GET /": "the web app's page, which holds no data until a person signs in",
  "GET /index.html": "the same page under its file name",
  "GET /*":
    "the web app's files, and its page for an address the app routes itself",
  "GET /llms.txt":
    "tells an AI agent that knows only this address how to install the CLI and the skill",
  "GET /.well-known/agent-skills/index.json":
    "the index a skills installer reads to find the platform's skill",
  "GET /.well-known/skills/index.json":
    "the same index under the address older installers ask",
  "GET /.well-known/agent-skills/dam.tar.gz": "the skill as one archive",
  "GET /.well-known/agent-skills/dam/**":
    "the files of the platform's skill, the ones the repository publishes",
  "GET /.well-known/skills/dam/**":
    "the same files under the address older installers ask",
  "GET /api/health": "the liveness probe",
  "GET /api/ready": "the readiness probe",
  "GET /api/version":
    "the server's version and the CLI versions it accepts, read before sign-in",
  "GET /api/auth/config":
    "where to sign in: the issuer and the client ids, read before sign-in",
  "GET /api/terms":
    "the Terms of Use, which a person reads before accepting them",
  "GET /api/brand": "the install's name and colors, for the sign-in page",
  "GET /api/brand/manifest.webmanifest": "the web app's manifest",
  "GET /api/brand/icon.svg": "the install's icon",
  "GET /api/brand/:file{icon-\\d+\\.png$}": "the install's icon in one size",
  "GET /api/public/login-testimonials":
    "the testimonials the sign-in page shows",
  "GET /api/public/login-testimonials/photos/:id{[0-9a-f]{64}}":
    "a testimonial's photo, named by the hash of its bytes",
  "GET /api/public/avatars/:id{[0-9a-f]{64}}":
    "the same stored photos under the address avatars use",
  "GET /api/public/agents/:agentId":
    "what an Agent shows a reader who arrives from a Slack link with no session; an unknown Agent gets the same answer as a hidden one",
  "ALL /api/public/browser-stream/:id/*":
    "the headers of the browser panel's page",
  "GET /api/public/browser-stream/:id/*":
    "the static page of the browser panel; the stream is the socket of the same address, which asks for a credential",
  "GET /api/oauth/client-metadata.json":
    "the platform's OAuth client metadata, which a provider fetches",
  "GET /api/oauth/callback":
    "where a provider sends a person back; the state in the address names a flow a signed-in person started",
  "GET /api/slack/oauth/callback":
    "where the sign-in sends a person back who links a Slack identity; the state names a flow that person started in Slack",
  "POST /api/slack/oauth/link/confirm":
    "where the person who signed in to link a Slack identity confirms or cancels it; the token in the form and a cookie the callback set name that flow in that browser",
  "GET /api/slack/install/callback":
    "where Slack sends an installer back; the state names an install a person with the installer role started",
  "GET /api/telegram/oauth/callback":
    "where the sign-in sends a person back who links a Telegram identity; the state names a flow that person started in Telegram",
  "WS /api/trpc-ws":
    "the socket opens for anyone and answers nothing until its first message carries a credential, which the same door checks",
};

/* UNIT_BOUNDARY_DESCRIPTION: every route and socket that asks for a credential and then answers a caller who holds nothing: no scope, no Agent, no role. */
const HOLDING_NOTHING: Record<string, string> = {
  "GET /api/usage/inspect/status":
    "says only whether the caller holds the inspector role, so the web app hides what would be refused",
  "GET /api/slack/install/status":
    "says only whether the caller may install the Slack app",
};

/* UNIT_BOUNDARY_DESCRIPTION: every procedure that any credential of a person may call, whatever its scopes. `e2e.*` names the test hooks. */
const ANY_CREDENTIAL: Record<string, string> = {
  "e2e.*":
    "test hooks, which answer as if they did not exist unless the install runs end-to-end tests",
  "operator.status": "says only whether the caller is a platform operator",
  "terms.current":
    "the Terms of Use a caller must accept before any other call answers",
  "terms.latestAcceptance": "the caller's own acceptance of the Terms of Use",
  "terms.accept": "the caller accepts the Terms of Use for themselves",
  "usage.entryPointChosen":
    "counts which of the first page's fixed choices a person picked, and returns nothing",
};

function namedIn(list: Record<string, string>, name: string): boolean {
  return Object.keys(list).some((key) =>
    key.endsWith("/**") ? name.startsWith(key.slice(0, -2)) : key === name,
  );
}

async function answering(
  token: string | undefined,
  answered: (answer: Answer) => boolean,
  among: WayIn[] = WAYS_IN,
): Promise<string[]> {
  const names: string[] = [];
  for (const way of among)
    if (answered(await way.ask(token))) names.push(way.name);
  return names;
}

function expectExactly(found: string[], list: Record<string, string>) {
  expect(found.filter((name) => !namedIn(list, name))).toEqual([]);
  const stale = Object.keys(list).filter(
    (key) => !found.some((name) => namedIn({ [key]: "" }, name)),
  );
  expect(stale).toEqual([]);
}

const closed = () => WAYS_IN.filter((way) => !namedIn(NO_CREDENTIAL, way.name));

describe("every way into the API server", () => {
  // TEST_SCENARIO: a caller with no credential asks every route and every socket path. The door answers 401 for each one, except the ones named above; a route added outside the door, or under a public address, fails here until it is named with its reason.
  it("answers a caller with no credential only where the way in is named", async () => {
    expectExactly(
      await answering(undefined, (a) => a.status !== 401),
      NO_CREDENTIAL,
    );
  });

  // TEST_SCENARIO: a key of the owner that holds no scope and reaches no Agent asks every way in that needs a credential. Each one refuses it, with 403 or with the 404 that hides what the caller may not know of, before anything behind the route runs. A route that reads its input or its data first is seen, because the stand-ins throw.
  it("answers a caller who holds nothing only where the way in is named", async () => {
    expectExactly(
      await answering(
        HOLDS_NOTHING,
        (a) => ![401, 403, 404].includes(a.status),
        closed(),
      ),
      HOLDING_NOTHING,
    );
  });

  // TEST_SCENARIO: a key that belongs to an Agent asks every way in that needs a credential. The door lets it through to the API's procedures alone, where each procedure answers by the actions the key holds; every other route and every socket path refuses it.
  it("lets a key that belongs to an agent through to the procedures alone", async () => {
    expect(
      await answering(AGENT_KEY, (a) => a.status !== 403, closed()),
    ).toEqual(["ALL /api/trpc/*"]);
    const upload = WAYS_IN.find(
      (way) => way.name === "PUT /api/agents/:id/files/upload",
    )!;
    expect((await upload.ask(AGENT_KEY)).text).toContain(AGENT_KEY_REFUSAL);
  });

  // TEST_SCENARIO: a request is made to an address built from the route's pattern. Each address must lead to the route it was built for, so an answer above is the answer of that route and not of another.
  it("asks each route at an address that route answers", () => {
    for (const route of server.app.routes) {
      const method = route.method === "ALL" ? "GET" : route.method;
      const [matched] = server.app.router.match(method, sampleOf(route.path));
      expect(
        matched.some(([[, to]]) => to.path === route.path),
        `${route.method} ${route.path}`,
      ).toBe(true);
    }
  });
});

describe("the procedures any credential may call", () => {
  const record = JSON.parse(
    readFileSync(new URL("./procedure-access.json", import.meta.url), "utf-8"),
  ) as Record<string, string>;
  const open = Object.entries(record)
    .filter(([, gate]) => gate.split(";")[0] === "anyone")
    .map(([path]) => path);
  const named = (path: string) => (path.startsWith("e2e.") ? "e2e.*" : path);

  // TEST_SCENARIO: the record of who may call each procedure says which ones no scope is asked for. Each is named above with its reason, so a new procedure that asks for nothing fails here until someone says why it may.
  it("are named, each with its reason", () => {
    expect([...new Set(open.map(named))].sort()).toEqual(
      Object.keys(ANY_CREDENTIAL).sort(),
    );
  });

  // TEST_SCENARIO: an install that runs no end-to-end tests is asked every test hook, with no input. Each answers NOT_FOUND before its input is read, so a hook added without the check is seen.
  it("answer no test hook where no end-to-end tests run", async () => {
    const ctx = {
      user: { sub: OWNER, preferredUsername: OWNER, scopes: [], agentIds: "*" },
      e2eEnabled: false,
    } as unknown as ApiContext;
    markTermsProven(ctx);
    const caller = appRouter.createCaller(ctx).e2e as unknown as Record<
      string,
      (input?: unknown) => Promise<unknown>
    >;
    const hooks = open.filter((path) => path.startsWith("e2e."));
    expect(hooks.length).toBeGreaterThan(10);
    for (const path of hooks) {
      const refusal = await caller[path.slice(4)]!(undefined).catch(
        (e: unknown) => e,
      );
      expect(refusal, path).toBeInstanceOf(TRPCError);
      expect((refusal as TRPCError).code, path).toBe("NOT_FOUND");
    }
  });
});
