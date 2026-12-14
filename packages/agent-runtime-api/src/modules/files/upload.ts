import { z } from "zod";

// UNIT_BOUNDARY_DESCRIPTION: the contract of a raw file upload into an Agent's home — the route, its query, its answer and the one size cap the UI, the api-server and the agent-runtime all hold it to. The file travels as the request body itself, so it is not base64 and not one tRPC message, and the cap is the folder import's 5 GiB rather than the 100 MB a single relay message may carry.
export const MAX_FILE_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;

export const FILE_UPLOAD_ROUTE = "/api/files/upload";

export const fileUploadResultSchema = z.object({
  mtimeMs: z.number(),
  absolutePath: z.string(),
});
export type FileUploadResult = z.infer<typeof fileUploadResultSchema>;
