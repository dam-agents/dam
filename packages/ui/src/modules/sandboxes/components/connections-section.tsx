import { type ReactNode, useMemo, useState } from "react";

import { getBrand } from "../../../brand.js";
import { useStore } from "../../../store.js";
import { useAgent } from "../../agents/api/queries.js";
import { OwnerOnlyNotice } from "../../agents/components/owner-only-notice.js";
import { SubAgentCopyNotice } from "../../agents/components/sub-agent-copy-notice.js";
import { SubAgentReachNotice } from "../../agents/components/sub-agent-parent-notice.js";
import { ownerName } from "../../agents/lib/agent-permissions.js";
import { RESTRICTED_CONNECTIONS_NOTE } from "../../agents/lib/restricted-agent-copy.js";
import { useSetPreferredConnection } from "../../connections/api/mutations.js";
import { useRestrictedOffer } from "../../connections/api/queries.js";
import { ConnectionAudienceNotice } from "../../connections/components/connection-audience-notice.js";
import { ConnectionAudienceSentence } from "../../connections/components/connection-audience-sentence.js";
import { ConnectionCatalogModal } from "../../connections/components/connection-catalog-modal.js";
import { useCatalogGroups } from "../../connections/hooks/use-catalog-groups.js";
import {
  catalogRowScope,
  useGrantRowScope,
} from "../../connections/hooks/use-grant-row-scope.js";
import { useGrantScopeAgent } from "../../connections/hooks/use-grant-scope-agent.js";
import {
  damAudienceSentence,
  grantActsAsOwner,
} from "../../connections/lib/dam-connection.js";
import { SatellitesGroup } from "../../satellites/components/satellites-group.js";
import { useAgentSatellites } from "../../satellites/hooks/use-agent-satellites.js";
import { useAgentConnectionGrants } from "../hooks/use-agent-connection-grants.js";
import { excludeProviderConnections } from "../lib/provider-connections.js";
import { GrantedConnectionsPanel } from "./granted-connections-panel.js";
import type { SectionHeaderSlot } from "./sandbox-home-header.js";

interface Props {
  agentId: string;
  oauthReturnView: string;
  header: SectionHeaderSlot;
  leading?: ReactNode;
  onGoToChannels?: () => void;
}

export function ConnectionsSection({
  agentId,
  oauthReturnView,
  header,
  leading,
  onGoToChannels,
}: Props) {
  const {
    granted,
    grantedIds,
    grants,
    managesConnections,
    editors,
    audience,
    sharing: shareConfirm,
    toggleGrant,
    revokeGrants,
  } = useAgentConnectionGrants(agentId);
  const agent = useAgent(agentId);
  const access = agent?.access;
  const setPreferred = useSetPreferredConnection();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const catalogScope = catalogRowScope(useGrantRowScope(grants));
  const scopeAgent = useGrantScopeAgent(agentId);
  const openAgentSettings = useStore((st) => st.openAgentSettings);
  const satellites = useAgentSatellites(agentId);
  const restrictedOffer = useRestrictedOffer(agentId);

  const listed = useMemo(() => excludeProviderConnections(granted), [granted]);
  const { populated: groups, templateById } = useCatalogGroups(listed);

  return (
    <>
      {header()}
      <SubAgentCopyNotice
        agentId={agentId}
        section="connections"
        className="mb-6"
      />
      <SubAgentReachNotice
        agentId={agentId}
        section="connections"
        className="mb-6"
      />
      {access && !managesConnections && (
        <OwnerOnlyNotice
          title="Only the owner changes connections."
          testId="connections-owner-only"
          className="mb-6"
        >
          This agent acts as {ownerName(access)} through them. Ask them to add
          one, remove one, or re-authenticate an expired one.
        </OwnerOnlyNotice>
      )}
      {listed.some((c) => grantActsAsOwner(c, grants.get(c.id)?.scope)) && (
        <ConnectionAudienceNotice
          className="mb-6"
          testId="connections-dam-notice"
        >
          {damAudienceSentence(getBrand().name, "anyone who can drive it")}
        </ConnectionAudienceNotice>
      )}
      {editors.length > 0 && (
        <ConnectionAudienceNotice
          className="mb-6"
          testId="connections-editors-notice"
        >
          <ConnectionAudienceSentence
            audience={audience}
            uses="these connections"
          />
        </ConnectionAudienceNotice>
      )}
      {agent?.restricted && (
        <ConnectionAudienceNotice
          className="mb-6"
          testId="connections-restricted-notice"
        >
          {RESTRICTED_CONNECTIONS_NOTE}
        </ConnectionAudienceNotice>
      )}
      {leading}
      <GrantedConnectionsPanel
        readOnly={!managesConnections}
        groups={groups}
        granted={granted}
        templateById={templateById}
        onToggleGrant={toggleGrant}
        onOpenCatalog={() => setCatalogOpen(true)}
        grants={grants}
        onPreferConnection={(connectionId) =>
          setPreferred.mutate({ agentId, connectionId })
        }
        preferPending={setPreferred.isPending}
        toolAccessFor={scopeAgent}
        extraGroups={
          managesConnections &&
          satellites.granted.length > 0 && (
            <SatellitesGroup
              satellites={satellites.granted}
              showCount
              grant={(s) => ({
                ...satellites.grantControls(s),
                actionHidden: true,
              })}
            />
          )
        }
      />
      {catalogOpen && managesConnections && (
        <ConnectionCatalogModal
          onGoToChannels={() => {
            setCatalogOpen(false);
            if (onGoToChannels) onGoToChannels();
            else openAgentSettings(agentId, "channels");
          }}
          onClose={() => setCatalogOpen(false)}
          sandbox={{
            grantedIds,
            onToggleGrant: toggleGrant,
            onRevoke: revokeGrants,
            ...(catalogScope ? { grantScope: catalogScope } : {}),
            ...(scopeAgent ? { scopeFor: scopeAgent } : {}),
            restrictedOffer,
          }}
          sharing={shareConfirm}
          {...(agent?.restricted === true
            ? {}
            : { satelliteGrant: satellites.grantControls })}
          oauthReturnView={oauthReturnView}
        />
      )}
    </>
  );
}
