import { z } from "zod";

export const entryPointChoiceSchema = z.enum([
  "sandbox",
  "knowledge-base",
  "starter-kit",
]);

export const entryPointChosenInputSchema = z.object({
  choice: entryPointChoiceSchema,
  // UNIT_BOUNDARY_DESCRIPTION: the sandbox chosen is a Restricted Agent, a subgroup of the sandbox choice and never a choice of its own.
  restricted: z.boolean().optional(),
});

export const USAGE_REPORT_FRAME = { ready: "ready", theme: "theme" } as const;

export const usageReportFrameReadySchema = z.object({
  type: z.literal(USAGE_REPORT_FRAME.ready),
});
