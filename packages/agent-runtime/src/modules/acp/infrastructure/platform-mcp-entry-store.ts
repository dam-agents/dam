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
  carriesSessionToken: z.boolean().optional(),
});

const entriesSchema = z.array(entrySchema).nullable().catch(null);

const SESSION_HEADERS = new Set([SESSION_REF_HEADER, SESSION_TOKEN_HEADER]);

/* UNIT_BOUNDARY_DESCRIPTION: one MCP entry the mcp-entry driver wrote, as a Session carries it: its name, its URL, its own headers, and whether it carries the Session token. */
export type SessionMcpEntry = z.infer<typeof entrySchema>;

export interface PlatformMcpEntryStore {
  set(entries: readonly SessionMcpEntry[]): void;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the mcp-entry driver has written its entries into this home, also when it wrote none. A home from a release that kept the platform's entry under another name has not, and neither has one whose document cannot be read. */
  written(): boolean;
  sessionServers(ref: string, token: string | null): unknown[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the MCP entries a Session carries in its session/new, session/load and session/resume, so each of its calls names the Session: the platform's own entry first, with the Session's reference as a header after its own, then every other entry the mcp-entry driver wrote last, with the Session's token in place of the reference on each entry the api-server marked to carry it: a Connection's entry whose requests the gateway reads. The platform server reads the reference to tell Sessions apart. The gateway's check verifies the token, which the api-server signed for this Agent and reference, to decide a Connection's tool call for the people of that Session, and removes it before the call goes upstream. An entry without the mark carries no token, since nothing would remove it on the way to the server the entry names, and its calls act for nobody; no Connection's entry carries the plain reference, or a token when the Session has none. */
export function createPlatformMcpEntryStore(
  backend: DocumentStoreBackend,
): PlatformMcpEntryStore {
  const store = backend.open("session-mcp-entries", {
    schema: entriesSchema,
    initial: () => null,
  });
  return {
    set(entries) {
      store.write([...entries]);
    },
    written: () => store.read() !== null,
    sessionServers(ref, token) {
      const entries = [...(store.read() ?? [])].sort(
        (a, b) =>
          Number(b.name === PLATFORM_MCP_ENTRY_NAME) -
          Number(a.name === PLATFORM_MCP_ENTRY_NAME),
      );
      return entries.map((entry) => {
        const session =
          entry.name === PLATFORM_MCP_ENTRY_NAME
            ? [{ name: SESSION_REF_HEADER, value: ref }]
            : token && entry.carriesSessionToken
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
