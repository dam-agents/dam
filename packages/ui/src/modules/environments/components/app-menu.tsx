import {
  Asleep,
  Awake,
  Calendar,
  Edit,
  TrashCan,
  Upload,
  UserMultiple,
} from "@carbon/icons-react";
import type { EnvironmentView } from "api-server-api";

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { HOVER_ACTION } from "@/components/ui/hover-action";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";
import { emitToast } from "@/lib/toast";

import { useStore } from "../../../store.js";
import {
  useDeleteEnvironment,
  useSetEnvironmentAwake,
  useUpdateEnvironment,
} from "../api/mutations.js";
import { keptAwake } from "../lib/environment-list.js";

// UNIT_BOUNDARY_DESCRIPTION: an App card's menu: share it, publish a Preview, set its expiry, rename it, keep it awake or let it sleep again, and delete it after a confirmation.
export function AppMenu({
  environment,
  onShare,
  onSetExpiry,
  onRename,
}: {
  environment: EnvironmentView;
  onShare: (environment: EnvironmentView) => void;
  onSetExpiry: (environment: EnvironmentView) => void;
  onRename: (environment: EnvironmentView) => void;
}) {
  const showConfirm = useStore((s) => s.showConfirm);
  const remove = useDeleteEnvironment();
  const setAwake = useSetEnvironmentAwake();
  const publish = useUpdateEnvironment();
  const awake = keptAwake(environment);

  const handleDelete = async () => {
    if (
      await showConfirm(
        "Its machine and disk are deleted, and its addresses stop answering. The agent can create it again.",
        `Delete App “${environment.name}”?`,
        { kind: "destructive", confirmLabel: "Delete App" },
      )
    )
      remove.mutate({ id: environment.id });
  };

  return (
    <RowActionsMenu
      label={`Actions for ${environment.name}`}
      testId="environment-actions"
      dense
      className={HOVER_ACTION}
      disabled={remove.isPending}
    >
      {!environment.panelOnly && (
        <>
          <DropdownMenuItem onSelect={() => onShare(environment)}>
            <UserMultiple size={14} />
            Share
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      {environment.expiresAt !== null && (
        <DropdownMenuItem
          disabled={publish.isPending}
          onSelect={() =>
            publish.mutate(
              { id: environment.id, expiresAt: "never" },
              {
                onSuccess: () =>
                  emitToast({
                    kind: "success",
                    message: `${environment.name} is published: it is kept until you or the agent delete it.`,
                  }),
              },
            )
          }
        >
          <Upload size={14} />
          Publish
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => onSetExpiry(environment)}>
        <Calendar size={14} />
        Set expiration
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onRename(environment)}>
        <Edit size={14} />
        Rename
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={setAwake.isPending}
        onSelect={() => setAwake.mutate({ id: environment.id, awake: !awake })}
      >
        {awake ? <Asleep size={14} /> : <Awake size={14} />}
        {awake ? "Let it sleep when idle" : "Keep awake"}
      </DropdownMenuItem>
      <DropdownMenuItem tone="danger" onSelect={() => void handleDelete()}>
        <TrashCan size={14} />
        Delete App
      </DropdownMenuItem>
    </RowActionsMenu>
  );
}
