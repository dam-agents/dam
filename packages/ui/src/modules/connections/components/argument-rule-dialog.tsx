import { zodResolver } from "@hookform/resolvers/zod";
import type { ArgumentRule, ToolArgument, ToolRule } from "api-server-api";
import { useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Button } from "@/components/ui/button";
import { SectionLabel } from "@/components/ui/section-label";
import { Spinner } from "@/components/ui/spinner";

import { useToolArguments } from "../api/queries.js";
import { ArgumentExpressionFields } from "../forms/argument-expression-fields.js";
import { RULE_LABEL, ToolRuleControl } from "../forms/tool-rule-control.js";
import {
  draftOf,
  missesOtherSpellings,
  NEW_EXPRESSION,
  type RuleDraft,
  ruleDraft,
  ruleOf,
} from "../lib/argument-rule-form.js";

interface Props {
  connectionId: string;
  tool: string;
  toolRule: ToolRule;
  /* UNIT_BOUNDARY_DESCRIPTION: the rule to change, or undefined for a new one. */
  rule: ArgumentRule | undefined;
  onKeep: (rule: ArgumentRule) => void;
  onClose: () => void;
  /* UNIT_BOUNDARY_DESCRIPTION: the rules offered; all three when absent. */
  rules?: readonly ToolRule[];
}

// UNIT_BOUNDARY_DESCRIPTION: the dialog for one rule on some calls of a tool. It waits for the arguments the server says the tool takes, so the owner picks from them, and keeps that list while it is open; where the server cannot be read, or says none, the owner types the names. Keeping the rule changes the draft of the tool access behind it, which its own Save stores.
export function ArgumentRuleDialog({ onClose, tool, ...rest }: Props) {
  const known = useToolArguments(rest.connectionId, tool);
  return (
    <Modal onClose={onClose} size="md">
      <DialogHeader
        title="Rule for some calls"
        subtitle={tool}
        onClose={onClose}
        closeTestId="argument-rule-close"
      />
      {!known.isFetchedAfterMount ? (
        <DialogBody>
          <p
            className="flex items-center gap-2 text-sm text-muted-foreground"
            data-testid="argument-rule-loading"
          >
            <Spinner />
            Reading the arguments the tool takes…
          </p>
        </DialogBody>
      ) : (
        <ArgumentRuleForm
          {...rest}
          listed={known.data ?? []}
          unread={!known.data}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function ArgumentRuleForm({
  toolRule,
  rule,
  onKeep,
  onClose,
  rules,
  listed,
  unread,
}: Omit<Props, "connectionId" | "tool"> & {
  listed: readonly ToolArgument[];
  unread: boolean;
}) {
  const [known] = useState(listed);
  const [failed] = useState(unread);
  const { control, handleSubmit, setValue } = useForm<RuleDraft>({
    resolver: zodResolver(ruleDraft),
    defaultValues: draftOf(rule, toolRule, known),
  });
  const { fields, append, remove } = useFieldArray({
    control,
    name: "expressions",
  });
  const draft = useWatch({ control }) as RuleDraft;

  const submit = handleSubmit((filled) => onKeep(ruleOf(filled)));

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.stopPropagation();
        void submit(event);
      }}
    >
      <DialogBody className="flex flex-col gap-5">
        <div
          data-dialog-noautofocus
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <SectionLabel>The rule</SectionLabel>
          <ToolRuleControl
            value={draft.rule}
            onChange={(next) => setValue("rule", next)}
            label="The rule"
            {...(rules ? { rules } : {})}
            testId="argument-rule-outcome"
          />
        </div>
        <div className="flex flex-col gap-3">
          <SectionLabel>
            {fields.length > 1
              ? "For a call where all of these hold"
              : "For a call where"}
          </SectionLabel>
          {failed && (
            <p
              className="text-sm text-muted-foreground"
              data-testid="argument-rule-unread"
            >
              The server gave no list of this tool&rsquo;s arguments, so type
              their names as the server spells them.
            </p>
          )}
          {fields.map((field, i) => (
            <ArgumentExpressionFields
              key={field.id}
              control={control}
              index={i}
              known={known}
              autoFocus={i === 0}
              {...(fields.length > 1 ? { onRemove: () => remove(i) } : {})}
            />
          ))}
          <Button
            type="button"
            variant="link"
            size="inline"
            className="self-start text-sm"
            data-testid="argument-rule-add-expression"
            onClick={() => append(NEW_EXPRESSION)}
          >
            Add a condition
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          {`Other arguments of a call do not matter. A call that matches no rule follows the tool’s own, ${RULE_LABEL[toolRule]}. If several match, the strictest holds.`}
        </p>
        {missesOtherSpellings(draft, toolRule) && (
          <p
            className="text-sm text-muted-foreground"
            data-testid="argument-rule-exact"
          >
            Values are compared exactly: to this rule, a value written another
            way, with a space or in capitals, is another value. If that matters,
            let the tool ask, and allow the values you expect.
          </p>
        )}
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        label={rule ? "Change rule" : "Add rule"}
        pendingLabel={rule ? "Change rule" : "Add rule"}
        testId="argument-rule-submit"
      />
    </form>
  );
}
