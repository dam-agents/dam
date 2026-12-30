import { openAsBlob } from "node:fs";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import {
  artifactInternalLink,
  INLINE_CONTENT_MAX_BYTES,
  type LibraryArtifact,
  type PageDataPieceInput,
} from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../../shared/exit-codes.js";
import {
  callingSession,
  NO_CALLING_SESSION,
} from "../../shared/calling-session.js";
import type { TrpcCommandDeps } from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import type { ArtifactTransfer } from "../infrastructure/transfer.js";
import { printable } from "../../shared/printable.js";

export type ArtifactCommandDeps = TrpcCommandDeps & {
  createAgentService: (host: string) => AgentService;
  transfer: ArtifactTransfer;
};

const AGENT_ID = /^agent-[0-9a-f]+$/;

const INLINE_TOTAL_MAX_BYTES = 8 * 1024 * 1024;

export function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(EXIT_INVALID_INPUT);
}

export function collect(value: string, acc: string[]): string[] {
  return [...acc, value];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent whose artifacts a command means: the
 * one `--agent` names, by name or id, or else the Agent the CLI runs in, from
 * PLATFORM_AGENT_ID, which every agent's sandbox sets. A person at their own
 * machine who names none means their whole library. The server decides what
 * the caller may reach; this only says which Agent the call names.
 */
export async function agentIdOf(
  deps: ArtifactCommandDeps,
  host: string,
  ref: string | undefined,
): Promise<string | undefined> {
  const named = ref ?? process.env.PLATFORM_AGENT_ID?.trim();
  if (!named) return undefined;
  if (AGENT_ID.test(named)) return named;
  return (await resolveAgentOrExit(deps.createAgentService(host), named, host))
    .id;
}

export async function openFileOrExit(path: string): Promise<Blob> {
  try {
    await access(path);
    return await openAsBlob(path);
  } catch (e) {
    process.stderr.write(
      `error: cannot read ${path}: ${(e as Error).message}\n`,
    );
    process.exit(EXIT_INVALID_INPUT);
  }
}

function utf8Text(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: how one file's bytes reach the library: UTF-8
 * text that fits a call goes inline, and anything else, binary or big, is
 * PUT to a short-lived upload link first and named by its reference. The
 * server's size limit is read from the link and holds before any byte moves.
 */
export interface Sender {
  send(
    fileName: string,
    file: Blob,
  ): Promise<{ content: string } | { uploadRef: string }>;
}

export function createSender(
  deps: ArtifactCommandDeps,
  trpc: TrpcClient,
  host: string,
): Sender {
  let inlined = 0;
  return {
    async send(fileName, file) {
      const fitsInline =
        file.size <= INLINE_CONTENT_MAX_BYTES &&
        inlined + file.size <= INLINE_TOTAL_MAX_BYTES;
      const text = fitsInline
        ? utf8Text(new Uint8Array(await file.arrayBuffer()))
        : null;
      if (text !== null) {
        inlined += file.size;
        return { content: text };
      }
      const ticket = await trpcCall(() =>
        trpc.artifactLibrary.uploadUrl.mutate({ fileName }),
      );
      exitOnServiceError(ticket, host);
      const { url, uploadRef, contentType, maxBytes } = ticket.value;
      if (file.size > maxBytes)
        fail(
          `${fileName} is ${String(file.size)} bytes; the library takes at most ${String(maxBytes)}`,
        );
      try {
        await deps.transfer.put(url, file, contentType);
      } catch (e) {
        process.stderr.write(
          `error: uploading ${fileName} failed: ${(e as Error).message}\n`,
        );
        process.exit(EXIT_RUNTIME_FAILURE);
      }
      return { uploadRef };
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the page data pieces `name=path` arguments name, each read from its file and sent inline or by upload. */
export async function piecesOf(
  specs: readonly string[],
  sender: Sender,
): Promise<PageDataPieceInput[]> {
  const pieces: PageDataPieceInput[] = [];
  for (const spec of specs) {
    const at = spec.indexOf("=");
    if (at <= 0 || at === spec.length - 1)
      fail(
        `a piece is <name>=<path>, as in data/costs.json=./costs.json, not "${spec}"`,
      );
    const name = spec.slice(0, at);
    const file = await openFileOrExit(spec.slice(at + 1));
    pieces.push({ name, ...(await sender.send(name, file)) });
  }
  return pieces;
}

export function fileNameOf(path: string, override: string | undefined): string {
  return override ?? basename(path);
}

export function positiveInt(flag: string, min = 1) {
  return (value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min)
      fail(
        `${flag} takes a whole number of at least ${String(min)}, not "${value}"`,
      );
    return n;
  };
}

export const SESSION_OPTION = [
  "--session <id>",
  "the Session this version comes from (default: the calling Session's, from $PLATFORM_SESSION_ID or the variable its harness sets)",
] as const;

/* UNIT_BOUNDARY_DESCRIPTION: the Session a new version comes from: the one --session names, else the calling Session's own. It only says where the version came from; the server ties the version to it only when the artifact's own Agent holds that Session, and decides access as it would without it. With none, the version is published tied to no Session, and stderr says so. */
export function publishingSessionOf(
  named: string | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const sessionId =
    named === undefined ? callingSession(env)?.sessionId : named.trim();
  if (sessionId) return sessionId;
  process.stderr.write(
    `note: no Session id, so this version is tied to no Session: pass --session <id>, or ${NO_CALLING_SESSION}.\n`,
  );
  return undefined;
}

/* UNIT_BOUNDARY_DESCRIPTION: what a publish prints as JSON: the artifact, its in-app link, and the page check's warnings. */
export function publishedJson(
  artifact: LibraryArtifact & { pageWarnings?: string[] },
): string {
  const { pageWarnings, ...rest } = artifact;
  return `${JSON.stringify({
    ...rest,
    internal_link: artifactInternalLink(artifact.id),
    ...(pageWarnings && pageWarnings.length > 0
      ? { page_check_warnings: pageWarnings }
      : {}),
  })}\n`;
}

export function publishedText(
  verb: string,
  artifact: LibraryArtifact & { pageWarnings?: string[] },
): string {
  const lines = [
    `${verb} "${printable(artifact.title)}" (${artifact.visibility}, version ${String(artifact.version)}): ${artifactInternalLink(artifact.id)}`,
    ...(artifact.shareUrl ? [`Link: ${artifact.shareUrl}`] : []),
    ...(artifact.folderId ? [`Folder: ${artifact.folderId}`] : []),
    ...(artifact.pageWarnings ?? []).map((w) => `warning: ${w}`),
  ];
  return `${lines.join("\n")}\n`;
}
