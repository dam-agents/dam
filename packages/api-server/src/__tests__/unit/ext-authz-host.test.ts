// TEST_OVERVIEW: the gateway picks the chain and its credential by the TLS server name, and the agent writes the Host header. A Check that carries both must name one host: when they disagree, the api-server refuses it before any rule speaks, so no rule is evaluated for a host the request's chain does not carry. A Check with only one of the two, as the plain-HTTP listener and the tunnel chain send, goes on as before. The Session token a request carries reaches the gate, and a plain Session reference does not.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as grpc from "@grpc/grpc-js";
import { startExtAuthzGrpcApp } from "../../apps/ext-authz/grpc.js";
import {
  AuthorizationService,
  CheckRequest,
  type CheckResponse,
} from "../../proto-gen/external_auth.gen.js";
import type { DeepPartial } from "../../proto-gen/external_auth.gen.js";

type CheckClient = grpc.Client & {
  check(
    req: CheckRequest,
    cb: (err: grpc.ServiceError | null, res: CheckResponse) => void,
  ): void;
};

describe("ext-authz gRPC Check: the host it judges", () => {
  const seen: Array<{
    host: string;
    port: number;
    tlsHost: string | null;
    sessionToken: string | null;
  }> = [];
  let stop: ((deadlineMs: number) => Promise<void>) | undefined;
  let client: CheckClient | undefined;

  beforeAll(async () => {
    const app = await startExtAuthzGrpcApp({
      port: 0,
      holdSeconds: 30,
      releaseName: "rel",
      gate: {
        gateRequest: async ({ host, port, tlsHost, sessionToken }) => {
          seen.push({
            host,
            port,
            tlsHost: tlsHost ?? null,
            sessionToken: sessionToken ?? null,
          });
          return "allow";
        },
      },
      spend: {
        callStarted: async () => {},
        record: async () => {},
        recordPlatformSearch: async () => {},
        settleUnrecordedCalls: async () => {},
        bookStampedCalls: async () => {},
      },
    });
    stop = app.stop;
    const Client = grpc.makeGenericClientConstructor(
      AuthorizationService,
      "Authorization",
    );
    client = new Client(
      `127.0.0.1:${app.port}`,
      grpc.credentials.createInsecure(),
      { "grpc.default_authority": "rel-extauthz-agent-1" },
    ) as unknown as CheckClient;
  });

  afterAll(async () => {
    client?.close();
    await stop?.(0);
  });

  async function check(attributes: DeepPartial<CheckRequest>["attributes"]) {
    seen.length = 0;
    const started = client;
    if (!started) throw new Error("ext-authz client did not start");
    const res = await new Promise<CheckResponse>((resolve, reject) =>
      started.check(CheckRequest.fromPartial({ attributes }), (err, r) =>
        err ? reject(err) : resolve(r),
      ),
    );
    return { code: res.status?.code, gate: seen[0] };
  }

  // TEST_SCENARIO: the request names the host of one rule set in its Host header and the host of a credentialed chain in its server name. The check refuses it rather than judging it under the Host header.
  it("refuses a Check whose Host names another host than the server name", async () => {
    expect(
      await check({
        request: {
          http: { host: "allowed.example.com", scheme: "https", method: "GET" },
        },
        tlsSession: { sni: "mcp.example.com" },
      }),
    ).toMatchObject({ code: 7, gate: undefined });
  });

  // TEST_SCENARIO: the server name and the Host header name one host, in any letter case and with the port a client may add. The rules are judged on that host, at the port the Host header names.
  it("reads one host in its two spellings", async () => {
    expect(
      await check({
        request: {
          http: {
            host: "MCP.example.com:8443",
            scheme: "https",
            method: "GET",
          },
        },
        tlsSession: { sni: "mcp.example.com" },
      }),
    ).toMatchObject({
      code: 0,
      gate: { host: "MCP.example.com", port: 8443, tlsHost: "mcp.example.com" },
    });
  });

  // TEST_SCENARIO: a Check with one name alone, as the plain-HTTP listener sends a Host header and the tunnel chain a server name, has nothing to disagree with and goes on as before.
  it("judges a Check that carries only one of the two names", async () => {
    expect(
      await check({
        request: {
          http: { host: "api.example.com", scheme: "https", method: "GET" },
        },
      }),
    ).toMatchObject({
      code: 0,
      gate: { host: "api.example.com", tlsHost: null },
    });
    expect(
      await check({ tlsSession: { sni: "api.example.com" } }),
    ).toMatchObject({
      code: 0,
      gate: { host: "api.example.com", tlsHost: "api.example.com" },
    });
  });

  // TEST_SCENARIO: a Connection's MCP entry carries its Session's token in the header the runtime writes on it; the check hands it to the gate, which decides the call for the people of the Session the token names. A request with no token, a blank one, or only the plain Session reference hands none, so a reference a call claims never reaches the gate.
  it("hands the gate the Session token a request carries, never a plain reference", async () => {
    const at = (headers: Record<string, string>) =>
      check({
        request: {
          http: {
            host: "mcp.example.com",
            scheme: "https",
            method: "POST",
            headers,
          },
        },
        tlsSession: { sni: "mcp.example.com" },
      });
    expect(
      (await at({ "x-platform-session-token": "token-alice" })).gate,
    ).toMatchObject({ sessionToken: "token-alice" });
    expect((await at({})).gate).toMatchObject({ sessionToken: null });
    expect((await at({ "x-platform-session-token": " " })).gate).toMatchObject({
      sessionToken: null,
    });
    expect(
      (await at({ "x-platform-session-ref": "ref-alice" })).gate,
    ).toMatchObject({ sessionToken: null });
  });
});
