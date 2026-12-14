import { connectionCredentialChangedEventPayload } from "agent-runtime-api";
import { eventPlugin } from "../infrastructure/plugin-registry.js";

const KIND = "connection-credential-changed";

/**
 * UNIT_BOUNDARY_DESCRIPTION: a Connection's credential was replaced, so the
 * model catalog lists that provider's models again now instead of waiting out
 * its retry. The event names the Connection and carries no credential; the
 * listing is started, not awaited, because the state apply that brings the
 * event must not wait for a gateway round trip.
 */
export function createConnectionCredentialChangedPlugin(deps: {
  refresh: (connectionId: string) => Promise<void>;
}) {
  return eventPlugin(KIND, KIND, async (payload) => {
    const { connectionId } =
      connectionCredentialChangedEventPayload.parse(payload);
    void deps.refresh(connectionId);
  });
}
