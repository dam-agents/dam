import { z } from "zod";
import { SESSION_REF_HEADER, PLATFORM_MCP_ENTRY_NAME } from "agent-runtime-api";
import type { DocumentStoreBackend } from "../../../core/document-store.js";

const entrySchema = z.object({
  name: z.string().min(1),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
});

const entriesSchema = z.array(entrySchema).catch([]);

/* UNIT_BOUNDARY_DESCRIPTION: one MCP entry the mcp-entry driver wrote, as a Session carries it: its name, its URL and its own headers. */
export type SessionMcpEntry = z.infer<typeof entrySchema>;

export interface PlatformMcpEntryStore {
  set(entries: readonly SessionMcpEntry[]): void;
  sessionServers(ref: string): unknown[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the MCP entries a Session carries in its session/new, session/load and session/resume, so each of its calls names the Session: the platform's own entry first, then every other entry the mcp-entry driver wrote last, each with the Session's reference as a header after its own. The platform server reads the reference to tell Sessions apart, and the gateway's check reads it to decide a Connection's tool call for the people of that Session, and removes it before the call goes upstream. */
export function createPlatformMcpEntryStore(
  backend: DocumentStoreBackend,
): PlatformMcpEntryStore {
  const store = backend.open("session-mcp-entries", {
    schema: entriesSchema,
    initial: () => [],
  });
  return {
    set(entries) {
      store.write([...entries]);
    },
    sessionServers(ref) {
      const entries = [...store.read()].sort(
        (a, b) =>
          Number(b.name === PLATFORM_MCP_ENTRY_NAME) -
          Number(a.name === PLATFORM_MCP_ENTRY_NAME),
      );
      return entries.map((entry) => ({
        type: "http",
        name: entry.name,
        url: entry.url,
        headers: [
          ...Object.entries(entry.headers ?? {})
            .filter(([name]) => name.toLowerCase() !== SESSION_REF_HEADER)
            .map(([name, value]) => ({ name, value })),
          { name: SESSION_REF_HEADER, value: ref },
        ],
      }));
    },
  };
}
