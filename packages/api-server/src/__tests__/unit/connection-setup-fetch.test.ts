// TEST_OVERVIEW: Integration setup talks to the addresses a person and a provider name. The api-server refuses a loopback, link-local or no-host target, and a name it cannot read, before it opens a connection, and it answers a redirect with an error instead of a second request, so the setup reaches the address it names and no other. A private address is reached, because an install may put a service inside its own network.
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

function stubFetch(answer: (url: string, init?: RequestInit) => Response) {
  const asked: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  vi.stubGlobal(
    "fetch",
    async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      asked.push(target);
      inits.push(init);
      return answer(target, init);
    },
  );
  return { asked, inits };
}

const ok = () => new Response("{}", { status: 200 });
const redirect = (location: string) =>
  new Response(null, { status: 307, headers: { location } });

describe("an address integration setup may not reach", () => {
  // TEST_SCENARIO: the address is the api-server's own loopback, its link-local space, or a range that names no host, so nothing is sent to it.
  it.each([
    "http://127.0.0.1:3000/mcp",
    "http://[::1]:3000/mcp",
    "http://[::ffff:169.254.169.254]/latest/meta-data",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0:8080/mcp",
  ])("is never fetched: %s", async (url) => {
    const { asked } = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(
      /loopback|link-local|names no host/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: a name can be answered with a loopback address, so the name is resolved before anything is sent.
  it("is never fetched when a name answers with a loopback address", async () => {
    const { asked } = stubFetch(ok);

    await expect(outboundFetch("http://localhost:3000/mcp")).rejects.toThrow(
      /loopback/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the authorization server a resource's metadata names is read the same way, so discovery gives up instead of fetching the address it names.
  it("stops MCP discovery at the address a provider names", async () => {
    const { asked } = stubFetch((url) =>
      url === "https://203.0.113.9/.well-known/oauth-protected-resource/mcp"
        ? new Response(
            JSON.stringify({
              resource: "https://203.0.113.9/mcp",
              authorization_servers: ["http://169.254.169.254/token"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          )
        : new Response("not found", { status: 404 }),
    );

    expect(
      await discoverMcpAuth(new URL("https://203.0.113.9/mcp")),
    ).toBeNull();
    expect(
      asked.filter((url) => url.startsWith("http://169.254.169.254")),
    ).toEqual([]);
  });

  // TEST_SCENARIO: the address a person types for a cluster is read the same way, so the probe reports it without opening a socket.
  it("stops the cluster certificate probe at the address a person types", async () => {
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

describe("a redirect in integration setup", () => {
  // TEST_SCENARIO: an endpoint answers with a redirect; the request is made in the mode that keeps the answer, the address it names is never called, and the setup reports the redirect.
  it("is answered with an error, not with a second request", async () => {
    const { asked, inits } = stubFetch(() =>
      redirect("http://203.0.113.9/mcp"),
    );

    await expect(outboundFetch("http://203.0.113.9/mcp")).rejects.toThrow(
      /redirect/,
    );
    expect(inits[0]?.redirect).toBe("manual");
    expect(asked).toEqual(["http://203.0.113.9/mcp"]);
  });

  // TEST_SCENARIO: a client registration endpoint answers with a redirect, so no client is registered anywhere.
  it("leaves a client registration unanswered", async () => {
    const { asked } = stubFetch(() => redirect("https://203.0.113.11/reg"));

    await expect(
      registerOAuthClient({
        registrationEndpoint: "https://203.0.113.10/register",
        clientName: "platform",
        redirectUris: ["https://app.example/callback"],
      }),
    ).rejects.toThrow(/redirect/);
    expect(asked).toEqual(["https://203.0.113.10/register"]);
  });
});

describe("a refusal from an endpoint", () => {
  // TEST_SCENARIO: the registration endpoint refuses and writes a token in its text; the setup reports the status only.
  it("keeps the endpoint's own text out of the error", async () => {
    stubFetch(() => new Response("client_secret=secret-cs", { status: 400 }));

    const failure = await registerOAuthClient({
      registrationEndpoint: "https://203.0.113.10/register",
      clientName: "platform",
      redirectUris: ["https://app.example/callback"],
    }).catch((err: Error) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("400");
    expect((failure as Error).message).not.toContain("secret-cs");
  });

  // TEST_SCENARIO: the registration endpoint answers 200 with text that is not a document; the setup reports no client_id and does not repeat the text.
  it("keeps the endpoint's own text out of a malformed answer", async () => {
    stubFetch(() => new Response("secret-cs is not JSON", { status: 200 }));

    const failure = await registerOAuthClient({
      registrationEndpoint: "https://203.0.113.10/register",
      clientName: "platform",
      redirectUris: ["https://app.example/callback"],
    }).catch((err: Error) => err);

    expect((failure as Error).message).toContain("client_id");
    expect((failure as Error).message).not.toContain("secret-cs");
  });
});

describe("an address integration setup may reach", () => {
  // TEST_SCENARIO: a public address is fetched once and its answer is returned as it is.
  it("is fetched and its answer returned", async () => {
    const { asked } = stubFetch(ok);

    const res = await outboundFetch("https://203.0.113.9/mcp");

    expect(res.status).toBe(200);
    expect(asked).toEqual(["https://203.0.113.9/mcp"]);
  });

  // TEST_SCENARIO: an install may put its service inside its own network, so a private address is fetched.
  it("includes a private address, which an install may use", async () => {
    const { asked } = stubFetch(ok);

    expect((await outboundFetch("http://10.0.0.5:8080/mcp")).status).toBe(200);
    expect(asked).toEqual(["http://10.0.0.5:8080/mcp"]);
  });
});
