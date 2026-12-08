import type { ToolRule } from "api-server-api";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";

import {
  CompanyRuleIcon,
  ownRuleLabel,
  type RuleSource,
  rulesThatMatter,
  type ShownCompanyRule,
  WhyRuleIcon,
} from "../../company-policy/components/company-rule-note.js";
import { ToolRuleControl } from "../forms/tool-rule-control.js";
import type { ToolOperation } from "../lib/grant-tool-access.js";
import { type RuleReset, RuleResetButton } from "./rule-reset.js";
import { ToolOperationRows } from "./tool-operation-rows.js";
import { UNASKED_ROW, UnaskedMark } from "./unasked-mark.js";

interface Props {
  name: string;
  listed: boolean;
  rule: ToolRule;
  exception: boolean;
  own: boolean;
  changes: boolean;
  inherited: ToolRule;
  onChange: (rule: ToolRule) => void;
  onDefault: () => void;
  reset?: RuleReset | null;
  mark?: ReactNode;
  answer?: ReactNode;
  operations?: readonly ToolOperation[];
  onOperationChange?: (operation: string, rule: ToolRule) => void;
  onOperationDefault?: (operation: string) => void;
  operationReset?: (operation: string) => RuleReset | null;
  operationMark?: (operation: string) => ReactNode;
  operationAnswer?: (operation: string) => ReactNode;
  company?: readonly ShownCompanyRule[];
  source: RuleSource;
  operationSource: (operation: string) => RuleSource;
  operationCompany?: (operation: string) => readonly ShownCompanyRule[];
  operationsOpen?: boolean;
}

// UNIT_BOUNDARY_DESCRIPTION: one tool in the tool access dialog with its Allow, Ask always, Ask once or Block control. A tool that does not only read and is allowed, by its own rule or its Default, shows a warning that it can change things without asking. Its fifth choice, "Default (<its group's rule>)", is selected while the tool has no rule of its own, and choosing it removes the tool's own rule, so it follows its group's Default. Under the control, a rule a person set shows who changed it and when, and the remembered answer of its own Ask once rule. A rule a person set where the description has a rule of its own has "Reset to the description". Where a policy rule covers the tool and matters there (see `rulesThatMatter`: a restrict changes nothing on a blocked row, and a grant opens only a row that follows a Default), a lock beside the control gives the rules that matter and what is in effect in its tooltip, and the control is named "Your rule for <tool>". A tool with its own rule that the tool list does not name is marked as such. A tool that does several things through its arguments expands into its operations, each with its own control, mark, Reset and remembered answer.
export function ToolRuleRow({
  name,
  listed,
  rule,
  exception,
  own,
  changes,
  inherited,
  onChange,
  onDefault,
  reset,
  mark,
  answer,
  operations = [],
  onOperationChange = () => {},
  onOperationDefault = () => {},
  operationReset = () => null,
  operationMark = () => null,
  operationAnswer = () => null,
  company = [],
  source,
  operationSource,
  operationCompany = () => [],
  operationsOpen = false,
}: Props) {
  const shown = rulesThatMatter(company, rule, exception);
  const covered = shown.length > 0;
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5"
      data-testid={`tool-rule-${name}`}
      data-exception={exception ? "true" : undefined}
    >
      <span className="flex min-w-0 flex-[1_1_180px] flex-wrap items-center gap-2 break-all font-mono text-xs text-foreground">
        {name}
        {!listed && (
          <Badge
            variant="warning"
            size="sm"
            className="font-sans"
            data-testid={`tool-rule-${name}-unlisted`}
          >
            not in the tool list
          </Badge>
        )}
        {reset && (
          <RuleResetButton
            scope={name}
            reset={reset}
            testId={`tool-rule-${name}-reset`}
          />
        )}
        {changes && rule === "allow" && (
          <UnaskedMark
            label={UNASKED_ROW}
            testId={`tool-rule-${name}-unasked`}
          />
        )}
        {own && !covered && (
          <WhyRuleIcon
            rule={rule}
            source={source}
            testId={`tool-rule-${name}-why`}
          />
        )}
        {covered && (
          <CompanyRuleIcon
            rules={shown}
            rule={rule}
            ownRule={exception}
            source={source}
            testId={`tool-rule-${name}-company`}
          />
        )}
      </span>
      <ToolRuleControl
        value={rule}
        onChange={onChange}
        label={covered ? ownRuleLabel(name) : name}
        quiet={!own}
        inherited={{ rule: inherited, selected: !own, onSelect: onDefault }}
        testId={`tool-rule-${name}-rule`}
      />
      {mark && <div className="basis-full">{mark}</div>}
      {answer && <div className="basis-full">{answer}</div>}
      {operations.length > 0 && (
        <ToolOperationRows
          tool={name}
          operations={operations}
          onChange={onOperationChange}
          onDefault={onOperationDefault}
          inherited={rule}
          changes={changes}
          resetOf={operationReset}
          markOf={operationMark}
          answerOf={operationAnswer}
          companyOf={operationCompany}
          toolOwnRule={exception}
          sourceOf={operationSource}
          openAtOnce={operationsOpen}
        />
      )}
    </li>
  );
}
