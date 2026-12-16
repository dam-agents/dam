// TEST_OVERVIEW: the Session token the api-server signs for one Agent and one of its Session references, which a Connection's MCP entry of that Session carries when the gateway reads its requests. It is a compact JWT signed with HMAC-SHA256 under the install's key, with the Agent, the reference and its issue time. It verifies to its Agent and reference only as it was signed: a token altered in any part, signed with another key or with no signature, malformed, empty, or lacking a claim verifies to nothing. Which Agent may use it is the gate's check, so a token of another Agent verifies to that other Agent. The runtime asks for it on the Agent's own harness tRPC route, which signs it for the Agent the route names, whatever Agent the request claims.
import type { KbPublishGate } from "api-server-api";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mountRuntimeTrpc } from "../../apps/harness-api-server/runtime-trpc.js";
import { LABEL_OWNER } from "../../modules/agents/infrastructure/labels.js";
import { createSessionTokens } from "../../modules/tool-policy/domain/session-token.js";

const KEY = "the install's session token key";
const tokens = createSessionTokens(KEY);

const part = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const decoded = (segment: string) =>
  JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;

describe("the Session token", () => {
  // TEST_SCENARIO: a token the api-server signed names the Agent and the reference it was signed for, as a three-part HS256 JWT with its issue time.
  it("verifies to the Agent and reference it was signed for", async () => {
    const token = await tokens.issue("agent-1", "ref-alice");
    const [header, payload, signature] = token.split(".");
    expect(signature).toMatch(/^[\w-]{43}$/);
    expect(decoded(header!)).toEqual({ alg: "HS256", typ: "JWT" });
    expect(decoded(payload!)).toMatchObject({
      agent: "agent-1",
      ref: "ref-alice",
      iat: expect.any(Number),
    });
    expect(await tokens.verify(token)).toEqual({
      agentId: "agent-1",
      ref: "ref-alice",
    });
  });

  // TEST_SCENARIO: someone who holds Alice's token swaps its reference for Bob's, or its Agent for another, keeping the signature; neither verifies, and neither does a token whose signature was changed.
  it("verifies nothing for an altered token", async () => {
    const [header, payload, signature] = (
      await tokens.issue("agent-1", "ref-alice")
    ).split(".");
    const claims = decoded(payload!);
    const toBob = part({ ...claims, ref: "ref-bob" });
    const toAgent2 = part({ ...claims, agent: "agent-2" });
    const flipped = `${signature!.slice(0, -2)}${signature!.endsWith("AA") ? "BB" : "AA"}`;
    expect(await tokens.verify(`${header}.${toBob}.${signature}`)).toBeNull();
    expect(
      await tokens.verify(`${header}.${toAgent2}.${signature}`),
    ).toBeNull();
    expect(await tokens.verify(`${header}.${payload}.${flipped}`)).toBeNull();
  });

  // TEST_SCENARIO: a token signed with another key, as another install or anyone without this install's key would make, does not verify; nor does one that names no algorithm and carries no signature.
  it("verifies nothing signed with another key or with none", async () => {
    const other = await createSessionTokens("another key").issue(
      "agent-1",
      "ref-alice",
    );
    expect(await tokens.verify(other)).toBeNull();
    const unsigned = `${part({ alg: "none", typ: "JWT" })}.${part({ agent: "agent-1", ref: "ref-alice", iat: 1 })}.`;
    expect(await tokens.verify(unsigned)).toBeNull();
  });

  // TEST_SCENARIO: the api-server signed the token for another Agent's Session; it verifies to that Agent, which the gate compares with the calling Agent.
  it("verifies another Agent's token to that Agent", async () => {
    expect(
      await tokens.verify(await tokens.issue("agent-2", "ref-alice")),
    ).toEqual({ agentId: "agent-2", ref: "ref-alice" });
  });

  // TEST_SCENARIO: an empty token, a plain Session reference in its place, a string that is not a JWT, and a well-signed JWT that lacks the Agent, the reference or the issue time all verify to nothing.
  it("verifies nothing for a missing, malformed or incomplete token", async () => {
    const { SignJWT } = await import("jose");
    const key = new TextEncoder().encode(KEY);
    const signed = (claims: Record<string, unknown>, iat = true) => {
      const jwt = new SignJWT(claims).setProtectedHeader({ alg: "HS256" });
      return (iat ? jwt.setIssuedAt() : jwt).sign(key);
    };
    for (const token of [
      "",
      "ref-alice",
      "a.b.c",
      "not a token at all",
      await signed({ ref: "ref-alice" }),
      await signed({ agent: "agent-1" }),
      await signed({ agent: "agent-1", ref: "ref-alice" }, false),
      await signed({ agent: 7, ref: "ref-alice" }),
    ])
      expect(await tokens.verify(token)).toBeNull();
  });

  // TEST_SCENARIO: an install with no key cannot sign or check tokens, so the api-server refuses to start with one rather than accept every token.
  it("refuses an empty key", () => {
    expect(() => createSessionTokens("")).toThrow();
  });

  // TEST_SCENARIO: the runtime of agent-1 asks its own route for the token of a Session reference; the token names agent-1, the Agent the route names, even when the request body claims another, and a blank reference is refused.
  it("is signed on the Agent's own route for that Agent", async () => {
    const app = new Hono();
    mountRuntimeTrpc(app, {
      readAgent: async () => ({
        metadata: { labels: { [LABEL_OWNER]: "owner" } },
      }),
      hello: {} as never,
      sessionTokens: tokens,
      spendCalls: {} as never,
      sessionDirectory: {} as never,
      kbPublish: {} as KbPublishGate,
      toolApprovalsFor: () => ({}) as never,
    });
    const issue = (body: unknown) =>
      app.request("http://h/api/agents/agent-1/trpc/sessionTokens.v1.issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const answer = await issue({ ref: "ref-alice", agentId: "agent-2" });
    expect(answer.status).toBe(200);
    const { result } = (await answer.json()) as {
      result: { data: { token: string } };
    };
    expect(await tokens.verify(result.data.token)).toEqual({
      agentId: "agent-1",
      ref: "ref-alice",
    });
    expect((await issue({ ref: " " })).status).toBe(400);
  });
});
