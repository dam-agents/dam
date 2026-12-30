import type { SessionRepository } from "agent-runtime-api";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

import { AgentLink } from "../../agents/components/agent-link.js";
import { repositoryShortName } from "../lib/pull-request-links.js";
import { pullRequestStatus } from "../lib/pull-request-state.js";

const SHOWN_REPOSITORIES = 3;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the repositories of a session in its sidebar
 * row. The address of a pull request comes from the Agent's own machine, so
 * its link follows the mark of the Agent whose content scope it is shown
 * in, as a link in a chat does; with no scope it asks before it opens.
 */
export function SessionRepositoryBadges({
  repositories,
}: {
  repositories: readonly SessionRepository[];
}) {
  const shown = repositories.slice(0, SHOWN_REPOSITORIES);
  const hidden = repositories.length - shown.length;

  return (
    <span
      className="flex min-w-0 flex-wrap items-center gap-1"
      aria-label="Repositories this session has pull requests in"
    >
      {shown.map((repository) => {
        const status = repository.pullRequest
          ? pullRequestStatus(repository.pullRequest)
          : null;
        return (
          <Badge
            key={repository.path}
            variant={status?.variant ?? "muted"}
            size="sm"
            className="max-w-full gap-1"
            title={[
              `${repository.name}${repository.branch ? ` · ${repository.branch}` : ""}`,
              repository.path,
              ...(repository.pullRequest && status?.label
                ? [
                    `Pull request #${repository.pullRequest.number}: ${status.label}`,
                  ]
                : []),
            ].join("\n")}
          >
            <span className="truncate">
              {repositoryShortName(repository.name)}
            </span>
            {repository.pullRequest && (
              <span
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <AgentLink
                  href={repository.pullRequest.url}
                  className={cn(
                    "cursor-pointer hover:underline",
                    !status?.label && "text-accent",
                    status?.struck && "line-through",
                  )}
                >
                  #{repository.pullRequest.number}
                </AgentLink>
              </span>
            )}
          </Badge>
        );
      })}
      {hidden > 0 && (
        <Badge variant="muted" size="sm">
          +{hidden}
        </Badge>
      )}
    </span>
  );
}
