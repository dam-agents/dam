// TEST_OVERVIEW: Integration setup talks to the addresses a person and a provider name. The api-server refuses a loopback, link-local or unspecified target before it opens a connection, and it answers a redirect with an error instead of a second request, so the setup reaches the address it names and no other.
import { afterEach, describe, expect, it, vi } from "vitest";
import { probeClusterCa } from "../../modules/connections/infrastructure/cluster-ca-probe.js";
import {
  discoverMcpAuth,
  registerOAuthClient,
} from "../../modules/connections/infrastructure/mcp-discovery.js";
import { outboundFetch } from "../../modules/connections/infrastructure/outbound-fetch.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(answer: (url: string) => Response) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    const target = String(url);
    asked.push(target);
    return answer(target);
  });
  return asked;
}

const ok = () => new Response("{}", { status: 200 });
const redirect = (location: string) =>
  new Response(null, { status: 307, headers: { location } });

describe("an address integration setup may not reach", () => {
  // TEST_SCENARIO: the address is the api-server's own loopback, so nothing is sent to it.
  it.each([
    "http://127.0.0.1:3000/mcp",
    "http://[::1]:3000/mcp",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0:8080/mcp",
  ])("is never fetched: %s", async (url) => {
    const asked = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(
      /loopback|link-local|unspecified/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: a name can be answered with a loopback address, so the name is resolved before anything is sent.
  it("is never fetched when a name answers with a loopback address", async () => {
    const asked = stubFetch(ok);

    await expect(outboundFetch("http://localhost:3000/mcp")).rejects.toThrow(
      /loopback/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the address a provider names in its own metadata is read the same way, so discovery gives up instead of fetching it.
  it("stops MCP discovery at the first address", async () => {
    const asked = stubFetch(ok);

    expect(
      await discoverMcpAuth(new URL("http://169.254.169.254/latest")),
    ).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("a redirect in integration setup", () => {
  // TEST_SCENARIO: an endpoint answers with a redirect; the address it names is never called and the setup reports the redirect.
  it("is answered with an error, not with a second request", async () => {
    const asked = stubFetch(() => redirect("http://203.0.113.9/mcp"));

    await expect(outboundFetch("http://mcp.example.com/mcp")).rejects.toThrow(
      /redirect/,
    );
    expect(asked).toEqual(["http://mcp.example.com/mcp"]);
  });

  // TEST_SCENARIO: a client registration endpoint answers with a redirect, so no client is registered anywhere.
  it("leaves a client registration unanswered", async () => {
    const asked = stubFetch(() => redirect("https://elsewhere.example/reg"));

    await expect(
      registerOAuthClient({
        registrationEndpoint: "https://auth.example.com/register",
        clientName: "platform",
        redirectUris: ["https://app.example/callback"],
      }),
    ).rejects.toThrow(/redirect/);
    expect(asked).toEqual(["https://auth.example.com/register"]);
  });
});

describe("a refusal from an endpoint", () => {
  // TEST_SCENARIO: the registration endpoint refuses and writes a token in its text; the setup reports the status only.
  it("keeps the endpoint's own text out of the error", async () => {
    stubFetch(() => new Response("client_secret=secret-cs", { status: 400 }));

    const failure = await registerOAuthClient({
      registrationEndpoint: "https://auth.example.com/register",
      clientName: "platform",
      redirectUris: ["https://app.example/callback"],
    }).catch((err: Error) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("400");
    expect((failure as Error).message).not.toContain("secret-cs");
  });
});

describe("the cluster certificate probe", () => {
  // TEST_SCENARIO: the cluster address is the api-server's own loopback, so the probe reports it without opening a socket.
  it("reports a loopback address without connecting", async () => {
    expect(await probeClusterCa("127.0.0.1:6443")).toEqual({
      reachable: false,
      trusted: false,
      error: expect.stringContaining("loopback"),
    });
    expect(await probeClusterCa("localhost:6443")).toEqual({
      reachable: false,
      trusted: false,
      error: expect.stringContaining("loopback"),
    });
  });
});

describe("an address integration setup may reach", () => {
  // TEST_SCENARIO: a public address is fetched once and its answer is returned as it is.
  it("is fetched and its answer returned", async () => {
    const asked = stubFetch(ok);

    const res = await outboundFetch("https://mcp.example.com/mcp");

    expect(res.status).toBe(200);
    expect(asked).toEqual(["https://mcp.example.com/mcp"]);
  });
});
