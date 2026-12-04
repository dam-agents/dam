import { onAccount } from "../../auth-procedures.js";
import { t } from "../../trpc.js";
import { loginTestimonialsSaveInputSchema } from "./schemas.js";

export const loginTestimonialsRouter = t.router({
  list: onAccount({ needs: "install:manage" }).query(({ ctx }) =>
    ctx.loginTestimonials.list(),
  ),

  save: onAccount({ needs: "install:manage" })
    .input(loginTestimonialsSaveInputSchema)
    .mutation(({ ctx, input }) => ctx.loginTestimonials.save(input)),
});
