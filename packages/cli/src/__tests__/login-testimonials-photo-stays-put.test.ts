// TEST_OVERVIEW: `dam login-testimonials --photo` uploads an image with the operator's bearer token, so the upload stays on the endpoint it names: a redirect is refused and the server it names is never sent the image.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createLoginTestimonialsService } from "../modules/login-testimonials/services/login-testimonials-service.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import { ok } from "../result.js";

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(
  handle: (
    req: IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server: Server = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => handle(req, res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function service(host: string) {
  return createLoginTestimonialsService({
    host,
    trpc: {} as TrpcClient,
    tokenProvider: { getValidAccessToken: async () => ok("AT-1") },
  });
}

const PHOTO = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {
  type: "image/png",
});

describe("dam login-testimonials photo upload", () => {
  // TEST_SCENARIO: the api-server answers the photo POST with a redirect. The upload carries the operator's image and bearer, so it fails instead of replaying both to the server the redirect names.
  it.each([307, 308])(
    "refuses a %i redirect on the photo upload",
    async (status) => {
      const asked: string[] = [];
      const elsewhere = await listen((req, res) => {
        asked.push(req.url ?? "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "photo-1" }));
      });
      const moved = await listen((_req, res) => {
        res.writeHead(status, { location: `${elsewhere}/api/avatars` });
        res.end();
      });

      await expect(service(moved).uploadPhoto(PHOTO)).rejects.toThrow();
      expect(asked).toEqual([]);
    },
  );

  // TEST_SCENARIO: an api-server that answers the upload itself returns the new photo's id, which is the path an install that did not move keeps.
  it("uploads the photo to the configured server", async () => {
    const asked: string[] = [];
    const host = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "photo-1" }));
    });

    const id = await service(host).uploadPhoto(PHOTO);

    expect(asked).toEqual(["/api/avatars"]);
    expect(id).toBe("photo-1");
  });
});
