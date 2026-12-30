import { DialogBody, DialogHeader, Modal } from "../../../components/modal.js";
import { useAgent } from "../../agents/api/queries.js";
import { RestrictedModelsNote } from "../../agents/components/restricted-models-note.js";
import { useGrantProvider } from "../../sessions/api/session-pair.js";
import { ProviderSection } from "./provider-section.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The prompt for an agent that holds no provider.
 * Its first message would run with no model key, so the provider the user
 * connects here — or picks among those already connected — is attached to
 * that agent, and the prompt closes. A Restricted Agent is offered only the
 * providers that can serve an In-house Model.
 */
export function ProviderSettingsModal({
  agentId,
  onClose,
}: {
  agentId: string | null;
  onClose: () => void;
}) {
  const { grant } = useGrantProvider(agentId);
  const restricted = useAgent(agentId)?.restricted === true;
  return (
    <Modal onClose={onClose}>
      <DialogHeader
        title="Connect an LLM provider"
        subtitle="Agents need one to reach any models. You can change this later in Settings."
        onClose={onClose}
      />
      <DialogBody>
        <RestrictedModelsNote agentId={agentId} className="pb-3" />
        <ProviderSection
          inHouseOnly={restricted}
          onConnected={
            agentId
              ? (id) => {
                  void grant(id);
                  onClose();
                }
              : undefined
          }
        />
      </DialogBody>
    </Modal>
  );
}
