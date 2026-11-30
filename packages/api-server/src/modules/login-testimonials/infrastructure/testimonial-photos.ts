import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import sharp from "sharp";
import {
  and,
  avatarImages,
  type Db,
  eq,
  inArray,
  loginTestimonialPhotos,
  lt,
  notInArray,
} from "db";
import type { ApiVariables } from "../../../core/http-context.js";

export const MAX_TESTIMONIAL_PHOTO_BYTES = 2 * 1024 * 1024;
const PHOTO_PX = 512;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the stored photos of the login page's
 * testimonials: the new table, and `avatar_images`, which held them while they
 * belonged to the avatar store. Both are written, and both are read when an id
 * is missing from the new one, for the release that moves them: an older
 * api-server replica during a rollout writes only the old table, and serves
 * only the old one. The sweep deletes from the new table only, so the old one
 * keeps every photo until the release after this one drops it.
 */
export interface TestimonialPhotos {
  save: (id: string, png: Buffer, uploadedBy: string) => Promise<void>;
  load: (id: string) => Promise<Buffer | null>;
  stored: (ids: readonly string[]) => Promise<Set<string>>;
  sweep: (keep: readonly string[], createdBefore: Date) => Promise<number>;
}

export function createTestimonialPhotosRepository(db: Db): TestimonialPhotos {
  return {
    async save(id, png, uploadedBy) {
      await db.transaction(async (tx) => {
        await tx
          .insert(loginTestimonialPhotos)
          .values({ id, png })
          .onConflictDoNothing();
        await tx
          .insert(avatarImages)
          .values({ id, png, ownerSub: uploadedBy })
          .onConflictDoNothing();
      });
    },
    async load(id) {
      const [row] = await db
        .select({ png: loginTestimonialPhotos.png })
        .from(loginTestimonialPhotos)
        .where(eq(loginTestimonialPhotos.id, id))
        .limit(1);
      if (row) return row.png;
      const [previous] = await db
        .select({ png: avatarImages.png })
        .from(avatarImages)
        .where(eq(avatarImages.id, id))
        .limit(1);
      return previous?.png ?? null;
    },
    async stored(ids) {
      const known = new Set<string>();
      if (ids.length === 0) return known;
      for (const table of [loginTestimonialPhotos, avatarImages]) {
        const rows = await db
          .select({ id: table.id })
          .from(table)
          .where(inArray(table.id, [...ids]));
        for (const row of rows) known.add(row.id);
      }
      return known;
    },
    async sweep(keep, createdBefore) {
      const removed = await db
        .delete(loginTestimonialPhotos)
        .where(
          and(
            lt(loginTestimonialPhotos.createdAt, createdBefore),
            keep.length > 0
              ? notInArray(loginTestimonialPhotos.id, [...keep])
              : undefined,
          ),
        )
        .returning({ id: loginTestimonialPhotos.id });
      return removed.length;
    },
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A photo no login testimonial names is removed.
 * Only photos older than a day go: an upload is saved before the list that
 * names it, so a younger photo may still be on its way onto a testimonial.
 */
export async function sweepTestimonialPhotos(
  photos: TestimonialPhotos,
  kept: readonly string[],
  now = Date.now(),
): Promise<number> {
  return photos.sweep(kept, new Date(now - 24 * 60 * 60_000));
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Turns untrusted image bytes into a stored photo:
 * only a JPG or PNG within the decode limit is accepted, turned upright and
 * cropped to a 512 px square PNG, and saved under the SHA-256 of that PNG. The
 * square is enough for the 40 px circle the login page shows, in the one
 * content type the route serves. The caller bounds the byte size before it
 * reads the bytes.
 */
export async function storeTestimonialPhoto(
  photos: TestimonialPhotos,
  input: Buffer,
  uploadedBy: string,
): Promise<{ id: string } | { error: string }> {
  const format = await sharp(input)
    .metadata()
    .then((m) => m.format)
    .catch(() => undefined);
  if (format !== "jpeg" && format !== "png")
    return { error: "image must be a JPG or PNG" };
  const png = await sharp(input, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(PHOTO_PX, PHOTO_PX, { fit: "cover" })
    .png()
    .toBuffer()
    .catch(() => null);
  if (!png) return { error: "image could not be read" };
  const id = createHash("sha256").update(png).digest("hex");
  await photos.save(id, png, uploadedBy);
  return { id };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A login testimonial's photo, uploaded by an
 * operator and served to the login page. `POST /api/login-testimonials/photos`
 * takes a JPG or PNG of at most 2 MB and answers the id of the stored PNG,
 * which a testimonial names; only an operator uploads, because only an operator
 * edits the testimonials. `GET /api/public/login-testimonials/photos/:id`
 * serves it with no sign-in, because an `<img>` sends no bearer token. The id
 * is the hash of the image, so it cannot be guessed and the response never
 * changes. The same two handlers also answer `/api/avatars` and
 * `/api/public/avatars/:id`, where the photos lived while they belonged to the
 * agents module's image store: a cached UI bundle, an older CLI and an older
 * replica still ask for them there, until the release after this one.
 */
export function createTestimonialPhotoRoutes(photos: TestimonialPhotos) {
  const upload = new Hono<{ Variables: ApiVariables }>();
  upload.post(
    "/",
    bodyLimit({
      maxSize: MAX_TESTIMONIAL_PHOTO_BYTES,
      onError: (c) => c.json({ error: "image is larger than 2 MB" }, 413),
    }),
    async (c) => {
      if (c.get("user").isOperator !== true)
        return c.json({ error: "forbidden" }, 403);
      const stored = await storeTestimonialPhoto(
        photos,
        Buffer.from(await c.req.arrayBuffer()),
        c.get("user").sub,
      );
      return "error" in stored ? c.json(stored, 400) : c.json(stored);
    },
  );

  const serve = new Hono();
  serve.get("/:id{[0-9a-f]{64}}", async (c) => {
    const png = await photos.load(c.req.param("id"));
    if (!png) return c.json({ error: "not found" }, 404);
    c.header("Content-Type", "image/png");
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    return c.body(new Uint8Array(png));
  });

  return { upload, serve };
}
