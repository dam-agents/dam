import type { ProfileWithUsage } from "api-server-api";
import { PROFILE_NAME_MAX_LENGTH } from "api-server-api";
import { useState } from "react";

import { RenameDialog } from "@/components/rename-dialog";

import { useUpdateProfile } from "../api/mutations.js";

/** UNIT_BOUNDARY_DESCRIPTION: a profile's new name; Save waits for a name that differs from the current one, and the server's refusal stays in the dialog until the name is edited. */
export function RenameProfileDialog({
  profile,
  onClose,
}: {
  profile: ProfileWithUsage;
  onClose: () => void;
}) {
  const update = useUpdateProfile({ silent: true });
  const [name, setName] = useState(profile.name);
  const trimmed = name.trim();
  const unchanged = trimmed === "" || trimmed === profile.name;
  const save = () => {
    if (unchanged || update.isPending) return;
    update.mutate({ id: profile.id, name: trimmed }, { onSuccess: onClose });
  };
  return (
    <RenameDialog
      size="sm"
      title="Rename profile"
      fieldLabel="Name"
      value={name}
      onChange={(nextValue) => {
        setName(nextValue);
        if (update.isError) update.reset();
      }}
      onSubmit={save}
      onClose={onClose}
      pending={update.isPending}
      disabled={unchanged}
      error={update.error?.message}
      inputProps={{
        "aria-label": "Profile name",
        maxLength: PROFILE_NAME_MAX_LENGTH,
        autoFocus: true,
        onFocus: (e) => e.currentTarget.select(),
      }}
    />
  );
}
