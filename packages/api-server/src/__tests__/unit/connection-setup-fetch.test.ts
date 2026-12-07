// TEST_OVERVIEW: Integration setup talks to the addresses a person and a provider name. By default the api-server refuses a loopback, link-local, no-host, private or cluster address before it opens a connection, and a name it could not read in time, and it answers a redirect with an error instead of a second request, so the setup reaches the address it names and no other. The install's switch allows the private and cluster half for an install whose service sits in its own network.
import crypto from "node:crypto";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { createServer } from "node:http";
import type { Connection } from "api-server-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  lookupGoogleAccount,
  lookupSlackAccount,
} from "../../modules/connections/infrastructure/account-lookups.js";
import { probeClusterCa } from "../../modules/connections/infrastructure/cluster-ca-probe.js";
import { createGitHubAppEngine } from "../../modules/connections/infrastructure/github-app-engine.js";
import { resolveGitHubIdentity } from "../../modules/connections/infrastructure/github-identity.js";
import {
  discoverMcpAuth,
  registerOAuthClient,
} from "../../modules/connections/infrastructure/mcp-discovery.js";
import { createMcpToolLister } from "../../modules/connections/infrastructure/mcp-tool-lister.js";
import {
  configureOutboundTransport,
  outboundFetch,
} from "../../modules/connections/infrastructure/outbound-fetch.js";
import { createProviderBalanceSource } from "../../modules/connections/infrastructure/provider-balance-source.js";
import { createProviderKeyProbe } from "../../modules/connections/infrastructure/provider-key-probe.js";
import {
  configureOutboundTargets,
  connectLookup,
  RefusedTarget,
} from "../../modules/connections/infrastructure/refused-target.js";
import { createCredentialProbe } from "../../modules/connections/infrastructure/credential-probe.js";
import { createOAuthEngine } from "../../modules/connections/infrastructure/oauth-engine.js";
import { createS3CredentialProbe } from "../../modules/connections/infrastructure/s3-credential-probe.js";
import { composeConnectionsAtBoot } from "../../modules/connections/compose.js";
import { createModelInfoPriceFetch } from "../../modules/spend/infrastructure/model-info-prices.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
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
    "http://[64:ff9b::7f00:1]/mcp",
    "http://[64:ff9b::127.0.0.1]/mcp",
    "http://[64:ff9b::a9fe:a9fe]/latest/meta-data",
    "http://[64:ff9b::]/mcp",
  ])("is never fetched with the switch off: %s", async (url) => {
    const { asked } = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(
      /loopback|link-local|names no host/,
    );
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the install allows private targets for its own network, but its own loopback, its link-local space and the metadata addresses stay out of reach, including metadata addresses inside shared-address and IPv6 unique-local ranges and NAT64 forms.
  it.each([
    "http://127.0.0.1:3000/mcp",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]:3000/mcp",
    "http://100.100.100.200/latest/meta-data",
    "http://[::ffff:100.100.100.200]/latest/meta-data",
    "http://[fd00:ec2::254]/latest/meta-data",
    "http://[64:ff9b::7f00:1]/mcp",
    "http://[64:ff9b::]/mcp",
    "http://[64:ff9b::a9fe:a9fe]/latest/meta-data",
    "http://[64:ff9b::6464:64c8]/latest/meta-data",
  ])("is never fetched with the switch on: %s", async (url) => {
    configureOutboundTargets({ allowPrivateTargets: true });
    const { asked } = stubFetch(ok);

    await expect(outboundFetch(url)).rejects.toThrow(
      /loopback|link-local|names no host|cloud metadata/,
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
  // TEST_SCENARIO: an install connects hosted services, so an address inside its own network is not where setup goes: RFC 1918, shared address space, IPv6 unique-local, and NAT64 forms of those IPv4 ranges.
  it.each([
    "http://10.0.0.5:8080/mcp",
    "http://172.16.4.4:8080/mcp",
    "http://192.168.1.10:8080/mcp",
    "http://100.64.0.7:8080/mcp",
    "http://[fd00::1]:8080/mcp",
    "http://[64:ff9b::10.0.0.5]:8080/mcp",
    "http://[64:ff9b::a00:5]:8080/mcp",
    "http://[64:ff9b::ac10:404]:8080/mcp",
    "http://[64:ff9b::c0a8:10a]:8080/mcp",
    "http://[64:ff9b::6440:7]:8080/mcp",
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
  // TEST_SCENARIO: the install runs the service a Connection names inside its own network, so the private and cluster half is reachable, including NAT64 forms of private IPv4 ranges.
  it.each([
    "http://10.0.0.5:8080/mcp",
    "http://100.64.0.7:8080/mcp",
    "http://[fd00::1]:8080/mcp",
    "http://[64:ff9b::a00:5]:8080/mcp",
    "http://[64:ff9b::6440:7]:8080/mcp",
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
  // TEST_SCENARIO: a public address, including its NAT64 form, is fetched once and its answer is returned as it is.
  it.each([
    "https://203.0.113.9/mcp",
    "http://[64:ff9b::cb00:7109]/mcp",
    "http://[64:ff9b::203.0.113.9]/mcp",
  ])("is fetched and its answer returned: %s", async (url) => {
    const { asked } = stubFetch(ok);

    const res = await outboundFetch(url);

    expect(res.status).toBe(200);
    expect(asked).toEqual([new URL(url).toString()]);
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

describe("MCP tool listing", () => {
  // TEST_SCENARIO: listing tools on a private MCP endpoint with the switch off is refused before any socket opens, so the stored credential is never sent there.
  it("refuses a private target without sending the credential", async () => {
    const { asked } = stubFetch(ok);

    const outcome = await createMcpToolLister().list(
      new URL("http://10.0.0.5:8080/mcp"),
      { Authorization: "Bearer secret-token" },
    );

    expect(outcome).toEqual({
      ok: false,
      reason: expect.stringContaining("private network"),
    });
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: an MCP endpoint answering with a redirect, whether cross-origin or same-origin (such as /mcp to /mcp/), is refused instead of followed.
  it.each([
    ["cross-origin", "https://203.0.113.11/mcp"],
    ["same-origin", "https://203.0.113.9/mcp/"],
  ])(
    "refuses a %s redirect instead of following it",
    async (_kind, location) => {
      const { asked } = stubFetch(() => redirect(location));

      const outcome = await createMcpToolLister().list(
        new URL("https://203.0.113.9/mcp"),
        { Authorization: "Bearer secret-token" },
      );

      expect(outcome).toEqual({
        ok: false,
        reason: expect.stringContaining("redirect"),
      });
      expect(asked).toEqual(["https://203.0.113.9/mcp"]);
    },
  );

  // TEST_SCENARIO: an MCP host that answers public for the preflight check and loopback when the socket opens is refused at connect time without sending anything.
  it("refuses a name that resolves to loopback at socket connect time", async () => {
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
      const outcome = await createMcpToolLister().list(
        new URL(`http://mcp.example:${port}/mcp`),
        { Authorization: "Bearer secret-token" },
      );

      expect(outcome).toEqual({
        ok: false,
        reason: expect.stringContaining("loopback"),
      });
      expect(served).toEqual([]);
      expect(reads).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("S3 credential probe", () => {
  // TEST_SCENARIO: an S3 endpoint pointing at loopback or a private network is refused before any socket opens, so no SigV4 request leaves the api-server.
  it("refuses loopback and private endpoints before opening a socket", async () => {
    const served: string[] = [];
    const server = createServer((req, res) => {
      served.push(req.url ?? "");
      res.end("");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;

    try {
      const loopback = await createS3CredentialProbe().probe({
        endpoint: `http://127.0.0.1:${port}`,
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "secret",
      });
      expect(loopback).toEqual({
        ok: false,
        reason: "unreachable",
        detail: expect.stringContaining("loopback"),
      });
      expect(served).toEqual([]);

      const priv = await createS3CredentialProbe().probe({
        endpoint: "http://10.0.0.5:9000",
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "secret",
      });
      expect(priv).toEqual({
        ok: false,
        reason: "unreachable",
        detail: expect.stringContaining("private network"),
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // TEST_SCENARIO: an S3 endpoint carrying embedded URL credentials is refused without repeating them.
  it("refuses an endpoint carrying credentials", async () => {
    const outcome = await createS3CredentialProbe().probe({
      endpoint: "https://user:secret-pw@203.0.113.9:9000",
      region: "us-east-1",
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "secret",
    });

    expect(outcome).toEqual({
      ok: false,
      reason: "unreachable",
      detail: expect.stringContaining("credential"),
    });
    if (!outcome.ok) expect(outcome.detail).not.toContain("secret-pw");
  });

  // TEST_SCENARIO: an S3 endpoint hostname that answers public for the preflight check and loopback when the SDK opens the socket is refused by the agent's lookup before anything is sent.
  it("refuses a name that resolves to loopback at socket connect time", async () => {
    const served: string[] = [];
    const server = createServer((req, res) => {
      served.push(req.url ?? "");
      res.end("");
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
      const outcome = await createS3CredentialProbe().probe({
        endpoint: `http://s3.example:${port}`,
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "secret",
      });

      expect(outcome).toEqual({
        ok: false,
        reason: "unreachable",
        detail: expect.stringContaining("loopback"),
      });
      expect(served).toEqual([]);
      expect(reads).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // TEST_SCENARIO: an HTTPS S3 endpoint whose hostname answers public for preflight and loopback when the TLS socket opens is refused by the HTTPS agent's lookup before any TCP connection is opened.
  it("refuses an HTTPS name that resolves to loopback at socket connect time", async () => {
    let connected = 0;
    const server = createTcpServer((socket) => {
      connected += 1;
      socket.destroy();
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
      const outcome = await createS3CredentialProbe().probe({
        endpoint: `https://s3.example:${port}`,
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "secret",
      });

      expect(outcome).toEqual({
        ok: false,
        reason: "unreachable",
        detail: expect.stringContaining("loopback"),
      });
      expect(connected).toBe(0);
      expect(reads).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // TEST_SCENARIO: AWS_DEFAULTS_MODE=auto in the environment must not make S3Client query instance metadata during a probe, because defaultsMode is pinned to standard.
  it("does not query instance metadata when AWS_DEFAULTS_MODE=auto is set", async () => {
    const imdsHits: string[] = [];
    const imds = createServer((req, res) => {
      imdsHits.push(req.url ?? "");
      res.writeHead(200);
      res.end("us-east-1");
    });
    await new Promise<void>((resolve) => imds.listen(0, "127.0.0.1", resolve));
    const imdsPort = (imds.address() as AddressInfo).port;
    const prevMode = process.env.AWS_DEFAULTS_MODE;
    const prevEndpoint = process.env.AWS_EC2_METADATA_SERVICE_ENDPOINT;
    const prevDisabled = process.env.AWS_EC2_METADATA_DISABLED;
    process.env.AWS_DEFAULTS_MODE = "auto";
    process.env.AWS_EC2_METADATA_SERVICE_ENDPOINT = `http://127.0.0.1:${imdsPort}`;
    delete process.env.AWS_EC2_METADATA_DISABLED;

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
      await createS3CredentialProbe({ timeoutMs: 1000 }).probe({
        endpoint: "https://s3.example:443",
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "secret",
      });

      expect(imdsHits).toEqual([]);
    } finally {
      if (prevMode === undefined) delete process.env.AWS_DEFAULTS_MODE;
      else process.env.AWS_DEFAULTS_MODE = prevMode;
      if (prevEndpoint === undefined)
        delete process.env.AWS_EC2_METADATA_SERVICE_ENDPOINT;
      else process.env.AWS_EC2_METADATA_SERVICE_ENDPOINT = prevEndpoint;
      if (prevDisabled === undefined)
        delete process.env.AWS_EC2_METADATA_DISABLED;
      else process.env.AWS_EC2_METADATA_DISABLED = prevDisabled;
      imds.closeAllConnections();
      await new Promise<void>((resolve) => imds.close(() => resolve()));
    }
  });

  // TEST_SCENARIO: one timeout deadline covers both preflight lookup and the S3 send call (for both ListBuckets and HeadBucket), so time spent in preflight comes out of the request's budget.
  it.each([undefined, "my-bucket"])(
    "shares one deadline across preflight and client.send (bucket=%s)",
    async (bucket) => {
      let reads = 0;
      configureOutboundTargets({
        allowPrivateTargets: false,
        resolveHost: async () => {
          if (reads++ === 0) {
            await new Promise((r) => setTimeout(r, 180));
            return [{ address: "203.0.113.9", family: 4 }];
          }
          await new Promise((r) => setTimeout(r, 180));
          return [{ address: "127.0.0.1", family: 4 }];
        },
      });

      const outcome = await createS3CredentialProbe({ timeoutMs: 250 }).probe({
        endpoint: "https://s3.example:443",
        region: "us-east-1",
        ...(bucket ? { bucket } : {}),
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "secret",
      });

      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.reason).toBe("unreachable");
        expect(outcome.detail).not.toContain("loopback");
      }
    },
  );
});

describe("GitHub App engine outbound guard", () => {
  const { privateKey: privateKeyPem } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

  // TEST_SCENARIO: Enterprise installation token minting and installation reads route through the guarded transport by default, refusing private hosts when the switch is off.
  it("refuses private GitHub Enterprise hosts on mint and installation reads", async () => {
    const { asked } = stubFetch(ok);
    const gh = createGitHubAppEngine();

    await expect(
      gh.mintInstallationToken({
        id: "conn-1",
        appId: "123",
        installationId: "456",
        privateKeyPem,
        apiBaseUrl: "https://10.0.0.5/api/v3",
      }),
    ).rejects.toThrow(/private network/);

    await expect(
      gh.readInstallation({
        id: "conn-1",
        appId: "123",
        installationId: "456",
        privateKeyPem,
        apiBaseUrl: "https://10.0.0.5/api/v3",
      }),
    ).rejects.toThrow(/private network/);

    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: the installation-token POST carries the signed app JWT, so a redirect is refused and the address it names is never called.
  it("refuses a redirect on the installation-token POST", async () => {
    const { asked } = stubFetch(() =>
      redirect("https://203.0.113.11/access_tokens"),
    );
    const gh = createGitHubAppEngine();

    await expect(
      gh.mintInstallationToken({
        id: "conn-1",
        appId: "123",
        installationId: "456",
        privateKeyPem,
        apiBaseUrl: "https://203.0.113.9/api/v3",
      }),
    ).rejects.toThrow(/redirect/);

    expect(asked).toEqual([
      "https://203.0.113.9/api/v3/app/installations/456/access_tokens",
    ]);
  });

  // TEST_SCENARIO: even with a custom fetchImpl, the installation-token POST explicitly sets redirect: "error" so the signed app JWT is never forwarded.
  it("passes redirect: error on the installation-token POST", async () => {
    const inits: (RequestInit | undefined)[] = [];
    const gh = createGitHubAppEngine({
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        inits.push(init);
        return new Response(JSON.stringify({ token: "ghs_test" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    await gh.mintInstallationToken({
      id: "conn-1",
      appId: "123",
      installationId: "456",
      privateKeyPem,
      apiBaseUrl: "https://api.github.com",
    });

    expect(inits[0]?.redirect).toBe("error");
  });
});

describe("provider-key probe and account lookups", () => {
  // TEST_SCENARIO: a provider key check sends the key (including Anthropic's x-api-key header); a redirect is refused instead of followed, and nothing fetches outside the guarded transport.
  it("refuses redirects on provider-key probes", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const { asked, inits } = stubFetch(() =>
      redirect("https://203.0.113.11/v1/models"),
    );

    const outcome = await createProviderKeyProbe().probe(
      "anthropic",
      "sk-ant-secret",
    );

    expect(outcome).toEqual({
      ok: false,
      reason: "unverified",
      detail: expect.stringContaining("redirect"),
    });
    expect(asked).toEqual(["https://api.anthropic.com/v1/models"]);
    expect(inits[0]?.redirect).toBe("manual");
  });

  // TEST_SCENARIO: Slack and Google account lookups carry the OAuth bearer token, so a redirect is refused rather than followed.
  it("refuses redirects on Slack and Google account lookups", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const { asked, inits } = stubFetch(() =>
      redirect("https://203.0.113.11/elsewhere"),
    );

    await expect(lookupSlackAccount("xoxp-secret")).rejects.toThrow(/redirect/);
    await expect(lookupGoogleAccount("ya29.secret")).rejects.toThrow(
      /redirect/,
    );
    expect(asked).toEqual([
      "https://slack.com/api/auth.test",
      "https://openidconnect.googleapis.com/v1/userinfo",
    ]);
    expect(inits.map((i) => i?.redirect)).toEqual(["manual", "manual"]);
  });

  // TEST_SCENARIO: the GitHub identity lookup carries the OAuth access token, so a redirect is refused rather than followed.
  it("refuses redirects on GitHub identity lookup", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const { asked, inits } = stubFetch(() =>
      redirect("https://203.0.113.11/user"),
    );

    await expect(resolveGitHubIdentity("gho_secret")).rejects.toThrow(
      /redirect/,
    );
    expect(asked).toEqual(["https://api.github.com/user"]);
    expect(inits[0]?.redirect).toBe("manual");
  });
});

describe("post-setup provider reads", () => {
  // TEST_SCENARIO: the owner model catalog sends the provider key (including Anthropic's x-api-key) through discovery; it must route through the guarded transport and refuse redirects and private targets.
  it("routes provider model catalog discovery through the guarded transport", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const { asked, inits } = stubFetch(() =>
      redirect("https://203.0.113.11/v1/models"),
    );
    const secretStore = {
      getField: async () => "sk-ant-secret",
    } as unknown as SecretStore;
    const catalog = composeConnectionsAtBoot({
      db: {} as never,
      secretStore,
      pendingFlowStore: createMemoryTtlStore(600_000),
      secretRequestStores: {
        pending: createMemoryTtlStore(600_000),
        outcomes: createMemoryTtlStore(600_000),
      },
    }).providerModelCatalog;
    const conn: Connection = {
      id: "conn-anthropic",
      ownerId: "owner",
      templateId: "anthropic",
      name: "Anthropic",
      inputs: {},
      auth: {
        kind: "header",
        valueRef: { storeId: "test", path: "conn-anthropic", field: "" },
        headerName: "x-api-key",
        valueFormat: "{value}",
      },
      contributions: [],
    };

    const view = await catalog.read([conn], { default: "pi", harnesses: [] });

    expect(view.providers[0]?.status).toBe("unavailable");
    expect(asked.length).toBeGreaterThan(0);
    expect(
      asked.every((u) => u === "https://api.anthropic.com/v1/models"),
    ).toBe(true);
    expect(inits[0]?.redirect).toBe("manual");
  });

  // TEST_SCENARIO: spend's model-info price reader sends the stored LiteLLM credential through discovery; with outboundFetch injected it refuses redirects and private targets without touching global fetch.
  it("routes model-info price discovery through the guarded transport", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const { asked, inits } = stubFetch(() =>
      redirect("https://203.0.113.11/v1/model/info"),
    );
    const fetchPrices = createModelInfoPriceFetch({ fetchImpl: outboundFetch });

    const redirected = await fetchPrices({
      provider: "ibm-litellm",
      env: { OPENAI_BASE_URL: "https://203.0.113.9" },
      credential: async () => "sk-litellm-secret",
    });

    expect(redirected).toEqual({ kind: "refused", status: null });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((u) => u === "https://203.0.113.9/v1/model/info")).toBe(
      true,
    );
    expect(inits[0]?.redirect).toBe("manual");

    const priv = await fetchPrices({
      provider: "ibm-litellm",
      env: { OPENAI_BASE_URL: "https://10.0.0.5" },
      credential: async () => "sk-litellm-secret",
    });
    expect(priv).toEqual({ kind: "refused", status: null });
    expect(asked.some((u) => u.includes("10.0.0.5"))).toBe(false);
  });

  // TEST_SCENARIO: provider balance reads carry the stored LiteLLM or Bob credential, so private targets with the switch off and redirects are refused through the guarded transport.
  it("routes provider balance reads through the guarded transport", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const { asked, inits } = stubFetch(() =>
      redirect("https://203.0.113.11/elsewhere"),
    );
    const source = createProviderBalanceSource();

    await expect(
      source.lookup({ kind: "litellm", host: "10.0.0.5" }, "sk-secret"),
    ).rejects.toThrow(/private network/);
    await expect(
      source.lookup({ kind: "litellm", host: "203.0.113.9" }, "sk-secret"),
    ).rejects.toThrow(/redirect/);
    await expect(
      source.lookup({ kind: "bob", pins: {} }, "sk-bob"),
    ).rejects.toThrow(/redirect/);

    expect(asked).toEqual([
      "https://203.0.113.9/key/info",
      expect.stringMatching(/^https:\/\/.+\/admin\/v1\/profile$/),
    ]);
    expect(inits.map((i) => i?.redirect)).toEqual(["manual", "manual"]);
  });
});
