// TEST_OVERVIEW: An operator uploads a JPG or PNG as a login page testimonial's photo. The api-server crops it to a 512 px square PNG, stores it under the hash of that PNG, and answers that id for the testimonial to name. Anyone can read it back by that id, since an <img> sends no token. Other formats and files over 2 MB are refused. An image no testimonial names is swept once it is a day old.
import { Hono } from "hono";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { ApiVariables } from "../../core/http-context.js";
import {
  type AvatarImages,
  createAvatarImageRoutes,
  sweepAvatarImages,
} from "../../modules/agents/infrastructure/avatar-image-routes.js";

function world(isOperator = true) {
  const saved = new Map<string, Buffer>();
  const images: AvatarImages = {
    save: async (id, png) => void saved.set(id, png),
    load: async (id) => saved.get(id) ?? null,
    sweep: async () => 0,
  };
  const routes = createAvatarImageRoutes(images);
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", async (c, next) => {
    c.set("user", {
      sub: "u1",
      scopes: ["agents:manage"],
      isOperator,
    } as never);
    await next();
  });
  app.route("/api/public/avatars", routes.serve);
  app.route("/api/avatars", routes.upload);
  const upload = (body: Uint8Array<ArrayBuffer>) =>
    app.request("/api/avatars", { method: "POST", body });
  return { app, saved, upload };
}

const jpeg = async (width: number, height: number) =>
  new Uint8Array(
    await sharp({
      create: { width, height, channels: 3, background: "#e89da8" },
    })
      .jpeg()
      .toBuffer(),
  );

describe("avatar image routes", () => {
  // TEST_SCENARIO: a wide JPG comes back as a 512 px square PNG under its hash, and the public read serves exactly that PNG.
  it("stores an upload as a square PNG and serves it", async () => {
    const { app, upload } = world();
    const res = await upload(await jpeg(900, 300));
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(id).toMatch(/^[0-9a-f]{64}$/);

    const read = await app.request(`/api/public/avatars/${id}`);
    expect(read.headers.get("content-type")).toBe("image/png");
    const meta = await sharp(Buffer.from(await read.arrayBuffer())).metadata();
    expect(meta).toMatchObject({ format: "png", width: 512, height: 512 });
  });

  // TEST_SCENARIO: a file that is not a JPG or PNG, or one over 2 MB, is refused and nothing is stored.
  it("refuses other formats and large files", async () => {
    const { saved, upload } = world();
    const gif = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#000" },
    })
      .gif()
      .toBuffer();
    expect((await upload(new Uint8Array(gif))).status).toBe(400);
    expect((await upload(new TextEncoder().encode("<svg/>"))).status).toBe(400);
    const truncated = (await jpeg(64, 64)).slice(0, 200);
    expect((await upload(truncated)).status).toBe(400);
    expect((await upload(new Uint8Array(2 * 1024 * 1024 + 1))).status).toBe(
      413,
    );
    expect(saved.size).toBe(0);
  });

  // TEST_SCENARIO: only an operator may store an image, because only an operator edits the testimonials that name one; an unknown id reads as not found.
  it("needs the operator role and answers 404 for unknown ids", async () => {
    const { app, upload } = world(false);
    expect((await upload(await jpeg(10, 10))).status).toBe(403);
    const read = await app.request(`/api/public/avatars/${"0".repeat(64)}`);
    expect(read.status).toBe(404);
  });
});

describe("sweepAvatarImages", () => {
  // TEST_SCENARIO: only the image ids the saved testimonials name are kept, and only images older than a day are eligible, so an upload not yet saved onto a testimonial survives.
  it("keeps the images testimonials name and sweeps day-old others", async () => {
    const id = "a".repeat(64);
    const calls: [readonly string[], Date][] = [];
    const now = Date.parse("2026-10-14T12:00:00Z");
    await sweepAvatarImages(
      {
        save: async () => {},
        load: async () => null,
        sweep: async (keep, before) => (calls.push([keep, before]), 0),
      },
      [id],
      now,
    );
    expect(calls).toEqual([[[id], new Date("2026-10-13T12:00:00Z")]]);
  });
});
