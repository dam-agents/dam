// TEST_OVERVIEW: `dam import` uploads a bundle of the user's files with their bearer token, so the upload stays on the endpoint it names: a redirect is refused and the server it names is never sent the bundle.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildImportCommand } from "../modules/import/commands/import.js";
import type { PackedBundle } from "../modules/import/infrastructure/bundle-builder.js";
import { EXIT_RUNTIME_FAILURE } from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const AGENT: AgentView = {
  id: "agent-0000000000000001",
  name: "demo",
  templateId: "claude-code",
  image: "",
  state: "running",
  channels: [],
};

const closers: (() => Promise<void>)[] = [];
const homedirs: string[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const home of homedirs.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

async function listen(
  handle: (
    req: IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server: Server = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => handle(req, res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function packedBundle(): Promise<PackedBundle> {
  const dir = await mkdtemp(join(tmpdir(), "dam-import-"));
  homedirs.push(dir);
  const tmpPath = join(dir, "bundle.tar.gz");
  await writeFile(tmpPath, "bundle bytes");
  return { tmpPath, byteLength: 12, cleanup: async () => {} };
}

function importCommand(host: string, packed: PackedBundle) {
  return buildImportCommand({
    compatService: {
      check: async () =>
        ok({
          kind: "ok" as const,
          localCli: "1.0.0",
          serverVersion: "1.0.0",
          serverMinClient: undefined,
          serverRecommendedClient: undefined,
        }),
    },
    configService: {
      getResolved: async () => ok({ server: host }),
      set: vi.fn(),
    },
    tokenProvider: { getValidAccessToken: async () => ok("AT-1") },
    createAgentService: () =>
      ({ get: async () => ok(AGENT) }) as unknown as AgentService,
    bundleBuilder: { pack: async () => ok(packed) },
  });
}

describe("dam import", () => {
  // TEST_SCENARIO: the api-server answers the import POST with a redirect. The upload carries the user's files and their bearer, so it fails instead of replaying both to the server the redirect names.
  it("refuses a redirect on the bundle upload", async () => {
    const asked: string[] = [];
    const elsewhere = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ filesWritten: 1, bytes: 12, durationMs: 1 }));
    });
    const moved = await listen((_req, res) => {
      res.writeHead(307, { location: `${elsewhere}/api/import` });
      res.end();
    });
    const packed = await packedBundle();

    await runCommand(
      importCommand(moved, packed),
      [AGENT.id, packed.tmpPath, "--yes"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(commandOutput.stderr).toContain("error: ");
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: an api-server that answers the upload itself reports the import, which is the path an install that did not move keeps.
  it("uploads the bundle to the configured server", async () => {
    const asked: string[] = [];
    const host = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ filesWritten: 1, bytes: 12, durationMs: 1 }));
    });
    const packed = await packedBundle();

    const out = await runCommand(importCommand(host, packed), [
      AGENT.id,
      packed.tmpPath,
      "--yes",
    ]);

    expect(asked).toEqual([`/api/agents/${AGENT.id}/import`]);
    expect(out).toContain("Imported 1 files");
  });
});
