import { z } from "zod";
import {
  METRICS_DEFAULT_LIMIT,
  METRICS_MAX_LIMIT,
  METRICS_MAX_SINCE_HOURS,
} from "./constants.js";

export const metricsOverviewInputSchema = z.object({
  agentId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  sinceHours: z.coerce
    .number()
    .int()
    .positive()
    .max(METRICS_MAX_SINCE_HOURS)
    .optional(),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .max(METRICS_MAX_LIMIT)
    .default(METRICS_DEFAULT_LIMIT),
});
