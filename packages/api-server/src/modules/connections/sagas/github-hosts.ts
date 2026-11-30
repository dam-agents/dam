import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import type { GitHubHostBackfill } from "../services/connections-service.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a github.com Connection keeps the injections it
 * was made with, so a host its Template injects on since then, such as
 * `uploads.github.com`, gets the placeholder token and a 401 from GitHub. At
 * boot every user holding a github.com Connection has the missing hosts added
 * once, and a user whose sweep fails does not stop the others.
 */
export async function sweepGitHubHosts(
  owners: () => Promise<string[]>,
  backfillFor: (owner: string) => GitHubHostBackfill,
): Promise<void> {
  for (const owner of await owners()) {
    try {
      await backfillFor(owner).addMissingGitHubHosts();
    } catch (err) {
      getLogger().error(
        { owner, reason: formatError(err) },
        "connections.github_hosts_backfill_failed",
      );
    }
  }
}
