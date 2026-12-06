import type { ToolRule } from "api-server-api";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import {
  CoveredRuleLines,
  OwnRuleCaption,
  ownRuleLabel,
  rulesThatMatter,
  type ShownCompanyRule,
} from "../../company-policy/components/company-rule-note.js";
import { ToolRuleControl } from "../forms/tool-rule-control.js";
import type { ToolOperation } from "../lib/grant-tool-access.js";
import { ToolOperationRows } from "./tool-operation-rows.js";

interface Props {
  name: string;
  listed: boolean;
  rule: ToolRule;
  exception: boolean;
  onChange: (rule: ToolRule) => void;
  onReset: () => void;
  answer?: ReactNode;
  origin?: ReactNode;
  operations?: readonly ToolOperation[];
  onOperationChange?: (operation: string, rule: ToolRule) => void;
  onOperationReset?: (operation: string) => void;
  operationAnswer?: (operation: string) => ReactNode;
  operationOrigin?: (operation: string) => ReactNode;
  company?: readonly ShownCompanyRule[];
  operationCompany?: (operation: string) => readonly ShownCompanyRule[];
}

// UNIT_BOUNDARY_DESCRIPTION: one tool in the tool access dialog with its Allow, Ask always, Ask once or Block control, and under it where its own rule came from, when it has one, and the remembered answer of its own Ask once rule, and, where a policy rule covers the tool and matters there (see `rulesThatMatter`: a restrict changes nothing on a blocked row, and a grant opens only a row that follows a Default), the owner's control captioned "Your rule" and named "Your rule for <tool>", the company rule under it, read-only, and what is in effect, the two taken together. A tool with its own rule that the tool list does not name is marked as such and can always be reset, because its rule holds at the gateway even though the list does not show the tool. A tool that does several things through its arguments expands into its operations, each with its own control and its own remembered answer.
export function ToolRuleRow({
  name,
  listed,
  rule,
  exception,
  onChange,
  onReset,
  answer,
  origin,
  operations = [],
  onOperationChange = () => {},
  onOperationReset = () => {},
  operationAnswer = () => null,
  operationOrigin = () => null,
  company = [],
  operationCompany = () => [],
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
        {exception && (
          <Badge variant="accent" size="sm" className="font-sans">
            exception
          </Badge>
        )}
        {(exception || !listed) && (
          <Button
            variant="link"
            size="inline"
            tone="muted"
            className="font-sans text-xs"
            onClick={onReset}
            aria-label={`Reset ${name}`}
            data-testid={`tool-rule-${name}-reset`}
          >
            Reset
          </Button>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {covered && <OwnRuleCaption testId={`tool-rule-${name}`} />}
        <ToolRuleControl
          value={rule}
          onChange={onChange}
          label={covered ? ownRuleLabel(name) : name}
          quiet={!exception}
          testId={`tool-rule-${name}-rule`}
        />
      </span>
      {origin && <div className="basis-full">{origin}</div>}
      {covered && (
        <div className="basis-full">
          <CoveredRuleLines
            rules={shown}
            rule={rule}
            ownRule={exception}
            testId={`tool-rule-${name}`}
          />
        </div>
      )}
      {answer && <div className="basis-full">{answer}</div>}
      {operations.length > 0 && (
        <ToolOperationRows
          tool={name}
          operations={operations}
          onChange={onOperationChange}
          onReset={onOperationReset}
          answerOf={operationAnswer}
          originOf={operationOrigin}
          companyOf={operationCompany}
          toolOwnRule={exception}
        />
      )}
    </li>
  );
}
