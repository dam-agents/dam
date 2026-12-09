import { baseUrl } from "./config.js";
import type { Person } from "./people.js";

/** UNIT_BOUNDARY_DESCRIPTION: what reading one file of an agent came to: its text, or the tRPC code it was refused with, `NOT_FOUND` when the agent has no such file. */
export interface FileOutcome {
  content?: string;
  code?: string;
}

/** UNIT_BOUNDARY_DESCRIPTION: a person reads one file of an agent's home through the agent's tRPC relay over HTTP, as the web UI's file panel reads it. */
export async function readAgentFile(
  person: Person,
  agentId: string,
  path: string,
): Promise<FileOutcome> {
  const input = encodeURIComponent(JSON.stringify({ path }));
  const res = await fetch(
    `${baseUrl}/api/agents/${encodeURIComponent(agentId)}/trpc/files.read?input=${input}`,
    { headers: { authorization: `Bearer ${await person.token()}` } },
  );
  const body = (await res.json().catch(() => ({}))) as {
    result?: { data?: { content?: string } };
    error?: { data?: { code?: string } };
  };
  if (body.error !== undefined)
    return { code: body.error.data?.code ?? `HTTP ${res.status}` };
  if (!res.ok) return { code: `HTTP ${res.status}` };
  return { content: body.result?.data?.content };
}
