import type { ConnectionView } from "api-server-api";
import { useState } from "react";

import { useFeatures } from "../../features/api/queries.js";
import { useRotateDamConnection } from "../api/mutations.js";
import { useConnectionTemplates } from "../api/queries.js";
import type { RowMaintenanceActions } from "../components/catalog-connection-row.js";
import { isDamConnection } from "../lib/dam-connection.js";
import {
  gheSignInOfferedHosts,
  movesBetweenHosts,
  otherHosts,
} from "../lib/github-enterprise-hosts.js";
import { useReauthenticateConnection } from "./use-reauthenticate-connection.js";

export function useConnectionMaintenance() {
  const [updating, setUpdating] = useState<ConnectionView | null>(null);
  const [movingHost, setMovingHost] = useState<ConnectionView | null>(null);
  const { reauthenticate, busyId } = useReauthenticateConnection();
  const rotateKey = useRotateDamConnection();
  const hostsEnabled = useFeatures().data?.["github-enterprise-hosts"] ?? false;
  const offeredHosts = gheSignInOfferedHosts(
    useConnectionTemplates().data ?? [],
  );

  const openUpdate = (connection: ConnectionView) => {
    setMovingHost(null);
    setUpdating(connection);
  };
  const openMoveHost = (connection: ConnectionView) => {
    setUpdating(null);
    setMovingHost(connection);
  };

  const moveHostAction = (
    connection: ConnectionView,
  ): Pick<RowMaintenanceActions, "onMoveHost"> =>
    movesBetweenHosts(connection) &&
    (hostsEnabled || connection.retiredHost) &&
    otherHosts(offeredHosts, connection).length > 0
      ? { onMoveHost: () => openMoveHost(connection) }
      : {};

  const signInActions = (
    connection: ConnectionView,
  ): RowMaintenanceActions => ({
    ...(connection.status !== "disconnected"
      ? { onReauthenticate: () => void reauthenticate(connection) }
      : {}),
    busy: busyId === (connection.parentId ?? connection.id),
  });

  const rowActions = (
    connection: ConnectionView,
  ): RowMaintenanceActions | undefined => {
    if (isDamConnection(connection))
      return {
        onRotateKey: () => rotateKey.mutate({ id: connection.id }),
        busy: rotateKey.isPending,
      };
    switch (connection.authKind) {
      case "oauth":
        if (connection.parentId) return signInActions(connection);
        return {
          ...signInActions(connection),
          ...moveHostAction(connection),
          ...(connection.hasClientSecret
            ? { onUpdateCredential: () => openUpdate(connection) }
            : {}),
        };
      case "header":
        if (connection.disabledReason) return undefined;
        return { onUpdateCredential: () => openUpdate(connection) };
      case "client-credentials":
      case "sigv4":
        return { onUpdateCredential: () => openUpdate(connection) };
      case "github-app":
        if (connection.isParent)
          return { onUpdateCredential: () => openUpdate(connection) };
        if (connection.parentId) return undefined;
        return { onUpdateCredential: () => openUpdate(connection) };
      case "none":
        return undefined;
    }
  };

  return {
    rowActions,
    updating,
    closeUpdate: () => setUpdating(null),
    movingHost: movingHost
      ? {
          connection: movingHost,
          hosts: otherHosts(offeredHosts, movingHost),
          onMoved: (connection: ConnectionView) => {
            setMovingHost(null);
            void reauthenticate(connection);
          },
        }
      : null,
    closeMoveHost: () => setMovingHost(null),
  };
}
