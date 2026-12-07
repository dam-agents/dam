import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { ApiVariables } from "../../apps/api-server/deps.js";
import { createInspectableTtlStore } from "../helpers/ttl-store.js";
import {
  createSlackInstallRoutes,
  SLACK_INSTALL_BOT_SCOPES,
  type SlackInstallPending,
} from "../../modules/channels/infrastructure/slack-install-routes.js";
import type {
  SlackInstallRecord,
  SlackInstallService,
} from "../../modules/channels/services/slack-install-service.js";
import { configureLogger } from "../../core/logger.js";

/**
 * TEST_OVERVIEW: The install handshake, which is the one part of connecting a
 * Slack workspace that no other test reaches — the e2e suite registers a
 * workspace directly, because only Slack can drive a real consent screen. It
 * is also the part a person runs once, by hand, with a workspace admin
 * waiting, so a wrong branch here surfaces as a stranger's failed consent
 * rather than a failing build.
 *
 * What the route has to hold: only an operator may start an install, the
 * state that comes back must be one this platform issued and may be spent
 * only once, and a workspace is recorded only when Slack actually mints a
 * token for it.
 */

const logLines: string[] = [];
const MARKER = "provider-marker";
const LEADING_MARKER = "leak-me";

configureLogger({ level: "error", write: (line) => logLines.push(line) });

const INSTALLER_ROLE = "platform-slack-installer";
const OPERATOR = "kc|operator-1";
const CALLBACK = "https://platform.example/api/slack/install/callback";

function harness(opts?: { roles?: string[]; enterpriseId?: string }) {
  const { store: pendingInstalls, map: pending } =
    createInspectableTtlStore<SlackInstallPending>();
  const recorded: { teamId: string; installedBy: string | null }[] = [];
  const rotations: SlackInstallRecord["rotation"][] = [];
  const installs = {
    record: async (install: SlackInstallRecord) => {
      recorded.push({
        teamId: install.teamId,
        installedBy: install.installedBy,
      });
      rotations.push(install.rotation);
      return "platform-secret-slack-install-abc";
    },
  } as unknown as SlackInstallService;

  const routes = new Hono<{ Variables: ApiVariables }>()
    .use("*", async (c, next) => {
      c.set("roles", opts?.roles ?? [INSTALLER_ROLE]);
      c.set("user", {
        sub: OPERATOR,
        preferredUsername: "operator",
        scopes: [],
        agentIds: "*",
      });
      await next();
    })
    .route(
      "/api/slack",
      createSlackInstallRoutes({
        pendingInstalls,
        installs,
        installerRole: INSTALLER_ROLE,
        brandName: "DAM",
        oauth: {
          clientId: "client-1",
          clientSecret: "secret-1",
          callbackUrl: CALLBACK,
          scopes: SLACK_INSTALL_BOT_SCOPES,
          enterpriseId: opts?.enterpriseId ?? "",
        },
      }),
    );

  return { routes, pending, recorded, rotations };
}

function slackReplies(
  body: unknown,
  revoke: unknown = { ok: true, revoked: true },
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string) =>
        new Response(
          JSON.stringify(url.includes("auth.revoke") ? revoke : body),
        ),
    ),
  );
}

describe("slack install routes", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    logLines.length = 0;
  });

  /**
   * TEST_SCENARIO: Connecting a workspace is install-wide, not something one
   * agent's owner decides, so a signed-in user without the operator role is
   * refused before any state is minted.
   */
  it("refuses to start an install without the installer role", async () => {
    const h = harness({ roles: ["some-other-role"] });

    const res = await h.routes.request("/api/slack/install/start");

    expect(res.status).toBe(403);
    expect(h.pending.size).toBe(0);
  });

  /**
   * TEST_SCENARIO: The UI asks whether to show the install surface at all.
   * Unlike the start route this answers rather than refuses — a 403 carries no
   * information a UI can render — so a non-installer must get a plain `false`
   * and an installer a plain `true`.
   */
  it("tells the UI who may install, without refusing either of them", async () => {
    const asInstaller = await harness().routes.request(
      "/api/slack/install/status",
    );
    const asStranger = await harness({
      roles: ["some-other-role"],
    }).routes.request("/api/slack/install/status");

    expect(asInstaller.status).toBe(200);
    expect(await asInstaller.json()).toEqual({ canInstall: true });
    expect(asStranger.status).toBe(200);
    expect(await asStranger.json()).toEqual({ canInstall: false });
  });

  /**
   * TEST_SCENARIO: An operator gets the consent URL as a value rather than a
   * redirect — a browser navigation carries no bearer token, so a gated
   * redirect could never be followed. The state travels with it and is
   * remembered against the operator who asked.
   */
  it("hands an operator a consent URL and remembers who started it", async () => {
    const h = harness();

    const res = await h.routes.request("/api/slack/install/start");
    expect(res.status).toBe(200);

    const { url } = (await res.json()) as { url: string };
    const authorize = new URL(url);
    expect(authorize.origin + authorize.pathname).toBe(
      "https://slack.com/oauth/v2/authorize",
    );
    expect(authorize.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(authorize.searchParams.get("scope")).toContain("assistant:write");

    const state = authorize.searchParams.get("state")!;
    expect(h.pending.get(state)?.startedBy).toBe(OPERATOR);
  });

  /**
   * TEST_SCENARIO: A consent redirect this platform never issued. Slack's own
   * app page sends one with no state at all, which is what the original
   * failure looked like; either way nothing is exchanged and no workspace is
   * recorded.
   */
  it("refuses a callback with no state, and one this platform never issued", async () => {
    const h = harness();

    expect(
      (await h.routes.request("/api/slack/install/callback?code=x")).status,
    ).toBe(400);
    expect(
      (
        await h.routes.request(
          "/api/slack/install/callback?code=x&state=not-ours",
        )
      ).status,
    ).toBe(400);
    expect(h.recorded).toEqual([]);
  });

  /**
   * TEST_SCENARIO: A state is spent once. Replaying a captured callback must
   * not connect the workspace a second time under someone else's hand.
   */
  it("spends a state only once", async () => {
    const h = harness();
    slackReplies({
      ok: true,
      access_token: "xoxb-new",
      team: { id: "TNEW", name: "New" },
    });
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const first = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );
    const replay = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(first.status).toBe(200);
    expect(replay.status).toBe(400);
    expect(h.recorded).toEqual([{ teamId: "TNEW", installedBy: OPERATOR }]);
  });

  /**
   * TEST_SCENARIO: With token rotation on, Slack mints an expiring token and a
   * refresh token. The refresh token is recorded beside it — without it the
   * workspace goes dark when the token expires twelve hours later.
   */
  it("records the refresh token of a rotating install", async () => {
    const h = harness();
    slackReplies({
      ok: true,
      access_token: "xoxe.xoxb-new",
      refresh_token: "xoxe-1-refresh",
      expires_in: 43200,
      team: { id: "TNEW", name: "New" },
    });
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const before = Date.now();
    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(200);
    expect(h.rotations).toHaveLength(1);
    expect(h.rotations[0]?.refreshToken).toBe("xoxe-1-refresh");
    expect(h.rotations[0]?.expiresAt).toBeGreaterThanOrEqual(
      before + 43200 * 1000,
    );
  });

  /**
   * TEST_SCENARIO: Slack refuses the exchange — a reused code, or a client
   * secret that does not match. Nothing is recorded, so a workspace never
   * exists with a token that was never minted.
   */
  it("records nothing when Slack refuses the exchange", async () => {
    const h = harness();
    slackReplies({ ok: false, error: "invalid_code" });
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(400);
    expect(h.recorded).toEqual([]);
  });

  /**
   * TEST_SCENARIO: An install configured for one Slack organization is offered
   * a workspace from outside it. Several reads downstream hold that a
   * conversation id and a user id each name one thing, which is true only
   * inside one organization, so the workspace is refused where the credential
   * would be accepted rather than left for those reads to get wrong.
   */
  it("refuses a workspace outside the organization it is configured for", async () => {
    const h = harness({ enterpriseId: "E-OURS" });
    slackReplies({
      ok: true,
      access_token: "xoxb-outsider",
      team: { id: "TOUTSIDE", name: "Someone else" },
      enterprise: { id: "E-THEIRS" },
    });
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(403);
    expect(h.recorded).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The same workspace, on an install that names no
   * organization — the only thing a standalone Slack app can do, since Slack
   * reports no organization for one. The check has to be off rather than
   * refusing everything.
   */
  it("accepts any workspace when no organization is configured", async () => {
    const h = harness();
    slackReplies({
      ok: true,
      access_token: "xoxb-standalone",
      team: { id: "TSTANDALONE", name: "Standalone" },
    });
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(200);
    expect(h.recorded).toEqual([
      { teamId: "TSTANDALONE", installedBy: OPERATOR },
    ]);
  });

  /**
   * TEST_SCENARIO: The exchange itself fails — a proxy answering with
   * something that is not JSON. It must read as a refused install rather than
   * escaping the handler as a 500.
   */
  it("treats an unreadable exchange as a refused install", async () => {
    const h = harness();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>502</html>")),
    );
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(400);
    expect(h.recorded).toEqual([]);
  });

  /**
   * TEST_SCENARIO: An out-of-organization install triggers bot token
   * revocation, whose POST carries the bot token in headers and body. When
   * auth.revoke answers with a redirect, revocation must fail instead of
   * forwarding the token to the redirect target.
   */
  it("refuses a redirect on bot token revocation", async () => {
    const forwarded: string[] = [];
    const revokeHits: string[] = [];
    const realFetch = globalThis.fetch;
    const listen = (
      handle: (
        req: import("node:http").IncomingMessage,
        res: import("node:http").ServerResponse,
      ) => void,
    ) =>
      new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
        const server: Server = createServer((req, res) => {
          req.on("data", () => {});
          req.on("end", () => handle(req, res));
        });
        server.listen(0, "127.0.0.1", () =>
          resolve({
            port: (server.address() as AddressInfo).port,
            close: () => {
              server.closeAllConnections();
              return new Promise<void>((r) => server.close(() => r()));
            },
          }),
        );
      });

    const elsewhere = await listen((req, res) => {
      forwarded.push(req.url ?? "");
      res.end(JSON.stringify({ ok: true, revoked: true }));
    });
    const revoker = await listen((req, res) => {
      revokeHits.push(`${req.method ?? ""} ${req.url ?? ""}`);
      res.writeHead(307, {
        location: `http://127.0.0.1:${elsewhere.port}/revoke`,
      });
      res.end();
    });

    try {
      const h = harness({ enterpriseId: "E-OURS" });
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
        if (url.includes("auth.revoke")) {
          return realFetch(
            `http://127.0.0.1:${revoker.port}/auth.revoke`,
            init,
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              access_token: "xoxb-outsider",
              team: { id: "T-OUTSIDE", name: "Someone else" },
              enterprise: { id: "E-THEIRS" },
            }),
          ),
        );
      });
      const start = await h.routes.request("/api/slack/install/start");
      const { url } = (await start.json()) as { url: string };
      const state = new URL(url).searchParams.get("state")!;

      const res = await h.routes.request(
        `/api/slack/install/callback?code=abc&state=${state}`,
      );

      expect(res.status).toBe(403);
      expect(revokeHits).toEqual(["POST /auth.revoke"]);
      expect(forwarded).toEqual([]);
    } finally {
      await revoker.close();
      await elsewhere.close();
    }
  });

  /**
   * TEST_SCENARIO: Slack refuses the exchange with a value this platform does
   * not know, which is Slack's own text rather than a code anything acts on.
   * The log of the failed install names the outcome, never that value.
   */
  it("keeps a refusal value it does not know out of the log", async () => {
    const h = harness();
    slackReplies({ ok: false, error: MARKER });
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(400);
    expect(logLines.join("\n")).toContain("slack.install.failed");
    expect(logLines.join("\n")).not.toContain(MARKER);
  });

  /**
   * TEST_SCENARIO: the exchange answer is not JSON at all. A parse error quotes
   * the first characters of the answer it could not read, so the marker sits at
   * the front of that answer: the install fails the same way it does for any
   * unreadable answer, and no line repeats those characters.
   */
  it("keeps an unreadable exchange out of the log", async () => {
    const h = harness();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(`${LEADING_MARKER} unreadable`)),
    );
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(400);
    expect(logLines.join("\n")).not.toContain(LEADING_MARKER);
  });

  /**
   * TEST_SCENARIO: a workspace outside the organization is refused and its
   * grant withdrawn, and Slack refuses the withdrawal with a value of its own.
   * The denial is logged with the withdrawal's outcome, never that value, and
   * never the workspace the handshake named in it.
   */
  it("keeps a refusal value out of the withdrawn-grant log", async () => {
    const h = harness({ enterpriseId: "E-OURS" });
    slackReplies(
      {
        ok: true,
        access_token: "xoxb-outsider",
        team: { id: "TOUTSIDE", name: "Someone else" },
        enterprise: { id: "E-THEIRS" },
      },
      { ok: false, error: MARKER },
    );
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(403);
    expect(logLines.join("\n")).toContain("slack.install.denied");
    expect(logLines.join("\n")).not.toContain(MARKER);
    expect(logLines.join("\n")).not.toContain("TOUTSIDE");
  });

  /**
   * TEST_SCENARIO: the withdrawal of the refused grant cannot be read at all,
   * so nothing says whether it happened. The denial still records the outcome
   * as a fixed value, and the text of that answer reaches no line.
   */
  it("records an unreadable revocation as its own outcome", async () => {
    const h = harness({ enterpriseId: "E-OURS" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("auth.revoke")
          ? new Response(`${LEADING_MARKER} not an answer`)
          : new Response(
              JSON.stringify({
                ok: true,
                access_token: "xoxb-outsider",
                team: { id: "TOUTSIDE", name: "Someone else" },
                enterprise: { id: "E-THEIRS" },
              }),
            ),
      ),
    );
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(403);
    expect(logLines.join("\n")).toContain('"revokeError":"revoke-failed"');
    expect(logLines.join("\n")).not.toContain(LEADING_MARKER);
  });

  /**
   * TEST_SCENARIO: the handshake answers with a workspace id Slack never mints.
   * Every later read keys a workspace by that id, so an answer that names none
   * is a refused install, and nothing is recorded under it.
   */
  it("refuses a handshake that names no workspace", async () => {
    const h = harness();
    slackReplies({
      ok: true,
      access_token: "xoxb-mystery",
      team: { id: MARKER, name: "Mystery" },
    });
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(400);
    expect(h.recorded).toEqual([]);
    expect(logLines.join("\n")).not.toContain(MARKER);
  });

  /**
   * TEST_SCENARIO: the handshake mints a token for a workspace outside the
   * organization, and its workspace id is in no shape Slack mints. The grant is
   * withdrawn once before the id is refused, so a token this platform will not
   * record never stays alive at Slack.
   */
  it("withdraws an outside organization's grant before refusing its workspace", async () => {
    const h = harness({ enterpriseId: "E-OURS" });
    const revoked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string, init?: { headers?: Record<string, string> }) => {
          if (url.includes("auth.revoke")) {
            revoked.push(init?.headers?.authorization ?? "");
            return new Response(JSON.stringify({ ok: true, revoked: true }));
          }
          return new Response(
            JSON.stringify({
              ok: true,
              access_token: "xoxb-outsider",
              team: { id: MARKER, name: "Someone else" },
              enterprise: { id: "E-THEIRS" },
            }),
          );
        },
      ),
    );
    const start = await h.routes.request("/api/slack/install/start");
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const res = await h.routes.request(
      `/api/slack/install/callback?code=abc&state=${state}`,
    );

    expect(res.status).toBe(403);
    expect(revoked).toEqual(["Bearer xoxb-outsider"]);
    expect(h.recorded).toEqual([]);
  });

  /**
   * TEST_SCENARIO: the consent screen comes back refused. The page says so in
   * this platform's words, so the value Slack wrote reaches nobody.
   */
  it("answers a refused consent in its own words", async () => {
    const h = harness();

    const cancelled = await h.routes.request(
      "/api/slack/install/callback?error=access_denied&state=unknown",
    );
    const unusual = await h.routes.request(
      `/api/slack/install/callback?error=${MARKER}&state=unknown`,
    );

    expect(cancelled.status).toBe(400);
    expect(await cancelled.text()).toContain("The install was cancelled");
    expect(unusual.status).toBe(400);
    const page = await unusual.text();
    expect(page).not.toContain(MARKER);
    expect(page).toContain("Slack refused the install");
    expect(h.pending.size).toBe(0);
  });
});
