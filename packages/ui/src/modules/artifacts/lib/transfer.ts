import { openDownload } from "@/lib/download-blob";

import { getAccessToken } from "../../../auth.js";
import { getErrorMessage } from "../../../lib/errors.js";
import { formatBytes } from "../../../lib/format-size.js";
import { emitToast } from "../../../lib/toast.js";

function isDirectDownload(body: unknown): body is { url: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    "url" in body &&
    typeof (body as { url: unknown }).url === "string"
  );
}

function isUploadReceipt(body: unknown): body is { uploadRef: string } {
  return (
    typeof body === "object" &&
    body !== null &&
    "uploadRef" in body &&
    typeof (body as { uploadRef: unknown }).uploadRef === "string"
  );
}

async function uploadLimit(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    maxBytes?: unknown;
  } | null;
  const maxBytes = body?.maxBytes;
  return typeof maxBytes === "number"
    ? ` — the limit is ${formatBytes(maxBytes)}`
    : "";
}

export async function uploadArtifactFile(
  file: File,
  agentId?: string | null,
): Promise<string> {
  const token = await getAccessToken();
  const query = new URLSearchParams({
    filename: file.name,
    ...(agentId ? { agentId } : {}),
  });
  const response = await fetch(`/api/artifact-library/upload?${query}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": file.type || "application/octet-stream",
    },
    body: file,
  });
  if (!response.ok) {
    const message =
      response.status === 413
        ? `File is too large${await uploadLimit(response)}`
        : `Upload failed (${response.status})`;
    throw new Error(message);
  }
  const body: unknown = await response.json();
  if (!isUploadReceipt(body)) {
    throw new Error("Upload failed (malformed response)");
  }
  return body.uploadRef;
}

export async function downloadArtifact(
  id: string,
  version?: number,
): Promise<void> {
  try {
    const token = await getAccessToken();
    const query = version !== undefined ? `?v=${version}` : "";
    const response = await fetch(
      `/api/artifact-library/${encodeURIComponent(id)}/download${query}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!response.ok) {
      throw new Error(`Download failed (${response.status})`);
    }

    const body: unknown = await response.json();
    if (!isDirectDownload(body)) {
      throw new Error("Download failed (malformed response)");
    }
    openDownload(body.url, "");
  } catch (err) {
    emitToast({ kind: "error", message: getErrorMessage(err) });
  }
}
