// TEST_OVERVIEW: the gateway's route names the Connection credentials it injects in the Check's context extensions, under `platform.credentials`. The scenarios pin the wire field Envoy sends them in, how the gRPC server reads them into the request it hands the egress check, and that a malformed list is refused before the check is asked.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as grpc from "@grpc/grpc-js";
import { BinaryWriter } from "@bufbuild/protobuf/wire";
import { startExtAuthzGrpcApp } from "../../apps/ext-authz/grpc.js";
import {
  AttributeContext,
  AuthorizationService,
  CheckRequest,
  type CheckResponse,
  type DeepPartial,
} from "../../proto-gen/external_auth.gen.js";

type Request = Parameters<
  Parameters<typeof startExtAuthzGrpcApp>[0]["gate"]["gateRequest"]
>[0];

const CONTEXT_KEY = "platform.credentials";

describe("ext-authz AttributeContext wire fields", () => {
  // TEST_SCENARIO: Envoy's AttributeContext carries context_extensions as map field 10, each entry a message of key 1 and value 2.
  it("reads the context extensions from Envoy's field 10", () => {
    const entry = new BinaryWriter()
      .uint32(10)
      .string(CONTEXT_KEY)
      .uint32(18)
      .string("conn-1=github-full")
      .finish();
    const envoyBytes = new BinaryWriter().uint32(82).bytes(entry).finish();

    expect(AttributeContext.decode(envoyBytes).contextExtensions).toEqual({
      [CONTEXT_KEY]: "conn-1=github-full",
    });
  });
});

type CheckClient = grpc.Client & {
  check(
    req: CheckRequest,
    cb: (err: grpc.ServiceError | null, res: CheckResponse) => void,
  ): void;
};

describe("ext-authz gRPC Check: the credentials the route injects", () => {
  const seen: Request[] = [];
  let stop: ((deadlineMs: number) => Promise<void>) | undefined;
  let client: CheckClient | undefined;

  beforeAll(async () => {
    const app = await startExtAuthzGrpcApp({
      port: 0,
      holdSeconds: 30,
      releaseName: "rel",
      gate: {
        gateRequest: async (request) => {
          seen.push(request);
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

  const opened = { http: { host: "api.x", scheme: "https", method: "GET" } };

  async function check(attributes: DeepPartial<CheckRequest>["attributes"]) {
    seen.length = 0;
    const started = client;
    if (!started) throw new Error("ext-authz client did not start");
    const res = await new Promise<CheckResponse>((resolve, reject) =>
      started.check(CheckRequest.fromPartial({ attributes }), (err, r) =>
        err ? reject(err) : resolve(r),
      ),
    );
    return { code: res.status?.code, injects: seen[0]?.injects, res };
  }

  it.each<[string, string, Request["injects"]]>([
    ["a route that injects none", "", []],
    [
      "a derived key and a Connection's own Secret",
      "conn-1=github-1a2b,conn-2=",
      [
        { connectionId: "conn-1", key: "github-1a2b" },
        { connectionId: "conn-2", key: null },
      ],
    ],
  ])("hands the check what the route names: %s", async (_, value, injects) => {
    expect(
      await check({
        request: opened,
        contextExtensions: { [CONTEXT_KEY]: value },
      }),
    ).toMatchObject({ code: 0, injects });
  });

  it("hands the check null for an opened request whose route names nothing", async () => {
    expect(await check({ request: opened })).toMatchObject({
      code: 0,
      injects: null,
    });
  });

  it("hands the check no credentials for a connection the gateway did not open", async () => {
    expect(await check({ tlsSession: { sni: "api.x" } })).toMatchObject({
      code: 0,
      injects: [],
    });
  });

  it.each([
    "conn-1",
    "conn-1=a=b",
    "=github-full",
    "conn-1=github-full,",
    "conn 1=github-full",
  ])("refuses a malformed list before the check: %j", async (value) => {
    const result = await check({
      request: opened,
      contextExtensions: { [CONTEXT_KEY]: value },
    });
    expect(result.code).toBe(7);
    expect(seen).toEqual([]);
  });
});
