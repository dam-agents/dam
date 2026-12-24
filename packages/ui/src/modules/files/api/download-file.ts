import {
  AGENT_OUTDATED,
  type FileDownloadTicket,
  fileDownloadTicketSchema,
} from "api-server-api";

import { authFetch } from "../../../auth.js";
import { responseError } from "./response-error.js";

export class OutdatedAgentError extends Error {}

// UNIT_BOUNDARY_DESCRIPTION: asks for the address one file of an Agent is downloaded from. The browser opens that address itself and writes the file to disk as it arrives, so a file of any size never sits in the tab. What stops the download, such as a missing file or an Agent that cannot start, is thrown here with its reason.
export async function requestFileDownload(
  agentId: string,
  path: string,
): Promise<FileDownloadTicket> {
  const query = new URLSearchParams({ path });
  const res = await authFetch(
    `/api/agents/${encodeURIComponent(agentId)}/files/download-ticket?${query}`,
    { method: "POST" },
  );
  if (!res.ok) {
    const { code, message } = await responseError(res, "download");
    throw code === AGENT_OUTDATED
      ? new OutdatedAgentError(message)
      : new Error(message);
  }
  return fileDownloadTicketSchema.parse(await res.json());
}
