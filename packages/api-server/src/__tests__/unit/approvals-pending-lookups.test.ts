// TEST_OVERVIEW: the four newest-pending approval lookups share one Drizzle select and row decoder while preserving their distinct matching and expiry rules: network and web-search lookups omit expiry, while MCP tool-call and Slack-post lookups require an unexpired row.
import { describe, expect, it } from "vitest";
import { createDb, pendingApprovals, type Db } from "db";
import { createApprovalsRepository } from "../../modules/approvals/infrastructure/approvals-repository.js";

function captureNewestPending(
  returnedRow?: typeof pendingApprovals.$inferSelect,
) {
  const probe = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  let whereCond: unknown;
  let orderByArg: unknown;
  let limitArg: number | undefined;
  const chain = {
    from: () => chain,
    where: (cond: unknown) => {
      whereCond = cond;
      return chain;
    },
    orderBy: (order: unknown) => {
      orderByArg = order;
      return chain;
    },
    limit: (n: number) => {
      limitArg = n;
      return Promise.resolve(returnedRow ? [returnedRow] : []);
    },
  };
  const db = { select: () => chain } as unknown as Db;
  return {
    repo: createApprovalsRepository(db),
    render() {
      const q = probe.db
        .select()
        .from(pendingApprovals)
        .where(whereCond as never)
        .orderBy(orderByArg as never)
        .limit(limitArg!)
        .toSQL();
      void probe.sql.end({ timeout: 0 });
      return q;
    },
  };
}

describe("approvals repository newest-pending lookups", () => {
  // TEST_SCENARIO: a network approval lookup matches host, port (with IS NOT DISTINCT FROM so null/omitted ports compare equal), method and path, omits expiry, and decodes Drizzle Dates directly.
  it("builds the ext_authz lookup without an expiry filter and preserves IS NOT DISTINCT FROM for port", async () => {
    const now = new Date("2026-04-01T12:00:00.000Z");
    const later = new Date("2026-04-01T12:05:00.000Z");
    const { repo, render } = captureNewestPending({
      id: "ap-1",
      type: "ext_authz",
      agentId: "agent-1",
      ownerSub: "owner-1",
      sessionId: "sess-1",
      payload: { host: "api.example.com", method: "GET", path: "/v1" },
      createdAt: now,
      expiresAt: later,
      resolvedAt: null,
      verdict: null,
      decidedBy: null,
      status: "pending",
      deliveredAt: null,
      ownerRoute: "turn",
    });

    const row = await repo.findActivePendingExtAuthz({
      agentId: "agent-1",
      host: "api.example.com",
      port: undefined,
      method: "GET",
      path: "/v1",
      parentAgentId: null,
    });
    const { sql, params } = render();

    expect(row).toMatchObject({
      id: "ap-1",
      type: "ext_authz",
      createdAt: now,
      expiresAt: later,
      ownerRoute: "turn",
    });
    expect(sql).toContain("IS NOT DISTINCT FROM");
    expect(sql).not.toContain('"expires_at" > now()');
    expect(sql).toContain(
      'order by "pending_approvals"."created_at" desc limit',
    );
    expect(params).toContain(null);
  });

  // TEST_SCENARIO: web-search lookup omits expiry just like network lookup.
  it("omits expiry on web-search lookup", async () => {
    const { repo, render } = captureNewestPending();

    await repo.findActivePendingWebSearch({
      agentId: "agent-1",
      key: "k1",
      parentAgentId: "builder",
    });
    const { sql, params } = render();

    expect(sql).not.toContain('"expires_at" > now()');
    expect(params).toEqual([
      "agent-1",
      "pending",
      "web_search",
      "k1",
      "builder",
      1,
    ]);
  });

  // TEST_SCENARIO: MCP tool-call and Slack-post lookups keep the expiry predicate so an expired hold is never rejoined.
  it("keeps the expiry filter on MCP tool-call and Slack-post lookups", async () => {
    const mcp = captureNewestPending();
    await mcp.repo.findActivePendingMcpToolCall({
      agentId: "agent-1",
      key: "tool-key",
    });
    const mcpSql = mcp.render();
    expect(mcpSql.sql).toContain('"expires_at" > now()');
    expect(mcpSql.params).toEqual([
      "agent-1",
      "pending",
      "mcp_tool_call",
      "tool-key",
      1,
    ]);

    const slack = captureNewestPending();
    await slack.repo.findActivePendingSlackPost({
      agentId: "agent-1",
      key: "slack-key",
    });
    const slackSql = slack.render();
    expect(slackSql.sql).toContain('"expires_at" > now()');
    expect(slackSql.params).toEqual([
      "agent-1",
      "pending",
      "slack_post",
      "slack-key",
      1,
    ]);
  });
});
