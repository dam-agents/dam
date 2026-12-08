import type { Db } from "db";
import { createTestimonialPhotosRepository } from "./infrastructure/testimonial-photos.js";
import { createTestimonialsRepository } from "./infrastructure/testimonials-repository.js";
import {
  createLoginTestimonialsAdmin,
  createPublicTestimonials,
} from "./services/testimonials-service.js";

export function composeLoginTestimonialsModule(deps: {
  db: Db;
  photoUrl: (photoId: string) => string;
}) {
  const repo = createTestimonialsRepository(deps.db);
  const photos = createTestimonialPhotosRepository(deps.db);
  return {
    forOperator: createLoginTestimonialsAdmin({ repo, photos }),
    readPublic: createPublicTestimonials({ repo, photoUrl: deps.photoUrl }),
    photos,
    photoIds: async () =>
      (await repo.list()).flatMap((t) => (t.photoId ? [t.photoId] : [])),
  };
}
