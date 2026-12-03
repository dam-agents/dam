import type { ConnectionView, GrantScope } from "api-server-api";
import type { ReactNode } from "react";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Callout } from "@/components/ui/callout";

import { useSetGrantScope } from "../api/mutations.js";
import { GithubAccessChoice } from "../forms/github-access-choice.js";
import { GithubAppScopeDraftFields } from "../forms/github-app-scope-draft-fields.js";
import { GithubUserTokenScopeFields } from "../forms/github-user-token-scope-fields.js";
import { useGithubAppScopeDraft } from "../hooks/use-github-app-scope-draft.js";
import { useGithubUserTokenScopeDraft } from "../hooks/use-github-user-token-scope-draft.js";
import {
  fullAccessReach,
  type GithubAccess,
  githubCredentialKind,
} from "../lib/github-access.js";
import {
  installationGrantScope,
  signInGrantScope,
} from "../lib/github-grant-scope.js";
import { mutationMessage } from "../lib/mutation-message.js";
import type { GrantAgent } from "./grant-tool-access-dialog.js";

interface Props {
  agent: GrantAgent;
  connection: ConnectionView;
  /* UNIT_BOUNDARY_DESCRIPTION: the grant the Agent holds: its scope, or none for full access. Absent while the Agent does not hold the Connection yet, so the dialog adds it. */
  held?: { scope: GrantScope | undefined };
  onGrantFull: () => void;
  /* UNIT_BOUNDARY_DESCRIPTION: takes the choice in place of saving it, for an Agent that does not exist yet: its setup grants the Connection with this scope when it creates the Agent. */
  onChoose?: (scope: GrantScope | null) => void;
  onClose: () => void;
}

// UNIT_BOUNDARY_DESCRIPTION: the dialog where the owner chooses what one Agent reaches through a GitHub sign-in or App installation: an account, repositories and permissions, or full access, named on purpose. For an Agent that does not hold the Connection yet it adds the Connection with that choice in one step, so the Agent never holds more than was chosen. Save changes this Agent's grant only.
export function GrantGithubScopeDialog(props: Props) {
  return githubCredentialKind(props.connection) === "sign-in" ? (
    <SignInGrant {...props} />
  ) : (
    <InstallationGrant {...props} />
  );
}

function SignInGrant(props: Props) {
  const current = props.held?.scope;
  const draft = useGithubUserTokenScopeDraft(props.connection.id, {
    ...(current?.kind === "github-sign-in" ? { scope: current.scope } : {}),
    fullAccess: props.held !== undefined && current === undefined,
  });
  return (
    <GrantFrame
      {...props}
      access={draft.access}
      setAccess={draft.setAccess}
      narrowedLabel="Choose account, repositories and permissions"
      choice={draft.choice && { scope: signInGrantScope(draft.choice) }}
    >
      <GithubUserTokenScopeFields draft={draft} />
    </GrantFrame>
  );
}

function InstallationGrant(props: Props) {
  const current = props.held?.scope;
  const draft = useGithubAppScopeDraft(props.connection.id, {
    ...(current?.kind === "github-installation"
      ? { scope: current.scope }
      : {}),
    fullAccess: props.held !== undefined && current === undefined,
  });
  return (
    <GrantFrame
      {...props}
      access={draft.access}
      setAccess={draft.setAccess}
      narrowedLabel="Choose repositories and permissions"
      choice={draft.choice && { scope: installationGrantScope(draft.choice) }}
    >
      <GithubAppScopeDraftFields draft={draft} purpose="edit" />
    </GrantFrame>
  );
}

function GrantFrame({
  agent,
  connection,
  held,
  onGrantFull,
  onChoose,
  onClose,
  access,
  setAccess,
  narrowedLabel,
  choice,
  children,
}: Props & {
  access: GithubAccess;
  setAccess: (next: GithubAccess) => void;
  narrowedLabel: string;
  choice: { scope: GrantScope | null } | null;
  children: ReactNode;
}) {
  const save = useSetGrantScope();
  const saveError = mutationMessage(
    save.error,
    "Couldn't change what this agent reaches. Please try again.",
  );

  const submit = async () => {
    if (!choice) return;
    if (onChoose) {
      onChoose(choice.scope);
      onClose();
      return;
    }
    if (!held && choice.scope === null) {
      onGrantFull();
      onClose();
      return;
    }
    try {
      await save.mutateAsync({
        agentId: agent.id,
        connectionId: connection.id,
        scope: choice.scope,
      });
      onClose();
    } catch {}
  };

  return (
    <Modal onClose={save.isPending ? undefined : onClose}>
      <DialogHeader
        title={`What ${agent.name} reaches on GitHub`}
        subtitle={connection.accountLabel ?? connection.name}
        onClose={onClose}
        closeDisabled={save.isPending}
        closeTestId="grant-github-scope-close"
      />
      <DialogBody className="flex flex-col gap-4">
        <GithubAccessChoice
          value={access}
          onChange={setAccess}
          narrowedLabel={narrowedLabel}
          fullAccessReach={fullAccessReach(connection)}
          testIdPrefix="grant-github-scope"
        >
          {children}
        </GithubAccessChoice>
        {saveError && (
          <Callout tone="danger" size="sm">
            {saveError}
          </Callout>
        )}
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        cancelDisabled={save.isPending}
        label={held ? "Save" : "Add to agent"}
        pendingLabel={held ? "Saving…" : "Adding…"}
        pending={save.isPending}
        disabled={choice === null}
        onSubmit={() => void submit()}
        testId="grant-github-scope-submit"
      />
    </Modal>
  );
}
