import { authFetch } from "../../../auth.js";

// UNIT_BOUNDARY_DESCRIPTION: uploads one JPG or PNG to POST /api/login-testimonials/photos, which crops it to a 512 px square and stores it, and returns the id of its answer, which a login page testimonial names. A refused or failed upload throws with the server's own message, so each caller words the field error itself.
export async function uploadTestimonialPhoto(file: File): Promise<string> {
  const res = await authFetch("/api/login-testimonials/photos", {
    method: "POST",
    headers: { "Content-Type": file.type },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as {
    id?: string;
    error?: string;
  };
  if (!res.ok || !body.id) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.id;
}
