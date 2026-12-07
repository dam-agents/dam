// TEST_OVERVIEW: Integration setup talks to the addresses a person and a provider name. By default the api-server refuses a loopback, link-local, no-host, private or cluster address before it opens a connection, and a name it could not read in time, and it answers a redirect with an error instead of a second request, so the setup reaches the address it names and no other. The install's switch allows the private and cluster half for an install whose service sits in its own network.
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { probeClusterCa } from "../../modules/connections/infrastructure/cluster-ca-probe.js";
import {
  discoverMcpAuth,
  registerOAuthClient,
} from "../../modules/connections/infrastructure/mcp-discovery.js";
import {
  configureOutboundTransport,
  outboundFetch,
} from "../../modules/connections/infrastructure/outbound-fetch.js";
import {
  configureOutboundTargets,
  connectLookup,
  RefusedTarget,
} from "../../modules/connections/infrastructure/refused-target.js";
import { createCredentialProbe } from "../../modules/connections/infrastructure/credential-probe.js";
import { createOAuthEngine } from "../../modules/connections/infrastructure/oauth-engine.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";

const outsideTransport = vi.fn(() => {
  throw new Error("the setup fetched outside its transport");
});

beforeEach(() => {
  outsideTransport.mockClear();
  vi.stubGlobal("fetch", outsideTransport);
});

afterEach(() => {
  expect(outsideTransport).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  configureOutboundTransport();
  configureOutboundTargets({ allowPrivateTargets: false });
});

function stubFetch(answer: (url: string, init?: RequestInit) => Response) {
  const asked: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  configureOutboundTransport(async (target, init) => {
    asked.push(String(target));
    inits.push(init);
    return answer(String(target), init);
  });
  return { asked, inits };
}

const ok = () => new Response("{}", { status: 200 });
const engine = () =>
  createOAuthEngine({ pendingStore: createMemoryTtlStore(600_000) });
const redirect = (location: string) =>
  new Response(null, { status: 307, headers: { location } });

describe("an address integration setup may not reach, whatever the install allows", () => {
  // TEST_SCENARIO: the address is the api-server's own loopback, its link-local space where a cloud serves metadata, or a range that names no host, so nothing is sent to it.
  it.each([
    "http://127.0.0.1:3000/mcp",
    "http://[::1]:3000/mcp",
    "http://[::ffff:169.254.169.254]/latest/meta-data",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0:8080/mcp",
  ])("is never fetched with the switch off: %s", async (url) => {
    const { asked } = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(
      /loopback|link-local|names no host/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the install allows private targets for its own network, but its own loopback, its link-local space and the metadata addresses stay out of reach, including metadata addresses inside shared-address and IPv6 unique-local ranges.
  it.each([
    "http://127.0.0.1:3000/mcp",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]:3000/mcp",
    "http://100.100.100.200/latest/meta-data",
    "http://[::ffff:100.100.100.200]/latest/meta-data",
    "http://[fd00:ec2::254]/latest/meta-data",
    "http://[64:ff9b::a9fe:a9fe]/latest/meta-data",
    "http://[64:ff9b::6464:64c8]/latest/meta-data",
  ])("is never fetched with the switch on: %s", async (url) => {
    configureOutboundTargets({ allowPrivateTargets: true });
    const { asked } = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(
      /loopback|link-local|cloud metadata/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: a name resolving to a cloud metadata address inside a private range is still refused at the socket even when private targets are enabled.
  it.each(["100.100.100.200", "fd00:ec2::254"])(
    "refuses %s at connectLookup even with the switch on",
    async (address) => {
      configureOutboundTargets({
        allowPrivateTargets: true,
        resolveHost: async () => [
          { address, family: address.includes(":") ? 6 : 4 },
        ],
      });

      const failure = await new Promise<Error | null>((resolve) =>
        (
          connectLookup as unknown as (
            host: string,
            options: { all: boolean },
            callback: (err: Error | null) => void,
          ) => void
        )("metadata.example", { all: false }, (err) => resolve(err)),
      );

      expect(failure).toBeInstanceOf(RefusedTarget);
      expect(failure?.message).toContain("cloud metadata");
    },
  );

  // TEST_SCENARIO: a name can be answered with a loopback address, so the name is resolved before anything is sent.
  it("is never fetched when a name answers with a loopback address", async () => {
    const { asked } = stubFetch(ok);

    await expect(outboundFetch("http://localhost:3000/mcp")).rejects.toThrow(
      /loopback/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the address carries the provider's user name and password, which a runtime's error would repeat back with the address in it, so nothing is sent and the address is not repeated.
  it("is never fetched when the address carries a credential", async () => {
    const { asked } = stubFetch(ok);

    const failure = await outboundFetch(
      "https://user:secret-pw@203.0.113.9/mcp",
    ).catch((err: Error) => err);

    expect((failure as Error).message).toContain("credential");
    expect((failure as Error).message).not.toContain("secret-pw");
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

describe("a private or cluster address, with the install's switch off", () => {
  // TEST_SCENARIO: an install connects hosted services, so an address inside its own network is not where setup goes: RFC 1918, shared address space, IPv6 unique-local, and the metadata address some clouds serve there.
  it.each([
    "http://10.0.0.5:8080/mcp",
    "http://172.16.4.4:8080/mcp",
    "http://192.168.1.10:8080/mcp",
    "http://100.64.0.7:8080/mcp",
    "http://[fd00::1]:8080/mcp",
  ])("is never fetched: %s", async (url) => {
    const { asked } = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(/private network/);
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: a cluster Service name is answered from inside the cluster, so setup does not read one; a single label is answered by the pod's own search path, which lands on a Service the same way.
  it.each([
    "http://api-server.default.svc.cluster.local:4000/api/",
    "http://api-server.default.svc.cluster.local.:4000/api/",
    "http://api-server.default.svc:4000/api/",
    "http://valkey:6379/",
  ])("is never fetched: %s", async (url) => {
    const { asked } = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(/cluster Service name/);
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the cluster certificate probe answers the same way for a person typing a private cluster address.
  it("stops the cluster certificate probe", async () => {
    expect(await probeClusterCa("10.0.0.5:6443")).toEqual({
      reachable: false,
      trusted: false,
      error: expect.stringContaining("private network"),
    });
  });
});

describe("a private or cluster address, with the install's switch on", () => {
  // TEST_SCENARIO: the install runs the service a Connection names inside its own network, so the private and cluster half is reachable.
  it.each([
    "http://10.0.0.5:8080/mcp",
    "http://100.64.0.7:8080/mcp",
    "http://[fd00::1]:8080/mcp",
  ])("is fetched: %s", async (url) => {
    configureOutboundTargets({ allowPrivateTargets: true });
    const { asked } = stubFetch(ok);

    expect((await outboundFetch(url)).status).toBe(200);
    expect(asked).toEqual([url]);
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

describe("the credential check Connection creation makes", () => {
  // TEST_SCENARIO: the host a person typed is the metadata address or the install's own loopback, so the token is not sent anywhere and the check reports nothing about it, whichever check the template names.
  it.each([
    ["kubernetes-token", "169.254.169.254"],
    ["kubernetes-token", "127.0.0.1"],
    ["github-user", "127.0.0.1"],
  ] as const)("sends no %s to %s", async (kind, host) => {
    const outcome = await createCredentialProbe().probe(
      kind,
      { host, port: 6443 },
      "a-token",
    );

    expect(outcome).toMatchObject({
      status: "unchecked",
      reason: expect.stringMatching(/loopback|link-local/),
    });
  });
});

describe("a token request that Connection creation makes", () => {
  // TEST_SCENARIO: the token endpoint is discovered or typed during creation, and the request carries the client secret; a redirect is refused and the address it names is never called.
  it("is answered with an error on a redirect, not with a second request", async () => {
    const { asked } = stubFetch(() => redirect("https://203.0.113.11/token"));

    const failure = await engine()
      .clientCredentials({
        provider: {
          id: "conn-1",
          authorizationUrl: "https://203.0.113.10/authorize",
          tokenEndpoint: "https://203.0.113.10/token",
          clientId: "c",
          clientSecret: "shh",
          scopes: [],
        },
        audience: "https://203.0.113.10/mcp",
      })
      .catch((err: Error) => err);

    expect((failure as Error).message).toContain("redirect");
    expect(asked).toEqual(["https://203.0.113.10/token"]);
  });

  // TEST_SCENARIO: the token endpoint is the metadata address, so the client secret is not sent to it.
  it("is not sent to a refused address", async () => {
    const { asked } = stubFetch(ok);

    await expect(
      engine().clientCredentials({
        provider: {
          id: "conn-1",
          tokenEndpoint: "http://169.254.169.254/token",
          clientId: "c",
          clientSecret: "shh",
          scopes: [],
        },
        audience: "https://203.0.113.10/mcp",
      }),
    ).rejects.toThrow(/link-local/);
    expect(asked).toEqual([]);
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
});

describe("the address the connection opens to", () => {
  // TEST_SCENARIO: a name answers with a public address for the check and a loopback address when the socket opens, so the connection is refused there, nothing is sent, and the person reads the policy's reason rather than a failed fetch.
  it("is judged again when the socket opens, not only before it", async () => {
    const served: string[] = [];
    const server = createServer((req, res) => {
      served.push(req.url ?? "");
      res.end("{}");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    let reads = 0;
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [
        reads++ === 0
          ? { address: "203.0.113.9", family: 4 }
          : { address: "127.0.0.1", family: 4 },
      ],
    });

    try {
      await expect(
        outboundFetch(`http://setup.example:${port}/mcp`),
      ).rejects.toThrow(/loopback/);
      expect(served).toEqual([]);
      expect(reads).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("the lookup a socket opens with", () => {
  // TEST_SCENARIO: the socket is handed the address the policy read, so it does not resolve the name a third time and cannot land on an address the policy never saw.
  it("hands back the address the policy read", async () => {
    let reads = 0;
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => {
        reads += 1;
        return [{ address: "203.0.113.9", family: 4 }];
      },
    });

    const answer = await new Promise<{
      err: Error | null;
      address?: string;
      family?: number;
    }>((resolve) =>
      (
        connectLookup as unknown as (
          host: string,
          options: { all: boolean },
          callback: (
            err: Error | null,
            address?: string,
            family?: number,
          ) => void,
        ) => void
      )("setup.example", { all: false }, (err, address, family) =>
        resolve({ err, address, family }),
      ),
    );

    expect(answer).toEqual({ err: null, address: "203.0.113.9", family: 4 });
    expect(reads).toBe(1);
  });

  // TEST_SCENARIO: an answer the policy refuses is refused at the socket with the policy's reason, so the caller reads it as a refusal and not as a network fault.
  it("refuses an answer the policy refuses", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "10.0.0.5", family: 4 }],
    });

    const failure = await new Promise<Error | null>((resolve) =>
      (
        connectLookup as unknown as (
          host: string,
          options: { all: boolean },
          callback: (err: Error | null) => void,
        ) => void
      )("setup.example", { all: false }, (err) => resolve(err)),
    );

    expect(failure).toBeInstanceOf(RefusedTarget);
    expect(failure?.message).toContain("private network");
  });
});

describe("a refusal the setup states itself", () => {
  // TEST_SCENARIO: an address the policy refuses before the connection is a refusal the caller can tell from a network failure, and it carries the policy's reason.
  it("is a refusal of the policy, with its reason", async () => {
    const failure = await outboundFetch("http://127.0.0.1:3000/mcp").catch(
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(RefusedTarget);
    expect((failure as Error).message).toContain("loopback");
  });

  // TEST_SCENARIO: an address that carries a credential is refused the same way, and the refusal does not repeat the credential.
  it("is the same type for an address that carries a credential", async () => {
    const failure = await outboundFetch(
      "https://user:secret-pw@203.0.113.9/mcp",
    ).catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(RefusedTarget);
    expect((failure as Error).message).toContain("credential");
    expect((failure as Error).message).not.toContain("secret-pw");
  });

  // TEST_SCENARIO: an answer that would move the request to another address is refused the same way, so a caller reports one kind of refusal for every address the platform does not go on to.
  it("is the same type for a redirect", async () => {
    stubFetch(() => redirect("http://203.0.113.9/mcp"));

    const failure = await outboundFetch("http://203.0.113.9/mcp").catch(
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(RefusedTarget);
    expect((failure as Error).message).toContain("redirect");
  });

  // TEST_SCENARIO: an answer that ends the request without naming another address is reported as its status, not as a redirect it is not.
  it("names the status when the answer names no address", async () => {
    stubFetch(() => new Response(null, { status: 304 }));

    const failure = await outboundFetch("http://203.0.113.9/mcp").catch(
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(RefusedTarget);
    expect((failure as Error).message).toContain("304");
    expect((failure as Error).message).not.toContain("redirect");
  });
});
