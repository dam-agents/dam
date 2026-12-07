// TEST_OVERVIEW: a server that answers an authenticated call with a redirect is reported to the user as a move. The new address is the server's own claim, so it is display text and never part of a command; an interactive user is told to run `dam auth login`, a `DAM_TOKEN` user to point the CLI at the new server and set a token for it; any other redirect is refused by its status and its target is never shown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenProvider } from "../modules/auth/index.js";
import { ok, type Result } from "../result.js";
import { classifyTrpcError } from "../modules/shared/trpc/classify.js";
import { serviceErrorDescription } from "../modules/shared/trpc/print.js";
import { createTrpcClient } from "../modules/shared/trpc/trpc-client.js";

const HOST = "http://dam.localhost:4444";

const tokenProvider: TokenProvider = {
  getValidAccessToken: async () => ok("AT-1"),
};

beforeEach(() => {
  vi.stubEnv("DAM_TOKEN", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function printedFor(location: string | null): Promise<string> {
  const trpc = createTrpcClient({
    host: HOST,
    tokenProvider,
    fetch: async () =>
      new Response(null, {
        status: 307,
        headers: location === null ? {} : { location },
      }),
  });

  let failure: Result<unknown, unknown>;
  try {
    await trpc.agents.list.query();
    throw new Error("the call did not fail");
  } catch (e) {
    failure = classifyTrpcError(e);
  }
  if (failure.ok) throw new Error("the call did not fail");
  const described = serviceErrorDescription(
    failure.error as Parameters<typeof serviceErrorDescription>[0],
    HOST,
  );
  return described.stderr;
}

describe("the sentence a moved server produces", () => {
  // TEST_SCENARIO: an interactive user's call is redirected to another origin. The sentence shows the new address as text and names the login to run, without pasting the server's address into it.
  it("shows the new address as text and names the login", async () => {
    const stderr = await printedFor("https://new.example/api/trpc/agents.list");

    expect(stderr).toBe(
      "error: not authenticated: http://dam.localhost:4444 moved to https://new.example/; run `dam auth login` to sign in there\n",
    );
  });

  // TEST_SCENARIO: a user with DAM_TOKEN set has no saved sign-in to renew, and nothing rejected the token. The sentence sends them to the new server's token instead of offering an interactive login, and does not blame the token.
  it("names the new server and a token for it when DAM_TOKEN is set", async () => {
    vi.stubEnv("DAM_TOKEN", "env-token");

    const stderr = await printedFor("https://new.example/api/trpc/agents.list");

    expect(stderr).toBe(
      "error: not authenticated: http://dam.localhost:4444 moved to https://new.example/; point the CLI at the new server and set `DAM_TOKEN` to a token for it\n",
    );
    expect(stderr).not.toContain("DAM_TOKEN was rejected");
  });

  // TEST_SCENARIO: the redirect's Location carries shell metacharacters. It is the server's claim, so the only command in the sentence is the fixed login, and no part of the address is pasted into it.
  it("keeps a hostile address out of any command", async () => {
    const stderr = await printedFor(
      'https://new.example/"$(rm -rf ~)"/`id`/api/trpc/agents.list',
    );

    expect(stderr).toContain("`dam auth login` to sign in there");
    expect(stderr).not.toContain("dam auth login http");
    expect(stderr).not.toMatch(/`dam auth login [^`]/);
  });

  // TEST_SCENARIO: a Location that is not an http(s) address is not a move the CLI can explain, so the call fails by its status and the address it named is not echoed.
  it.each([
    ["a non-http scheme", "ftp://files.example/api/trpc/agents.list"],
    ["a script scheme", "javascript:alert(1)"],
    ["a missing Location", null],
  ])("refuses %s by its status", async (_case, location) => {
    const stderr = await printedFor(location);

    expect(stderr).toBe("error: redirect refused (HTTP 307)\n");
  });
});
