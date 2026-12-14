import {
  type FileUploadResult,
  fileUploadResultSchema,
  MAX_FILE_UPLOAD_BYTES,
} from "agent-runtime-api";

import { authFetch } from "../../../auth.js";
import { formatBytes } from "../../../lib/format-size.js";

export const MAX_UPLOAD_BYTES = MAX_FILE_UPLOAD_BYTES;

export const RELAY_UPLOAD_BYTES = 50 * 1024 * 1024;

export interface UploadFileInput {
  path: string;
  file: File;
  overwrite: boolean;
}

export interface UploadFileClient {
  freeBytes: () => Promise<number | null>;
  relayUpload: (input: {
    path: string;
    contentBase64: string;
    contentType?: string;
    overwrite: boolean;
  }) => Promise<{ absolutePath?: string; mtimeMs: number }>;
}

export class UploadConflictError extends Error {
  constructor(path: string) {
    super(`"${path}" already exists`);
  }
}

export function tooLargeMessage(file: File): string {
  return `${file.name} is ${formatBytes(file.size)}, over the ${formatBytes(MAX_UPLOAD_BYTES)} upload limit — skipped`;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function errorOf(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown };
    const message = body.message ?? body.error;
    if (typeof message === "string" && message) return message;
  } catch {}
  return text || res.statusText || `upload failed (${res.status})`;
}

async function viaRelay(
  input: UploadFileInput,
  client: UploadFileClient,
): Promise<FileUploadResult> {
  if (input.file.size > RELAY_UPLOAD_BYTES) {
    throw new Error(
      `This agent runs an older version that takes files up to ${formatBytes(RELAY_UPLOAD_BYTES)}. Restart it to upload ${input.file.name}.`,
    );
  }
  const res = await client.relayUpload({
    path: input.path,
    contentBase64: await fileToBase64(input.file),
    contentType: input.file.type || undefined,
    overwrite: input.overwrite,
  });
  return {
    mtimeMs: res.mtimeMs,
    absolutePath: res.absolutePath ?? input.path,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: puts one file the person picked into an Agent's home as the request body itself, so a recording of gigabytes is read from disk as it is sent and never turned into base64 in the tab. What can be told before the upload starts is told then: a file over the limit, and a file larger than the Agent's free disk. An Agent whose runtime predates the raw route answers its 404 with no body, and a file that fits the old 50 MB relay message still goes the old way.
export async function uploadFile(
  agentId: string,
  input: UploadFileInput,
  client: UploadFileClient,
): Promise<FileUploadResult> {
  const { file, path } = input;
  if (file.size > MAX_UPLOAD_BYTES) throw new Error(tooLargeMessage(file));
  const free = await client.freeBytes().catch(() => null);
  if (free !== null && file.size > free) {
    throw new Error(
      `${file.name} is ${formatBytes(file.size)}, but the agent has only ${formatBytes(free)} of disk free`,
    );
  }
  const query = new URLSearchParams({ path });
  if (input.overwrite) query.set("overwrite", "1");
  const res = await authFetch(
    `/api/agents/${encodeURIComponent(agentId)}/files/upload?${query}`,
    {
      method: "PUT",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    },
  );
  if (res.status === 404 && (await res.clone().text()) === "") {
    return viaRelay(input, client);
  }
  if (res.status === 409) throw new UploadConflictError(path);
  if (!res.ok) throw new Error(await errorOf(res));
  return fileUploadResultSchema.parse(await res.json());
}
