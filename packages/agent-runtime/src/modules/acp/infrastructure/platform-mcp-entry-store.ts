import { z } from "zod";
import {
  PLATFORM_MCP_ENTRY_NAME,
  SESSION_REF_HEADER,
  SESSION_TOKEN_HEADER,
} from "agent-runtime-api";
import type { DocumentStoreBackend } from "../../../core/document-store.js";

const entrySchema = z.object({
  name: z.string().min(1),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
});

const entriesSchema = z.array(entrySchema).catch([]);

const SESSION_HEADERS = new Set([SESSION_REF_HEADER, SESSION_TOKEN_HEADER]);

/* UNIT_BOUNDARY_DESCRIPTION: one MCP entry the mcp-entry driver wrote, as a Session carries it: its name, its URL and its own headers. */
export type SessionMcpEntry = z.infer<typeof entrySchema>;

export interface PlatformMcpEntryStore {
  set(entries: readonly SessionMcpEntry[]): void;
  sessionServers(ref: string, token: string | null): unknown[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the MCP entries a Session carries in its session/new, session/load and session/resume, so each of its calls names the Session: the platform's own entry first, with the Session's reference as a header after its own, then every other entry the mcp-entry driver wrote last, each a Connection's, with the Session's token in place of the reference. The platform server reads the reference to tell Sessions apart. The gateway's check verifies the token, which the api-server signed for this Agent and reference, to decide a Connection's tool call for the people of that Session, and removes it before the call goes upstream; a Connection's entry never carries the plain reference, and carries no token when the Session has none. */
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
    sessionServers(ref, token) {
      const entries = [...store.read()].sort(
        (a, b) =>
          Number(b.name === PLATFORM_MCP_ENTRY_NAME) -
          Number(a.name === PLATFORM_MCP_ENTRY_NAME),
      );
      return entries.map((entry) => {
        const session =
          entry.name === PLATFORM_MCP_ENTRY_NAME
            ? [{ name: SESSION_REF_HEADER, value: ref }]
            : token
              ? [{ name: SESSION_TOKEN_HEADER, value: token }]
              : [];
        return {
          type: "http",
          name: entry.name,
          url: entry.url,
          headers: [
            ...Object.entries(entry.headers ?? {})
              .filter(([name]) => !SESSION_HEADERS.has(name.toLowerCase()))
              .map(([name, value]) => ({ name, value })),
            ...session,
          ],
        };
      });
    },
  };
}
