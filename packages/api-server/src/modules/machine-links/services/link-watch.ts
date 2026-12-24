import { getLogger } from "../../../core/logger.js";
import type { RunnerEndpoint } from "../../agents/infrastructure/runner-endpoint.js";
import type { OpenLink } from "../infrastructure/runner-links.js";

/* UNIT_BOUNDARY_DESCRIPTION: how often every open link is decided again, the same minute a socket through the api-server is held to. */
export const LINK_RECHECK_MS = 60_000;

/* UNIT_BOUNDARY_DESCRIPTION: the longest one step of a sweep may take: the list of runners, and one decision. A step that takes longer has failed, so a call that never answers cannot hold the watch still. */
export const LINK_STEP_DEADLINE_MS = 10_000;

/* UNIT_BOUNDARY_DESCRIPTION: how many runners one sweep talks to at a time. */
const RUNNERS_AT_ONCE = 8;

export interface LinkWatchDeps {
  runners: () => Promise<RunnerEndpoint[]>;
  openLinks: (runner: RunnerEndpoint) => Promise<OpenLink[]>;
  close: (runner: RunnerEndpoint, ids: readonly string[]) => Promise<number>;
  /* UNIT_BOUNDARY_DESCRIPTION: the access decision's answer for one open link now. It answers false when it cannot tell. */
  stillAllowed: (link: OpenLink) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: calls back whenever an API key is revoked or its switches change, until the returned function is called. */
  keyRevoked: (onRevoked: () => void) => () => void;
  stepDeadlineMs?: number;
}

export interface LinkWatch {
  /* UNIT_BOUNDARY_DESCRIPTION: decides every open link of every runner once, and closes the ones no longer allowed. */
  sweep: () => Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: sweeps every LINK_RECHECK_MS, and at once when a key is revoked, until the returned function is called. */
  start: () => () => void;
}

/* UNIT_BOUNDARY_DESCRIPTION: a promise's answer, or a failure once the deadline has passed without one. */
function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} did not answer within ${ms} ms`)),
      ms,
    );
    timer.unref();
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: what a link's decision depends on: the dialing Agent, the target and the key. Links that share all three share one answer. */
const decidedBy = (link: OpenLink) =>
  JSON.stringify([link.dialer, link.target, link.key]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: Keeps a link between machines only as long as
 * the access decision allows it. A link opens on a ticket, and from then on
 * the runner holds it open; this asks every runner for its open links and
 * puts each to the same decision that gave its ticket, with the same Agent
 * and the same key. A link the decision no longer allows is closed on its
 * runner, and so is one the decision could not be made for, or was not made
 * for within the deadline. A runner that cannot be reached keeps its links
 * until it can: closing is the only thing this does to a link, and it never
 * opens or extends one. One runner's failure does not stop the others.
 * The decision is asked once for each distinct dialer, target and key, one
 * after another, so a machine that holds many links costs one decision.
 * Sweeps do not overlap: a request for one while one runs is answered by one
 * more run after it, and every step has a deadline, so a sweep always ends.
 * A runner that fails is tried again on every sweep, but its failure is
 * logged as a warning once for each reason, and again only when the reason
 * changes or after it recovered: a runner whose Service is gone, or whose
 * Secret holds no ticket key, fails the same way every minute, and logging
 * each of those buried every other line the api-server writes.
 */
export function createLinkWatch(deps: LinkWatchDeps): LinkWatch {
  const deadline = deps.stepDeadlineMs ?? LINK_STEP_DEADLINE_MS;
  /* UNIT_BOUNDARY_DESCRIPTION: the reason each failing runner last failed for, by its URL. A runner no longer listed is forgotten, so this holds no more entries than there are runners. */
  const failing = new Map<string, string>();

  const failed = (runner: RunnerEndpoint, error: unknown): void => {
    const reason = error instanceof Error ? error.message : String(error);
    const fields = { err: error, url: runner.url };
    if (failing.get(runner.url) === reason) {
      getLogger().debug(fields, "machine_links.sweep_failed");
      return;
    }
    failing.set(runner.url, reason);
    getLogger().warn(fields, "machine_links.sweep_failed");
  };

  const answered = (runner: RunnerEndpoint): void => {
    if (!failing.delete(runner.url)) return;
    getLogger().info({ url: runner.url }, "machine_links.sweep_recovered");
  };

  const sweepRunner = async (runner: RunnerEndpoint): Promise<void> => {
    const links = await deps.openLinks(runner);
    const answers = new Map<string, boolean>();
    for (const link of links) {
      const by = decidedBy(link);
      if (answers.has(by)) continue;
      answers.set(
        by,
        await within(deps.stillAllowed(link), deadline, "the decision").catch(
          () => false,
        ),
      );
    }
    const denied = links.filter(
      (link) => answers.get(decidedBy(link)) !== true,
    );
    if (denied.length === 0) return;
    const closed = await deps.close(
      runner,
      denied.map((link) => link.id),
    );
    getLogger().info(
      {
        closed,
        links: denied.map(({ id, dialer, target }) => ({ id, dialer, target })),
      },
      "machine_links.closed",
    );
  };

  const sweepAll = async (): Promise<void> => {
    const runners = await within(deps.runners(), deadline, "the runner list");
    const listed = new Set(runners.map(({ url }) => url));
    for (const url of failing.keys()) if (!listed.has(url)) failing.delete(url);
    for (let i = 0; i < runners.length; i += RUNNERS_AT_ONCE) {
      await Promise.all(
        runners.slice(i, i + RUNNERS_AT_ONCE).map((runner) =>
          sweepRunner(runner).then(
            () => answered(runner),
            (error: unknown) => failed(runner, error),
          ),
        ),
      );
    }
  };

  let running: Promise<void> | null = null;
  let again = false;
  const sweep = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    const run = (async () => {
      try {
        do {
          again = false;
          await sweepAll().catch((error: unknown) => {
            getLogger().warn({ err: error }, "machine_links.sweep_failed");
          });
        } while (again);
      } finally {
        running = null;
      }
    })();
    running = run;
    return run;
  };

  return {
    sweep,
    start: () => {
      const timer = setInterval(() => void sweep(), LINK_RECHECK_MS);
      timer.unref();
      const unwatch = deps.keyRevoked(() => void sweep());
      return () => {
        clearInterval(timer);
        unwatch();
      };
    },
  };
}
