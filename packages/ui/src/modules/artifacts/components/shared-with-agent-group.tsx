import type { SharedArtifact } from "api-server-api";

import { Tooltip } from "@/components/ui/tooltip";
import { treeIndent } from "@/components/ui/tree-guide";
import { clickableProps } from "@/lib/clickable";
import { cn } from "@/lib/utils";

import { ArtifactIcon, ArtifactInteractiveBadge } from "./artifact-badges.js";
import { SidebarFolderGroup } from "./sidebar-folder-group.js";

function from(artifact: SharedArtifact): string {
  return (
    [artifact.agentName, artifact.opensInApp ? null : artifact.ownerName]
      .filter((name) => name !== null)
      .join(", ") || "someone"
  );
}

function hintOf(artifact: SharedArtifact): string {
  const may = artifact.canEdit
    ? "This agent can read it and publish new versions."
    : "This agent can read it.";
  return artifact.opensInApp
    ? may
    : `${may} It belongs to someone else, so ask the agent about it.`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The artifacts other Agents share with the Agent
 * whose chat is open, as a group of its Artifacts list. One this person may
 * open opens beside the chat like any other; one of another owner is only
 * named, because the share is the Agent's and not theirs.
 */
export function SharedWithAgentGroup({
  artifacts,
  openArtifactId,
  onOpen,
  collapsed,
  onToggle,
}: {
  artifacts: readonly SharedArtifact[];
  openArtifactId: string | null;
  onOpen: (id: string) => void;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <SidebarFolderGroup
      folderId={null}
      label="Shared with this agent"
      count={artifacts.length}
      collapsed={collapsed}
      onToggle={onToggle}
      testId="artifacts-shared-with-agent"
    >
      {artifacts.map((artifact) => (
        <Tooltip key={artifact.id} content={hintOf(artifact)}>
          <div
            {...(artifact.opensInApp
              ? clickableProps(() => onOpen(artifact.id))
              : {})}
            className={cn(
              "flex h-8 w-full items-center gap-1.5 pr-3 text-left text-sm text-muted-foreground",
              artifact.opensInApp &&
                "cursor-pointer transition-colors hover:bg-muted",
              artifact.id === openArtifactId && "bg-muted text-foreground",
            )}
            style={{ paddingLeft: treeIndent(1) }}
          >
            <ArtifactIcon icon={artifact.icon} />
            <span className="min-w-12 flex-1 truncate">{artifact.title}</span>
            {artifact.interactive && <ArtifactInteractiveBadge />}
            <span className="max-w-40 shrink-0 truncate text-xs">
              by {from(artifact)}
            </span>
          </div>
        </Tooltip>
      ))}
    </SidebarFolderGroup>
  );
}
