import { z } from "zod";

export const AGENT_OUTDATED = "agent-outdated";

export const fileDownloadTicketSchema = z.object({
  url: z.string(),
  sizeBytes: z.number(),
});
export type FileDownloadTicket = z.infer<typeof fileDownloadTicketSchema>;
