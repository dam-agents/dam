import type { StreamedFile } from "./agent-file-streams.js";

const FILE_UPLOAD_ATTEMPTS = 3;

const FILE_UPLOAD_TIMEOUT_MS = 120_000;

const STREAMED_UPLOAD_TIMEOUT_MS = 270_000;

interface UploadRequest {
  init: RequestInit;
  close: () => void;
}

async function uploadRequest(
  file: Buffer | (() => Promise<StreamedFile>),
  filename: string,
): Promise<UploadRequest> {
  if (Buffer.isBuffer(file)) {
    const form = new FormData();
    form.append("body", new Blob([new Uint8Array(file)]), filename);
    return {
      init: { body: form, signal: AbortSignal.timeout(FILE_UPLOAD_TIMEOUT_MS) },
      close: () => {},
    };
  }
  const opened = await file();
  return {
    init: {
      body: opened.body,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(opened.sizeBytes),
      },
      // @ts-expect-error -- node fetch supports duplex
      duplex: "half",
    },
    close: () => opened.close(),
  };
}

async function sendOnce(
  uploadUrl: string,
  token: string,
  file: Buffer | (() => Promise<StreamedFile>),
  filename: string,
  deadline: AbortSignal,
): Promise<{ status: number; retryAfterS: number | null }> {
  const { init, close } = await uploadRequest(file, filename);
  try {
    const { headers, signal, ...request } = init;
    const res = await fetch(uploadUrl, {
      ...request,
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: signal ?? deadline,
    });
    await res.body?.cancel().catch(() => {});
    const header = Number(res.headers.get("retry-after"));
    return {
      status: res.status,
      retryAfterS: Number.isFinite(header) && header > 0 ? header : null,
    };
  } finally {
    close();
  }
}

// UNIT_BOUNDARY_DESCRIPTION: sends one file to the upload address Slack reserved for it, and tries again when Slack asks to wait or fails. A small file is sent from memory. A large one is read from its Agent as it is sent, anew for each attempt, and all attempts together stay inside the time a tool call may take. Each attempt closes the file it opened, also one that never connected or that Slack answered before it read the file.
export async function postFileBytes(
  uploadUrl: string,
  token: string,
  file: Buffer | (() => Promise<StreamedFile>),
  filename: string,
): Promise<void> {
  const deadline = AbortSignal.timeout(STREAMED_UPLOAD_TIMEOUT_MS);
  for (let attempt = 1; ; attempt++) {
    let sent: Awaited<ReturnType<typeof sendOnce>>;
    try {
      sent = await sendOnce(uploadUrl, token, file, filename, deadline);
    } catch (err) {
      if (attempt >= FILE_UPLOAD_ATTEMPTS || deadline.aborted) throw err;
      await new Promise((r) => setTimeout(r, attempt * 1000));
      continue;
    }
    if (sent.status === 200) return;
    const retryable = sent.status === 429 || sent.status >= 500;
    if (!retryable || attempt >= FILE_UPLOAD_ATTEMPTS)
      throw new Error(`file upload failed with HTTP ${sent.status}`);
    await new Promise((r) =>
      setTimeout(r, (sent.retryAfterS ?? attempt) * 1000),
    );
  }
}
