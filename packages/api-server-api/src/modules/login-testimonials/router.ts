import { onInstall } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { loginTestimonialsSaveInputSchema } from "./schemas.js";

export const loginTestimonialsRouter = t.router({
  list: onInstall({ permission: "install:manage" }).query(({ ctx }) =>
    ctx.loginTestimonials.list(),
  ),

  save: onInstall({ permission: "install:manage" })
    .input(loginTestimonialsSaveInputSchema)
    .mutation(({ ctx, input }) => ctx.loginTestimonials.save(input)),
});
