import { baseUrl } from "./config.js";
import type { Person } from "./people.js";

/** UNIT_BOUNDARY_DESCRIPTION: one write to an agent's workspace through its files API, as the web UI's file browser sends it; a 502 while the agent wakes is retried. */
export async function agentFiles(
  person: Person,
  agentId: string,
  procedure: "mkdir" | "write" | "remove",
  input: object,
): Promise<number> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const res = await fetch(
      `${baseUrl}/api/agents/${encodeURIComponent(agentId)}/trpc/files.${procedure}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${await person.token()}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
    if (res.status !== 502 || Date.now() > deadline) return res.status;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}
