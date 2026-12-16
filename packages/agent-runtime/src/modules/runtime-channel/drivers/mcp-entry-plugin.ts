import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  PLATFORM_MCP_ENTRY_NAME,
  SESSION_REF_HEADER,
  SESSION_TOKEN_HEADER,
  type Plugin,
} from "agent-runtime-api";
import { parseFile } from "../infrastructure/file-codec.js";
import { applyFiles, type FileDesired } from "../infrastructure/file-ops.js";
import {
  openJsonFile,
  type DocumentStore,
} from "../../../core/document-store.js";
import { expandHome } from "../../../core/expand-home.js";
import { contributionPlugin } from "../infrastructure/plugin-registry.js";

const IMPL_NAME = "mcp-entry";
const DEFAULT_KEY_PATH = "mcpServers";
const DEFAULT_HEADERS_KEY = "headers";

const stateSchema = z.object({
  installed: z.array(z.string()).catch([]).default([]),
});

const toolTimeoutSchema = z.object({
  key: z.string().min(1),
  unit: z.enum(["seconds", "milliseconds"]),
});

function ownedKeys(
  urlKey: string | undefined,
  headersKey: string | undefined,
  toolTimeoutKey: string | undefined,
): string[] {
  return [
    headersKey ?? DEFAULT_HEADERS_KEY,
    ...(urlKey ? [urlKey] : ["type", "url"]),
    ...(toolTimeoutKey ? [toolTimeoutKey] : []),
  ];
}

function toolTimeoutOf(
  binding: z.infer<typeof toolTimeoutSchema> | undefined,
  seconds: number | undefined,
): Record<string, number> {
  if (!binding || seconds === undefined) return {};
  return {
    [binding.key]: binding.unit === "milliseconds" ? seconds * 1000 : seconds,
  };
}

const bindingSchema = z
  .object({
    impl: z.literal(IMPL_NAME),
    path: z.string().min(1),
    format: z.enum(["json", "toml"]).default("json"),
    keyPath: z.string().optional(),
    urlKey: z.string().min(1).optional(),
    headersKey: z.string().min(1).optional(),
    extraFields: z.record(z.string(), z.string()).optional(),
    sessionRef: z.string().min(1).optional(),
    sessionToken: z.string().min(1).optional(),
    toolTimeout: toolTimeoutSchema.optional(),
  })
  .superRefine((b, ctx) => {
    const reserved = new Set(
      ownedKeys(b.urlKey, b.headersKey, b.toolTimeout?.key),
    );
    for (const key of Object.keys(b.extraFields ?? {})) {
      if (reserved.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["extraFields", key],
          message: `"${key}" is built by the driver and cannot be set via extraFields`,
        });
      }
    }
  });

/* UNIT_BOUNDARY_DESCRIPTION: writes the MCP entries of a harness's config file. With `sessionRef` and `sessionToken` bindings, as Pi's, the platform's own entry carries the Session reference header, and each entry marked to carry the Session token (`carriesSessionToken`) the Session token header instead, each written as the variable each harness process of a Session is started with, so each call names its Session; the gateway removes both before such a Connection's call goes upstream. An entry without the mark gets neither header. `onEntries` hears every entry it wrote, with its own headers and its mark, for the Sessions that carry them in their session/new. */
export function createMcpEntryPlugin(deps?: {
  onEntries?: (
    entries: {
      name: string;
      url: string;
      headers?: Record<string, string>;
      carriesSessionToken?: boolean;
    }[],
  ) => void;
}): Plugin {
  return contributionPlugin(IMPL_NAME, "mcp-entry", (binding) => {
    const parsed = bindingSchema.safeParse(binding);
    if (!parsed.success) {
      throw new Error(
        `plugin "${IMPL_NAME}" invalid binding: ${parsed.error.message}`,
      );
    }
    const {
      path,
      format,
      keyPath,
      urlKey,
      headersKey,
      extraFields,
      sessionRef,
      sessionToken,
      toolTimeout,
    } = parsed.data;
    const effectiveKey = keyPath ?? DEFAULT_KEY_PATH;
    const effectiveHeadersKey = headersKey ?? DEFAULT_HEADERS_KEY;
    let stateStore: DocumentStore<z.infer<typeof stateSchema>> | undefined;

    return async (contributions, ctx) => {
      stateStore ??= openJsonFile(
        join(ctx.pluginStateDir, "mcp-entry-state.json"),
        { schema: stateSchema, initial: () => ({ installed: [] }) },
      );
      const installed = new Set(stateStore.read().installed);

      const entries: Record<string, unknown> = {};
      const sessionEntries: {
        name: string;
        url: string;
        headers?: Record<string, string>;
        carriesSessionToken?: boolean;
      }[] = [];
      for (const c of contributions) {
        if (c.kind !== "mcp-entry") continue;
        sessionEntries.push({
          name: c.name,
          url: c.url,
          ...(c.headers ? { headers: c.headers } : {}),
          ...(c.carriesSessionToken ? { carriesSessionToken: true } : {}),
        });
        const headers = withSessionHeader(
          c.headers,
          c.name === PLATFORM_MCP_ENTRY_NAME
            ? headerOf(SESSION_REF_HEADER, sessionRef)
            : c.carriesSessionToken
              ? headerOf(SESSION_TOKEN_HEADER, sessionToken)
              : undefined,
        );
        entries[c.name] = {
          ...(urlKey ? { [urlKey]: c.url } : { type: "http", url: c.url }),
          ...(headers ? { [effectiveHeadersKey]: headers } : {}),
          ...toolTimeoutOf(toolTimeout, c.toolTimeoutSeconds),
          ...extraFields,
        };
      }
      const names = Object.keys(entries);
      const targetPath = expandHome(path, ctx.agentHome);

      const segs = effectiveKey.split(".");
      const next = { ...readKeyedObject(targetPath, format, segs) };
      for (const name of installed) {
        if (!(name in entries)) delete next[name];
      }
      Object.assign(next, entries);

      ctx.log(
        `desired entries (${names.length}): ${names.length === 0 ? "<none>" : names.join(", ")}; preserved ${Object.keys(next).length - names.length} other server(s)`,
      );
      const content: Record<string, unknown> = keyPath
        ? next
        : { [effectiveKey]: next };
      ctx.log(`writing → ${targetPath} (keyPath=${effectiveKey})`);
      const desired = new Map<string, FileDesired[]>([
        [
          targetPath,
          [
            {
              format,
              mergeMode: "key-targeted",
              content,
              ...(keyPath ? { keyPath } : {}),
            },
          ],
        ],
      ]);
      await applyFiles(desired as Map<string, FileDesired[] | null>, {
        agentHome: ctx.agentHome,
        log: ctx.log,
        onUnparseable: "throw",
      });
      stateStore.write({ installed: [...names].sort() });
      deps?.onEntries?.(sessionEntries);
    };
  });
}

function headerOf(
  name: string,
  value: string | undefined,
): { name: string; value: string } | undefined {
  return value === undefined ? undefined : { name, value };
}

function withSessionHeader(
  headers: Record<string, string> | undefined,
  session: { name: string; value: string } | undefined,
): Record<string, string> | undefined {
  if (!session) return headers;
  const own = Object.entries(headers ?? {}).filter(
    ([name]) =>
      name.toLowerCase() !== SESSION_REF_HEADER &&
      name.toLowerCase() !== SESSION_TOKEN_HEADER,
  );
  return { ...Object.fromEntries(own), [session.name]: session.value };
}

function readKeyedObject(
  targetPath: string,
  format: "json" | "toml",
  segs: string[],
): Record<string, unknown> {
  try {
    if (!existsSync(targetPath)) return {};
    let cur: unknown = parseFile(format, readFileSync(targetPath, "utf8"));
    for (const s of segs) {
      if (!cur || typeof cur !== "object") return {};
      cur = (cur as Record<string, unknown>)[s];
    }
    return cur && typeof cur === "object"
      ? (cur as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
