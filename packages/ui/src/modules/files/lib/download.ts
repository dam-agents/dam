import { downloadBlob, openDownload } from "@/lib/download-blob";

import { getErrorMessage } from "../../../lib/errors.js";
import { emitToast } from "../../../lib/toast.js";
import {
  OutdatedAgentError,
  requestFileDownload,
} from "../api/download-file.js";
import { fetchFileContent, type FileContent } from "../api/queries.js";

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const raw = atob(base64);
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mimeType });
}

function saveLoadedFile(file: FileContent): void {
  const name = file.path.split("/").pop() ?? "download";
  const blob = file.binary
    ? base64ToBlob(file.content, file.mimeType ?? "application/octet-stream")
    : new Blob([file.content], { type: file.mimeType ?? "text/plain" });
  downloadBlob(blob, name);
}

async function downloadFileAt(agentId: string, path: string): Promise<void> {
  try {
    const { url } = await requestFileDownload(agentId, path);
    openDownload(url, path.split("/").pop() ?? "download");
  } catch (err) {
    if (!(err instanceof OutdatedAgentError)) throw err;
    const file = await fetchFileContent(agentId, path);
    if (file.tooLarge) throw err;
    saveLoadedFile(file);
  }
}

export async function downloadFileWithToast(
  agentId: string,
  path: string,
): Promise<void> {
  await downloadFileAt(agentId, path).catch((err) =>
    emitToast({
      kind: "error",
      message: `${getErrorMessage(err, "Couldn't download")}: ${path}`,
    }),
  );
}
