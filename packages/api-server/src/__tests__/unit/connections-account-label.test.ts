import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "api-server-api";

import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  ACCOUNT_LABEL_INPUT_KEY,
  accountLabelOf,
} from "../../modules/connections/domain/account-label.js";
import {
  lookupGoogleAccount,
  lookupSlackAccount,
} from "../../modules/connections/infrastructure/account-lookups.js";
import { configureOutboundTransport } from "../../modules/connections/infrastructure/outbound-fetch.js";
import { configureOutboundTargets } from "../../modules/connections/infrastructure/refused-target.js";
import { recordAccountLabel } from "../../modules/connections/services/account-label.js";
import { configureLogger } from "../../core/logger.js";

/**
 * TEST_OVERVIEW: a Connection that acts as a person records whose account it
 * acts as, so the product can name that person on every row that lists it.
 * The label comes from the provider, asked with the Connection's own
 * credential, and is stored as a platform-derived input. A template with no
 * way to ask is left alone, and a lookup that fails leaves the Connection
 * unlabelled instead of failing the connect.
 */

const logLines: string[] = [];
configureLogger({ level: "info", write: (line) => logLines.push(line) });

const templates = createConnectionTemplateRegistry(buildCatalog());

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function connection(templateId: string): Connection {
  return {
    id: `conn-${templateId}`,
    ownerId: "owner-sub",
    templateId,
    name: templateId,
    inputs: {},
    auth: { kind: "none" },
    contributions: [],
  };
}

function fakeRepo() {
  const merged = new Map<string, Record<string, unknown>>();
  return {
    merged,
    repo: {
      adoptDamKey: async () => {},
      mergeInputs: async (id: string, patch: Record<string, unknown>) => {
        merged.set(id, { ...(merged.get(id) ?? {}), ...patch });
      },
    },
  };
}

function slackFetch(opts: { userInfoOk: boolean }) {
  return vi.fn(async (url: string | URL) => {
    const href = String(url);
    if (href.endsWith("/auth.test")) {
      return json({ ok: true, user: "jan", user_id: "U123", team: "Acme" });
    }
    if (href.includes("/users.info")) {
      return opts.userInfoOk
        ? json({ ok: true, user: { profile: { real_name: "Jan Jeliga" } } })
        : json({ ok: false, error: "missing_scope" });
    }
    throw new Error(`unexpected fetch ${href}`);
  });
}

function stubTransport(answer: (url: URL) => Promise<Response>) {
  configureOutboundTargets({
    allowPrivateTargets: false,
    resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
  });
  configureOutboundTransport((target) => answer(target));
}

describe("connection account label", () => {
  beforeEach(() => {
    configureOutboundTransport();
    configureOutboundTargets({ allowPrivateTargets: false });
    logLines.length = 0;
  });
  afterEach(() => {
    configureOutboundTransport();
    configureOutboundTargets({ allowPrivateTargets: false });
  });

  // TEST_SCENARIO: a Slack Account connection names the person and the workspace, because one install can serve several workspaces.
  it("names a Slack account by person and workspace", async () => {
    stubTransport(slackFetch({ userInfoOk: true }));
    expect(await lookupSlackAccount("xoxp-token")).toBe("Jan Jeliga (Acme)");
  });

  // TEST_SCENARIO: when the profile cannot be read, the Slack handle from auth.test still says whose account it is.
  it("falls back to the Slack handle when the profile is unreadable", async () => {
    stubTransport(slackFetch({ userInfoOk: false }));
    expect(await lookupSlackAccount("xoxp-token")).toBe("jan (Acme)");
  });

  // TEST_SCENARIO: a Slack host names the person and the workspace with strings it controls, and the label is stored and shown on every row that lists the Connection, so a hostile label is stripped of control bytes and capped.
  it("strips control bytes and caps a hostile Slack label", async () => {
    const hostile = `\u001b[31m${"n".repeat(5000)}`;
    stubTransport(
      vi.fn(async (url: string | URL) =>
        String(url).endsWith("/auth.test")
          ? json({ ok: true, user: "jan", user_id: "U123", team: hostile })
          : json({ ok: true, user: { profile: { real_name: hostile } } }),
      ),
    );
    expect(await lookupSlackAccount("xoxp-token")).toBe(
      `[31m${"n".repeat(196)}`,
    );
  });

  // TEST_SCENARIO: a Google service connection is named by the account's email from the OpenID userinfo endpoint.
  it("names a Google account by its email", async () => {
    stubTransport(
      vi.fn(async () => json({ email: "jan@example.com", sub: "1" })),
    );
    expect(await lookupGoogleAccount("ya29.token")).toBe("jan@example.com");
  });

  // TEST_SCENARIO: the OpenID userinfo endpoint can answer with a hostile email, and the label is stored and shown, so it is stripped of control bytes and capped like every other provider label.
  it("strips control bytes and caps a hostile Google email", async () => {
    stubTransport(
      vi.fn(async () =>
        json({ email: `\u001b[31m${"e".repeat(5000)}@example.com` }),
      ),
    );
    expect(await lookupGoogleAccount("ya29.token")).toBe(
      `[31m${"e".repeat(196)}`,
    );
  });

  // TEST_SCENARIO: the label lands on the Connection as a platform-derived input and is what the view reads back.
  it("records the label on the connection", async () => {
    stubTransport(slackFetch({ userInfoOk: true }));
    const { repo, merged } = fakeRepo();
    const conn = connection("slack");

    expect(
      await recordAccountLabel(conn, "xoxp-token", { repo, templates }),
    ).toBe(true);

    const inputs = merged.get(conn.id) ?? {};
    expect(inputs[ACCOUNT_LABEL_INPUT_KEY]).toBe("Jan Jeliga (Acme)");
    expect(accountLabelOf({ ...conn, inputs })).toBe("Jan Jeliga (Acme)");
  });

  // TEST_SCENARIO: a template that has no way to ask whose account it is never calls out and stays unlabelled.
  it("leaves a template without a lookup alone", async () => {
    const fetchMock = vi.fn();
    stubTransport(fetchMock);
    const { repo, merged } = fakeRepo();

    expect(
      await recordAccountLabel(connection("custom-header"), "secret", {
        repo,
        templates,
      }),
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(merged.size).toBe(0);
  });

  // TEST_SCENARIO: a provider refusing the lookup costs only the label, so connecting never fails because of it.
  it("swallows a failed lookup", async () => {
    stubTransport(
      vi.fn(async () => json({ ok: false, error: "invalid_auth" })),
    );
    const { repo, merged } = fakeRepo();
    const conn = connection("slack");

    expect(
      await recordAccountLabel(conn, "xoxp-revoked", { repo, templates }),
    ).toBe(false);
    expect(
      accountLabelOf({ ...conn, inputs: merged.get(conn.id) ?? {} }),
    ).toBeUndefined();
  });

  // TEST_SCENARIO: a re-consent may hand the connection someone else's credential, so a lookup that fails then drops the old person's name instead of keeping it.
  it("clears a previous label when the new lookup fails", async () => {
    stubTransport(
      vi.fn(async () => new Response("rate limited", { status: 429 })),
    );
    const { repo, merged } = fakeRepo();
    const conn = connection("slack");
    merged.set(conn.id, { [ACCOUNT_LABEL_INPUT_KEY]: "Alice (Acme)" });

    await recordAccountLabel(conn, "xoxp-bob", { repo, templates });

    expect(
      accountLabelOf({ ...conn, inputs: merged.get(conn.id) ?? {} }),
    ).toBeUndefined();
  });

  // TEST_SCENARIO: malformed JSON, custom status text, or non-code-shaped Slack errors from account lookup endpoints never reach thrown errors or security logs.
  it("keeps provider response text out of account lookup errors and logs", async () => {
    const marker = "ACCT_LOOKUP_MARKER_409";

    stubTransport(
      vi.fn(async () => new Response(`${marker} not json`, { status: 200 })),
    );
    const { repo, merged } = fakeRepo();
    await recordAccountLabel(connection("slack"), "xoxp-tok", {
      repo,
      templates,
    });
    expect(logLines.join("\n")).not.toContain(marker);
    expect(JSON.stringify([...merged.values()])).not.toContain(marker);

    logLines.length = 0;
    stubTransport(
      vi.fn(async () => json({ ok: false, error: `denied: ${marker}` })),
    );
    const slackErr = await lookupSlackAccount("xoxp-tok").catch(
      (e: Error) => e,
    );
    expect(slackErr).toBeInstanceOf(Error);
    expect((slackErr as Error).message).not.toContain(marker);

    stubTransport(
      vi.fn(async () =>
        json({ ok: false, error: "secret_lowercase_slack_code" }),
      ),
    );
    const slackLowerErr = await lookupSlackAccount("xoxp-tok").catch(
      (e: Error) => e,
    );
    expect(slackLowerErr).toBeInstanceOf(Error);
    expect((slackLowerErr as Error).message).toBe(
      "Slack auth.test failed: refused",
    );
    expect((slackLowerErr as Error).message).not.toContain(
      "secret_lowercase_slack_code",
    );

    stubTransport(
      vi.fn(
        async () =>
          new Response("", { status: 500, statusText: `err ${marker}` }),
      ),
    );
    const googleErr = await lookupGoogleAccount("ya29.tok").catch(
      (e: Error) => e,
    );
    expect(googleErr).toBeInstanceOf(Error);
    expect((googleErr as Error).message).toContain("500");
    expect((googleErr as Error).message).not.toContain(marker);

    logLines.length = 0;
    const secretUser = "U_SECRET_QUERY_908";
    stubTransport(
      vi.fn(async (url: string | URL) =>
        String(url).endsWith("/auth.test")
          ? json({ ok: true, user: "jan", user_id: secretUser, team: "Acme" })
          : new Response("oops", { status: 503 }),
      ),
    );
    const { repo: r2 } = fakeRepo();
    await recordAccountLabel(connection("slack"), "xoxp-tok", {
      repo: r2,
      templates,
    });
    expect(logLines.join("\n")).toContain("Slack users.info");
    expect(logLines.join("\n")).not.toContain(secretUser);
    expect(logLines.join("\n")).not.toContain("https://slack.com/api/users");
  });

  // TEST_SCENARIO: a malformed bearer token triggers Node's header-validation TypeError carrying the token itself; the account-lookup adapter translates fetch rejections to a fixed message so the connection.account_lookup security log never carries the token.
  it("keeps a malformed bearer out of the connection.account_lookup security log", async () => {
    const marker = "ACCT_BEARER_SECRET_114";
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const { repo } = fakeRepo();

    await recordAccountLabel(connection("slack"), `xoxp_${marker}\r\nbad`, {
      repo,
      templates,
    });

    const audit = logLines.filter((l) =>
      l.includes("connection.account_lookup"),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toContain("Slack auth.test could not be reached");
    expect(audit[0]).not.toContain(marker);
  });
});
