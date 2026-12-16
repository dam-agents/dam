import { environmentNameSchema, type EnvironmentView } from "api-server-api";
import { useState } from "react";

import { RenameDialog } from "@/components/rename-dialog";
import { emitToast } from "@/lib/toast";

import { useRenameEnvironment } from "../api/mutations.js";

const NAME_RULE =
  "Use lowercase letters, digits and hyphens, at most 24 characters, starting and ending with a letter or digit.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A person renames an App. The new name follows the
 * rule the agent's names follow, checked as they type, and the App keeps its
 * address.
 */
export function EnvironmentRenameDialog({
  environment,
  onClose,
}: {
  environment: EnvironmentView;
  onClose: () => void;
}) {
  const [name, setName] = useState(environment.name);
  const rename = useRenameEnvironment();
  const valid = environmentNameSchema.safeParse(name).success;

  const save = () => {
    if (rename.isPending || !valid) return;
    if (name === environment.name) return onClose();
    rename.mutate(
      { id: environment.id, name },
      {
        onSuccess: () => {
          emitToast({
            kind: "success",
            message: `${environment.name} is now ${name}.`,
          });
          onClose();
        },
      },
    );
  };

  return (
    <RenameDialog
      title={`Rename App “${environment.name}”`}
      fieldLabel="Name"
      value={name}
      onChange={setName}
      onSubmit={save}
      onClose={onClose}
      pending={rename.isPending}
      disabled={!valid}
      hint="Its address stays the same."
      error={valid ? undefined : NAME_RULE}
      inputProps={{
        autoFocus: true,
        "aria-invalid": !valid,
        "data-testid": "environment-rename-input",
      }}
    />
  );
}
