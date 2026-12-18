// TEST_OVERVIEW: A login page testimonial's photo is uploaded by an operator, cropped to a 512 px square PNG and stored under the hash of that PNG, which the testimonial names; anyone may read it back by that id, since an <img> sends no token. It answers on the path named for the testimonials and, for one release, on the path it answered while it belonged to the agents module's image store, because a cached UI bundle, an older CLI and an older api-server replica know only that one. A photo no testimonial names is swept once it is a day old.
import { Hono } from "hono";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { ApiVariables } from "../../core/http-context.js";
import {
  createTestimonialPhotoRoutes,
  storeTestimonialPhoto,
  sweepTestimonialPhotos,
  TESTIMONIAL_PHOTO_PATHS,
  type TestimonialPhotos,
} from "../../modules/login-testimonials/infrastructure/testimonial-photos.js";
import { signedIn, signedInRequest } from "../helpers/caller-context.js";

function world(isOperator = true) {
  const saved = new Map<string, Buffer>();
  const photos: TestimonialPhotos = {
    save: async (id, png) => void saved.set(id, png),
    load: async (id) => saved.get(id) ?? null,
    stored: async (ids) => new Set(ids.filter((id) => saved.has(id))),
    sweep: async () => 0,
  };
  const routes = createTestimonialPhotoRoutes(photos);
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", signedInRequest(signedIn("u1", { operator: isOperator })));
  for (const path of TESTIMONIAL_PHOTO_PATHS.upload)
    app.route(path, routes.upload);
  for (const path of TESTIMONIAL_PHOTO_PATHS.serve)
    app.route(path, routes.serve);
  const store = (body: Uint8Array<ArrayBuffer>, path = "/api/avatars") =>
    app.request(path, { method: "POST", body });
  return { app, saved, store };
}

const PHOTO = "/api/public/login-testimonials/photos";

const jpeg = async (width: number, height: number) =>
  new Uint8Array(
    await sharp({
      create: { width, height, channels: 3, background: "#e89da8" },
    })
      .jpeg()
      .toBuffer(),
  );

describe("testimonial photo paths", () => {
  // TEST_SCENARIO: every emitter and client asks for the paths named for the testimonials, and the old ones answer for one more release, for a bundle, a login page or a CLI from before the switch. A path removed from this list is a bundle, a CLI or a replica that loses the photos.
  it("answers on the new paths and, for one release, the old ones", () => {
    expect(TESTIMONIAL_PHOTO_PATHS).toEqual({
      upload: ["/api/login-testimonials/photos", "/api/avatars"],
      serve: ["/api/public/login-testimonials/photos", "/api/public/avatars"],
    });
  });
});

describe("testimonial photo routes", () => {
  // TEST_SCENARIO: a wide JPG comes back as a 512 px square PNG under its hash, and the public read serves exactly that PNG on every path the photo answers on.
  it("stores an upload as a square PNG and serves it on both paths", async () => {
    const { app, store } = world();
    const res = await store(
      await jpeg(900, 300),
      "/api/login-testimonials/photos",
    );
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(id).toMatch(/^[0-9a-f]{64}$/);

    for (const path of TESTIMONIAL_PHOTO_PATHS.serve) {
      const read = await app.request(`${path}/${id}`);
      expect(read.headers.get("content-type")).toBe("image/png");
      const meta = await sharp(
        Buffer.from(await read.arrayBuffer()),
      ).metadata();
      expect(meta).toMatchObject({ format: "png", width: 512, height: 512 });
    }
  });

  // TEST_SCENARIO: an operator UI bundle and a CLI built before the photos moved upload to /api/avatars; that upload lands in the same store, so a testimonial saved after it names a stored photo.
  it("stores an upload made on the previous path", async () => {
    const { app, saved, store } = world();
    const res = await store(await jpeg(64, 64));
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(saved.has(id)).toBe(true);
    expect((await app.request(`${PHOTO}/${id}`)).status).toBe(200);
  });

  // TEST_SCENARIO: a file that is not a JPG or PNG, or one over 2 MB, is refused and nothing is stored.
  it("refuses other formats and large files", async () => {
    const { saved, store } = world();
    const gif = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#000" },
    })
      .gif()
      .toBuffer();
    expect((await store(new Uint8Array(gif))).status).toBe(400);
    expect((await store(new TextEncoder().encode("<svg/>"))).status).toBe(400);
    const truncated = (await jpeg(64, 64)).slice(0, 200);
    expect((await store(truncated)).status).toBe(400);
    expect((await store(new Uint8Array(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect(saved.size).toBe(0);
  });

  // TEST_SCENARIO: only an operator may store a photo, because only an operator edits the testimonials that name one; an unknown id reads as not found on every path.
  it("needs the operator role and answers 404 for unknown ids", async () => {
    const { app, store } = world(false);
    expect((await store(await jpeg(10, 10))).status).toBe(403);
    for (const path of TESTIMONIAL_PHOTO_PATHS.serve)
      expect((await app.request(`${path}/${"0".repeat(64)}`)).status).toBe(404);
  });
});

describe("sweepTestimonialPhotos", () => {
  // TEST_SCENARIO: only the photo ids the saved testimonials name are kept, and only photos older than a day are eligible, so an upload not yet saved onto a testimonial survives.
  it("keeps the photos testimonials name and sweeps day-old others", async () => {
    const id = "a".repeat(64);
    const calls: [readonly string[], Date][] = [];
    const now = Date.parse("2026-10-14T12:00:00Z");
    await sweepTestimonialPhotos(
      {
        save: async () => {},
        load: async () => null,
        stored: async () => new Set(),
        sweep: async (keep, before) => (calls.push([keep, before]), 0),
      },
      [id],
      now,
    );
    expect(calls).toEqual([[[id], new Date("2026-10-13T12:00:00Z")]]);
  });
});

describe("storeTestimonialPhoto", () => {
  // TEST_SCENARIO: two uploads of the same image store it once, so two testimonials showing the same person's photo cost one row.
  it("stores one photo under one id", async () => {
    const saved = new Map<string, Buffer>();
    const photos: TestimonialPhotos = {
      save: async (id, png) => void saved.set(id, png),
      load: async () => null,
      stored: async () => new Set(),
      sweep: async () => 0,
    };
    const bytes = Buffer.from(await jpeg(40, 40));
    expect(await storeTestimonialPhoto(photos, bytes)).toEqual(
      await storeTestimonialPhoto(photos, bytes),
    );
    expect(saved.size).toBe(1);
  });
});
