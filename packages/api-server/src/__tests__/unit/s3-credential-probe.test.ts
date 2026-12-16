// TEST_OVERVIEW: the S3 credential probe classifies endpoint failures into fixed reasons plus HTTP status and explicitly recognized S3 or transport codes, never propagating arbitrary endpoint XML codes or raw SDK error messages into stored/logged details.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { TRPCError } from "@trpc/server";
import { afterEach, describe, expect, it } from "vitest";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { createS3CredentialProbe } from "../../modules/connections/infrastructure/s3-credential-probe.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import {
  fakeMcpToolLister,
  noConnectionsParent,
  unused,
  ownerGrantCheck,
} from "../helpers/connections-service.js";

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(
  handle: (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server: Server = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => handle(req, res));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("createS3CredentialProbe", () => {
  // TEST_SCENARIO: an S3 endpoint returning arbitrary XML error codes or messages on 403/500 never leaks those strings into the probe detail; only recognized S3 codes or HTTP status appear.
  it("keeps arbitrary XML error codes and messages out of probe detail", async () => {
    const xmlCodeMarker = "S3XmlMarkerCode77";
    const xmlMsgMarker = "S3XmlMarkerMessage77";

    for (const [status, expectedReason] of [
      [403, "refused"],
      [500, "failed"],
    ] as const) {
      const endpoint = await listen((_req, res) => {
        res.writeHead(status, { "content-type": "application/xml" });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${xmlCodeMarker}</Code><Message>${xmlMsgMarker}</Message></Error>`,
        );
      });

      const outcome = await createS3CredentialProbe({
        timeoutMs: 3000,
        refuseTarget: async () => null,
        lookup: null,
      }).probe({
        endpoint,
        region: "us-east-1",
        accessKeyId: "AKIA",
        secretAccessKey: "secret",
      });

      expect(outcome).toEqual({
        ok: false,
        reason: expectedReason,
        detail: `HTTP ${status}`,
      });
      expect(JSON.stringify(outcome)).not.toContain(xmlCodeMarker);
      expect(JSON.stringify(outcome)).not.toContain(xmlMsgMarker);
    }
  });

  // TEST_SCENARIO: an unrecognized transport/SDK error message (such as a malformed header quoting a secret key) never surfaces in the unreachable detail.
  it("keeps arbitrary SDK error messages out of unreachable detail", async () => {
    const keyMarker = "s3-secret-key-marker-882";
    const outcome = await createS3CredentialProbe({
      timeoutMs: 3000,
      refuseTarget: async () => null,
      lookup: null,
    }).probe({
      endpoint: "https://s3.example.com",
      region: `us-east-1\r\n${keyMarker}`,
      accessKeyId: "AKIA",
      secretAccessKey: keyMarker,
    });

    expect(outcome).toMatchObject({ ok: false, reason: "unreachable" });
    expect(JSON.stringify(outcome)).not.toContain(keyMarker);
  });

  // TEST_SCENARIO: S3 reports clock skew as HTTP 403 with Code RequestTimeTooSkewed; the probe preserves RequestTimeTooSkewed as a failed (non-refusal) outcome so create surfaces clock-specific guidance instead of blaming the keys.
  it("preserves RequestTimeTooSkewed on a 403 and gives clock-specific guidance", async () => {
    const endpoint = await listen((_req, res) => {
      res.writeHead(403, { "content-type": "application/xml" });
      res.end(
        '<?xml version="1.0" encoding="UTF-8"?><Error><Code>RequestTimeTooSkewed</Code><Message>The difference between the request time and the current time is too large.</Message></Error>',
      );
    });

    const outcome = await createS3CredentialProbe({
      timeoutMs: 3000,
      refuseTarget: async () => null,
      lookup: null,
    }).probe({
      endpoint,
      region: "us-east-1",
      accessKeyId: "AKIA",
      secretAccessKey: "secret",
    });

    expect(outcome).toEqual({
      ok: false,
      reason: "failed",
      detail: "RequestTimeTooSkewed (HTTP 403)",
    });

    const svc = createConnectionsService({
      agentHasEditors: async () => false,
      signedIn: true,
      parentOf: noConnectionsParent,
      mcpToolLister: fakeMcpToolLister(),
      slackChannelLister: unused(),
      harnesses: { default: "claude-code", harnesses: [] },
      ownerId: "owner",
      grantCheck: ownerGrantCheck(),
      templates: createConnectionTemplateRegistry(buildCatalog()),
      repo: unused(),
      secretStore: unused<SecretStore>({
        storeId: "test",
        mintRef: (meta) => ({ storeId: "test", path: meta.purpose, field: "" }),
      }),
      fanOut: unused(),
      oauthFlow: unused(),
      oauthEngine: unused(),
      githubAppEngine: unused(),
      s3CredentialProbe: { probe: async () => outcome },
      providerBalance: unused(),
      credentialProbe: unused(),
      providerKeyProbe: unused(),
      providerModelCatalog: unused(),
      oauthCallbackUrl: "https://example.com/callback",
      brandName: "Test",
      connectionLock: (_key, fn) => fn(),
      isRestrictedAgent: async () => false,
      isOwnedAgent: async () => true,
      resolveKbShare: unused(),
    });

    const err = await svc
      .createFromTemplate({
        templateId: "s3-compatible",
        name: "clock-skew",
        authKind: "sigv4",
        endpoint: "https://s3.example.com",
        accessKeyId: "AKIA",
        secretAccessKey: "secret",
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TRPCError);
    expect((err as TRPCError).code).toBe("BAD_REQUEST");
    expect((err as TRPCError).message).toContain("RequestTimeTooSkewed");
    expect((err as TRPCError).message).toMatch(/clock/i);
  });
});
