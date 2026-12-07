import type { Connection, ConnectionToolAccess } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: whether a Connection's stored tool list predates the descriptions the api-server keeps: its last read succeeded and stored tools, and none of them has a description. A list never read, one whose last read failed, and one that already holds a description are not. */
export function lacksToolDescriptions(conn: Connection): boolean {
  const access = conn.toolAccess;
  if (!access?.tools || access.tools.length === 0) return false;
  if (access.listError !== null) return false;
  return access.tools.every((tool) => tool.description === undefined);
}

export interface ToolDescriptionBackfillResult {
  readonly refreshed: number;
  readonly failed: number;
}

export interface ToolDescriptionBackfill {
  runOnce(): Promise<ToolDescriptionBackfillResult>;
}

const PAUSE_MS = 500;

/* UNIT_BOUNDARY_DESCRIPTION: the one-time read, after the api-server starts, of the tool list of every MCP Connection stored before tool descriptions were kept, so Sentry decides from what each tool does and not from its name alone. It goes one Connection at a time with a short pause between them, through the same path as the Refresh button, so a read sets `listedAt` and a failure keeps the old tools and sets `listError`, as Refresh does. It runs once per process: a second call answers the first one's result. It logs how many it refreshed and how many failed, never a credential. */
export function createToolDescriptionBackfill(deps: {
  connections: () => Promise<readonly Connection[]>;
  refresh: (conn: Connection) => Promise<ConnectionToolAccess>;
  log: (message: string) => void;
  pauseMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): ToolDescriptionBackfill {
  const pauseMs = deps.pauseMs ?? PAUSE_MS;
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let run: Promise<ToolDescriptionBackfillResult> | undefined;

  async function backfill(): Promise<ToolDescriptionBackfillResult> {
    const due = (await deps.connections()).filter(lacksToolDescriptions);
    let refreshed = 0;
    let failed = 0;
    for (const [index, conn] of due.entries()) {
      if (index > 0) await sleep(pauseMs);
      try {
        const access = await deps.refresh(conn);
        if (access.listError === null) refreshed++;
        else failed++;
      } catch {
        failed++;
      }
    }
    if (due.length > 0)
      deps.log(
        `tool description backfill: ${refreshed} connection(s) refreshed, ${failed} failed`,
      );
    return { refreshed, failed };
  }

  return {
    runOnce() {
      run ??= backfill();
      return run;
    },
  };
}
