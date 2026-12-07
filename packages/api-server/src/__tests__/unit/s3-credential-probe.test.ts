// TEST_OVERVIEW: the S3 credential probe classifies endpoint failures into fixed reasons plus HTTP status and explicitly recognized S3 or transport codes, never propagating arbitrary endpoint XML codes or raw SDK error messages into stored/logged details.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createS3CredentialProbe } from "../../modules/connections/infrastructure/s3-credential-probe.js";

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

      const outcome = await createS3CredentialProbe({ timeoutMs: 3000 }).probe({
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
    const outcome = await createS3CredentialProbe({ timeoutMs: 3000 }).probe({
      endpoint: "http://127.0.0.1:1",
      region: `us-east-1\r\n${keyMarker}`,
      accessKeyId: "AKIA",
      secretAccessKey: keyMarker,
    });

    expect(outcome).toMatchObject({ ok: false, reason: "unreachable" });
    expect(JSON.stringify(outcome)).not.toContain(keyMarker);
  });
});
