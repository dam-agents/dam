import type { ArgumentValue, ToolArgument } from "api-server-api";
import { useState } from "react";
import { type Control, useController } from "react-hook-form";

import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { CheckboxItem } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { RemoveButton } from "@/components/ui/remove-button";
import { Select } from "@/components/ui/select";

import {
  argumentOf,
  comparesValues,
  type ExpressionDraft,
  fitsKind,
  noteOf,
  type Operator,
  OPERATORS,
  operatorsFor,
  type RuleDraft,
  VALUE_KINDS,
  type ValueKind,
  valueKindOf,
  withAddedValue,
  withKey,
  withKind,
  withPicked,
} from "../lib/argument-rule-form.js";
import { TypedList } from "./typed-list.js";

/* UNIT_BOUNDARY_DESCRIPTION: the choice to type a name. No argument has it as its name, since a name holds no control character. */
const TYPE_A_NAME = "\n";
const NAMELESS = { key: "", values: [], typed: "", kind: "text" as const };
const BOOLEANS: readonly ArgumentValue[] = [true, false];

interface Props {
  control: Control<RuleDraft>;
  index: number;
  known: readonly ToolArgument[];
  onRemove?: () => void;
  autoFocus?: boolean;
}

// UNIT_BOUNDARY_DESCRIPTION: one condition of a rule for some calls: an argument, how it is compared, and the values. An argument the server lists is picked, any other is typed. The values are asked for once an argument is picked. They are ticked where the server says which there are, and typed otherwise with the kind they have, because the number 42 and the text "42" are not the same value.
export function ArgumentExpressionFields({
  control,
  index,
  known,
  onRemove,
  autoFocus,
}: Props) {
  const { field, fieldState } = useController({
    control,
    name: `expressions.${index}`,
  });
  const expression = field.value;
  const change = (next: Partial<ExpressionDraft>) =>
    field.onChange({ ...expression, ...next });
  const argument = argumentOf(expression.key, known);
  const listed = known.some(({ name }) => name === expression.key);
  const [typing, setTyping] = useState(expression.key !== "" && !listed);
  const named = known.length > 0 && !typing;
  const valued =
    comparesValues(expression.operator) && !(named && expression.key === "");
  const errors = fieldState.error as
    { key?: { message?: string }; typed?: { message?: string } } | undefined;
  const fitting = operatorsFor(argument);
  const offered = fitting.includes(expression.operator)
    ? fitting
    : [expression.operator, ...fitting];
  const note = noteOf(expression.operator, argument);
  const kind = valueKindOf(argument);
  const label = `Condition ${index + 1}`;
  const testId = `argument-expression-${index}`;

  const pick = (picked: string) => {
    if (picked === TYPE_A_NAME) {
      setTyping(true);
      change(NAMELESS);
      return;
    }
    const empty = { ...expression, ...NAMELESS };
    field.onChange(withPicked(empty, picked, known));
  };

  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
      data-testid={testId}
    >
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
          {named ? (
            <Select
              size="sm"
              aria-label={`${label}: argument`}
              variant={errors?.key ? "invalid" : "standard"}
              data-testid={`${testId}-key`}
              autoFocus={autoFocus || expression.key === ""}
              aria-invalid={errors?.key !== undefined}
              value={expression.key}
              onChange={(event) => pick(event.target.value)}
            >
              <option value="" disabled>
                Pick an argument
              </option>
              {known.map(({ name }) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              <option value={TYPE_A_NAME}>Another argument…</option>
            </Select>
          ) : (
            <Input
              size="sm"
              variant={errors?.key ? "invalid" : "monospace"}
              aria-label={`${label}: argument`}
              placeholder="Argument"
              data-testid={`${testId}-typed-key`}
              autoFocus={autoFocus || expression.key === ""}
              aria-invalid={errors?.key !== undefined}
              value={expression.key}
              onChange={(event) =>
                field.onChange(withKey(expression, event.target.value, known))
              }
            />
          )}
          <Select
            size="sm"
            aria-label={`${label}: comparison`}
            data-testid={`${testId}-operator`}
            value={expression.operator}
            onChange={(event) =>
              change({ operator: event.target.value as Operator })
            }
          >
            {offered.map((operator) => (
              <option key={operator} value={operator}>
                {OPERATORS[operator]}
              </option>
            ))}
          </Select>
        </div>
        {onRemove && (
          <RemoveButton
            label={`Remove condition ${index + 1}`}
            tooltip="Remove"
            onClick={onRemove}
          />
        )}
      </div>
      <FormError message={errors?.key?.message} />
      {known.length > 0 && typing && (
        <Button
          type="button"
          variant="link"
          size="inline"
          tone="muted"
          className="self-start text-xs"
          data-testid={`${testId}-pick`}
          onClick={() => {
            setTyping(false);
            change(NAMELESS);
          }}
        >
          Pick from the server&rsquo;s list
        </Button>
      )}
      {valued && (
        <ExpressionValues
          expression={expression}
          change={change}
          offered={
            argument?.values ?? (kind === "boolean" ? BOOLEANS : undefined)
          }
          kindKnown={kind === "text" || kind === "number"}
          label={`${label}: value`}
          invalid={errors?.typed !== undefined}
          testId={testId}
        />
      )}
      {note && (
        <p
          className="text-sm text-muted-foreground"
          data-testid={`${testId}-note`}
        >
          {note}
        </p>
      )}
      {valued && <FormError message={errors?.typed?.message} />}
    </div>
  );
}

function ExpressionValues({
  expression,
  change,
  offered,
  kindKnown,
  label,
  invalid,
  testId,
}: {
  expression: ExpressionDraft;
  change: (next: Partial<ExpressionDraft>) => void;
  offered: readonly ArgumentValue[] | undefined;
  kindKnown: boolean;
  label: string;
  invalid: boolean;
  testId: string;
}) {
  const without = (value: ArgumentValue) =>
    expression.values.filter((other) => other !== value);
  const typedOnly = expression.values.filter(
    (value) => !offered?.includes(value),
  );
  return (
    <>
      {offered && (
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {offered.map((value) => (
            <CheckboxItem
              key={JSON.stringify(value)}
              className="w-auto"
              label={value === "" ? '""' : String(value)}
              labelClassName="break-all font-mono text-xs"
              checked={expression.values.includes(value)}
              onCheckedChange={(on) =>
                change({
                  values:
                    on === true
                      ? [...expression.values, value]
                      : without(value),
                })
              }
              testId={`${testId}-value-${String(value)}`}
            />
          ))}
        </div>
      )}
      {(!offered || typedOnly.length > 0 || expression.typed !== "") && (
        <div className="flex items-end gap-2">
          <TypedList
            items={typedOnly.map((value) => ({
              key: JSON.stringify(value),
              text: JSON.stringify(value),
              invalid: !fitsKind(value, expression),
            }))}
            onRemove={(i) => change({ values: without(typedOnly[i]!) })}
            typed={expression.typed}
            onType={(typed) => change({ typed })}
            onAdd={() => change(withAddedValue(expression))}
            addsEmpty={expression.kind === "text"}
            label={label}
            placeholder="Value"
            invalid={invalid}
            testId={`${testId}-value`}
          />
          {!kindKnown && (
            <div className="w-36 shrink-0">
              <Select
                size="sm"
                aria-label={`${label} is`}
                data-testid={`${testId}-kind`}
                value={expression.kind}
                onChange={(event) =>
                  change(withKind(expression, event.target.value as ValueKind))
                }
              >
                {Object.entries(VALUE_KINDS).map(([kind, words]) => (
                  <option key={kind} value={kind}>
                    {words}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>
      )}
    </>
  );
}
