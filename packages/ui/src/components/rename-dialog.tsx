import type { ComponentProps, KeyboardEvent, ReactNode, Ref } from "react";

import { FormField } from "@/components/form-field";
import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Input } from "@/components/ui/input";

export function isRenameSubmitKey(e: KeyboardEvent): boolean {
  return e.key === "Enter" && !e.nativeEvent.isComposing;
}

interface Props {
  title: string;
  fieldLabel: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  pending?: boolean;
  disabled?: boolean;
  size?: ComponentProps<typeof Modal>["size"];
  hint?: string;
  error?: string;
  extraFields?: ReactNode;
  inputProps?: Omit<
    ComponentProps<typeof Input>,
    "value" | "onChange" | "onKeyDown"
  > & { ref?: Ref<HTMLInputElement>; "data-testid"?: string };
}

export function RenameDialog({
  title,
  fieldLabel,
  value,
  onChange,
  onSubmit,
  onClose,
  pending = false,
  disabled,
  size,
  hint,
  error,
  extraFields,
  inputProps,
}: Props) {
  return (
    <Modal size={size} onClose={pending ? undefined : onClose}>
      <DialogHeader onClose={onClose} closeDisabled={pending} title={title} />
      <DialogBody>
        <FormField label={fieldLabel} hint={hint} error={error}>
          <Input
            {...inputProps}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (isRenameSubmitKey(e)) onSubmit();
            }}
          />
        </FormField>
        {extraFields}
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        cancelDisabled={pending}
        label="Save"
        pendingLabel="Saving…"
        pending={pending}
        disabled={disabled}
        onSubmit={onSubmit}
      />
    </Modal>
  );
}
