// TEST_OVERVIEW: A login page testimonial's photo is uploaded by an operator, cropped to a 512 px square PNG and stored under the hash of that PNG, which the testimonial names; anyone may read it back by that id, since an <img> sends no token. The same store answers the paths the photos answered while they belonged to the agents module's image store, reads a photo an older replica wrote there, and sweeps a photo no testimonial names once it is a day old. The repository specs run the real repository on drizzle's proxy driver, which has no transactions, so the recording connection also stands in for the transaction that writes both tables.
import { Hono } from "hono";
import { drizzle } from "drizzle-orm/pg-proxy";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { Db } from "db";
import type { ApiVariables } from "../../core/http-context.js";
import {
  createTestimonialPhotoRoutes,
  createTestimonialPhotosRepository,
  storeTestimonialPhoto,
  sweepTestimonialPhotos,
  type TestimonialPhotos,
} from "../../modules/login-testimonials/infrastructure/testimonial-photos.js";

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
  app.use("*", async (c, next) => {
    c.set("user", {
      sub: "u1",
      scopes: ["agents:manage"],
      isOperator,
    } as never);
    await next();
  });
  for (const upload of ["/api/login-testimonials/photos", "/api/avatars"])
    app.route(upload, routes.upload);
  for (const serve of [
    "/api/public/login-testimonials/photos",
    "/api/public/avatars",
  ])
    app.route(serve, routes.serve);
  const store = (body: Uint8Array<ArrayBuffer>, path = "/api/avatars") =>
    app.request(path, { method: "POST", body });
  return { app, saved, store };
}

const PHOTO = "/api/public/login-testimonials/photos";
const PREVIOUS_PHOTO = "/api/public/avatars";

const jpeg = async (width: number, height: number) =>
  new Uint8Array(
    await sharp({
      create: { width, height, channels: 3, background: "#e89da8" },
    })
      .jpeg()
      .toBuffer(),
  );

describe("testimonial photo routes", () => {
  // TEST_SCENARIO: a wide JPG comes back as a 512 px square PNG under its hash, and the public read serves exactly that PNG at the testimonial photo path and at the path it was served from before.
  it("stores an upload as a square PNG and serves it on both paths", async () => {
    const { app, store } = world();
    const res = await store(
      await jpeg(900, 300),
      "/api/login-testimonials/photos",
    );
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(id).toMatch(/^[0-9a-f]{64}$/);

    for (const path of [PHOTO, PREVIOUS_PHOTO]) {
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

  // TEST_SCENARIO: only an operator may store a photo, because only an operator edits the testimonials that name one; an unknown id reads as not found on either path.
  it("needs the operator role and answers 404 for unknown ids", async () => {
    const { app, store } = world(false);
    expect((await store(await jpeg(10, 10))).status).toBe(403);
    for (const path of [PHOTO, PREVIOUS_PHOTO])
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

function recordingDb(answer: (sql: string) => unknown[][] = () => []) {
  const sent: { sql: string; params: unknown[] }[] = [];
  const client = async (sql: string, params: unknown[]) => {
    sent.push({ sql, params });
    return { rows: answer(sql) };
  };
  const db = drizzle(client, { logger: false }) as unknown as Db;
  db.transaction = (async (work: (tx: Db) => Promise<unknown>) =>
    work(db)) as unknown as Db["transaction"];
  return { db, sent };
}

describe("testimonial photos repository", () => {
  // TEST_SCENARIO: a stored photo goes into the new table and into `avatar_images`, which an older replica during the rollout still reads and which a rollback to the previous release serves.
  it("writes a photo to both tables", async () => {
    const { db, sent } = recordingDb();
    const png = Buffer.from("png");
    await createTestimonialPhotosRepository(db).save("a".repeat(64), png, "u1");
    expect(sent.map((s) => s.sql)).toHaveLength(2);
    expect(sent[0]?.sql).toMatch(/insert into "login_testimonial_photos"/);
    expect(sent[1]?.sql).toMatch(/insert into "avatar_images"/);
    expect(sent.map((s) => s.params)).toEqual([
      ["a".repeat(64), png],
      ["a".repeat(64), png, "u1"],
    ]);
  });

  // TEST_SCENARIO: a photo an older replica uploaded during the rollout is only in `avatar_images`; the new path serves it, and a save naming it is accepted.
  it("reads and accepts a photo that only the previous table holds", async () => {
    const png = Buffer.from("previous");
    const id = "b".repeat(64);
    const { db, sent } = recordingDb((sql) => {
      if (!sql.includes('from "avatar_images"')) return [];
      return sql.includes('select "png"') ? [[png]] : [[id]];
    });
    const photos = createTestimonialPhotosRepository(db);
    expect(await photos.load(id)).toEqual(png);
    expect(sent[0]?.sql).toMatch(/from "login_testimonial_photos"/);
    expect(await photos.stored([id, "c".repeat(64)])).toEqual(new Set([id]));
    expect(sent.map((s) => s.sql).join("\n")).toMatch(/from "avatar_images"/);
  });

  // TEST_SCENARIO: the sweep deletes only from the new table, so `avatar_images` keeps every photo until the release that drops it; a photo named by a testimonial never goes.
  it("sweeps unreferenced photos from the new table only", async () => {
    const { db, sent } = recordingDb();
    await createTestimonialPhotosRepository(db).sweep(
      ["a".repeat(64)],
      new Date("2026-10-13T12:00:00Z"),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.sql).toMatch(/delete from "login_testimonial_photos"/);
    expect(sent[0]?.sql).not.toMatch(/avatar_images/);
    expect(sent[0]?.params).toContain("2026-10-13T12:00:00.000Z");
    expect(sent[0]?.params).toContain("a".repeat(64));
  });
});

describe("storeTestimonialPhoto", () => {
  // TEST_SCENARIO: two uploads of the same image store it once, so two testimonials showing the same person's photo cost one row and one URL.
  it("stores one photo under one id", async () => {
    const saved = new Map<string, Buffer>();
    const photos: TestimonialPhotos = {
      save: async (id, png) => void saved.set(id, png),
      load: async () => null,
      stored: async () => new Set(),
      sweep: async () => 0,
    };
    const bytes = Buffer.from(await jpeg(40, 40));
    const first = await storeTestimonialPhoto(photos, bytes, "u1");
    const second = await storeTestimonialPhoto(photos, bytes, "u1");
    expect(first).toEqual(second);
    expect(saved.size).toBe(1);
  });
});
