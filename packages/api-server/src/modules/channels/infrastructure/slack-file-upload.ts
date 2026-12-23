import type { StreamedFile } from "./agent-file-streams.js";

const FILE_UPLOAD_ATTEMPTS = 3;

const FILE_UPLOAD_TIMEOUT_MS = 120_000;

const STREAMED_UPLOAD_TIMEOUT_MS = 270_000;

async function uploadRequest(
  file: Buffer | (() => Promise<StreamedFile>),
  filename: string,
): Promise<RequestInit> {
  if (Buffer.isBuffer(file)) {
    const form = new FormData();
    form.append("body", new Blob([new Uint8Array(file)]), filename);
    return { body: form, signal: AbortSignal.timeout(FILE_UPLOAD_TIMEOUT_MS) };
  }
  const { body, sizeBytes } = await file();
  return {
    body,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(sizeBytes),
    },
    // @ts-expect-error -- node fetch supports duplex
    duplex: "half",
  };
}

// UNIT_BOUNDARY_DESCRIPTION: sends one file to the upload address Slack reserved for it, and tries again when Slack asks to wait or fails. A small file is sent from memory. A large one is read from its Agent as it is sent, anew for each attempt, and all attempts together stay inside the time a tool call may take.
export async function postFileBytes(
  uploadUrl: string,
  token: string,
  file: Buffer | (() => Promise<StreamedFile>),
  filename: string,
): Promise<void> {
  const deadline = AbortSignal.timeout(STREAMED_UPLOAD_TIMEOUT_MS);
  for (let attempt = 1; ; attempt++) {
    let status: number;
    let retryAfterS = attempt;
    try {
      const { headers, signal, ...request } = await uploadRequest(
        file,
        filename,
      );
      const res = await fetch(uploadUrl, {
        ...request,
        method: "POST",
        headers: { ...headers, Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: signal ?? deadline,
      });
      await res.body?.cancel().catch(() => {});
      status = res.status;
      const header = Number(res.headers.get("retry-after"));
      if (Number.isFinite(header) && header > 0) retryAfterS = header;
    } catch (err) {
      if (attempt >= FILE_UPLOAD_ATTEMPTS || deadline.aborted) throw err;
      await new Promise((r) => setTimeout(r, retryAfterS * 1000));
      continue;
    }
    if (status === 200) return;
    const retryable = status === 429 || status >= 500;
    if (!retryable || attempt >= FILE_UPLOAD_ATTEMPTS)
      throw new Error(`file upload failed with HTTP ${status}`);
    await new Promise((r) => setTimeout(r, retryAfterS * 1000));
  }
}
