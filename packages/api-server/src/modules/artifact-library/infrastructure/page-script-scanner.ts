import { parse, type Node } from "acorn";

import type { PageScriptFacts } from "../domain/page-check.js";

type AnyNode = Node & Record<string, unknown>;

const USER_EVENTS = new Set([
  "click",
  "dblclick",
  "change",
  "input",
  "submit",
  "keydown",
  "keyup",
  "keypress",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "touchstart",
  "touchend",
]);

const CONVERSATION_FUNCTIONS = new Set([
  "conversation",
  "newConversation",
  "conversations",
]);

const CALLED_BRIDGE_FUNCTIONS = new Set([
  "request",
  "sendPrompt",
  "whoami",
  ...CONVERSATION_FUNCTIONS,
]);

const BRIDGE_NAMES = new Set([...CALLED_BRIDGE_FUNCTIONS, "data"]);

const GLOBALS = new Set(["window", "globalThis", "self", "top", "parent"]);

interface Script {
  code: string;
  inHandler: boolean;
  line: number;
}

function lineAt(html: string, index: number): number {
  return html.slice(0, index).split("\n").length;
}

function scriptsOf(html: string): {
  scripts: Script[];
  external: string[];
} {
  const scripts: Script[] = [];
  const external: string[] = [];
  for (const m of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi,
  )) {
    const attrs = m[1] ?? "";
    const src = attrs.match(/\bsrc\s*=\s*["']?([^"'\s>]+)/i);
    if (src) {
      external.push(src[1]!);
      continue;
    }
    const type = attrs
      .match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1]
      ?.toLowerCase();
    if (
      type &&
      type !== "module" &&
      type !== "text/javascript" &&
      type !== "application/javascript"
    )
      continue;
    const start = (m.index ?? 0) + m[0].indexOf(">") + 1;
    scripts.push({
      code: m[2] ?? "",
      inHandler: false,
      line: lineAt(html, start),
    });
  }
  for (const m of html.matchAll(/\son[a-z]+\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
    const code = (m[2] ?? m[3] ?? "")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&amp;", "&");
    scripts.push({ code, inHandler: true, line: lineAt(html, m.index ?? 0) });
  }
  return { scripts, external };
}

function literal(node: AnyNode | undefined | null): string | undefined {
  if (!node) return undefined;
  if (node.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (
    node.type === "TemplateLiteral" &&
    (node.expressions as unknown[]).length === 0
  )
    return ((node.quasis as AnyNode[])[0]!.value as { cooked: string }).cooked;
  return undefined;
}

function staticPrefix(node: AnyNode | undefined | null): string | undefined {
  if (!node) return undefined;
  if (node.type === "BinaryExpression" && node.operator === "+")
    return staticPrefix(node.left as AnyNode) ?? literal(node.left as AnyNode);
  if (node.type === "TemplateLiteral")
    return ((node.quasis as AnyNode[])[0]!.value as { cooked: string }).cooked;
  return undefined;
}

function propertyName(node: AnyNode): string | undefined {
  if (node.type !== "MemberExpression") return undefined;
  if (!node.computed) return (node.property as AnyNode).name as string;
  return literal(node.property as AnyNode);
}

function isGlobal(node: AnyNode): boolean {
  return node.type === "Identifier" && GLOBALS.has(node.name as string);
}

function isPlatformRef(node: AnyNode): boolean {
  if (node.type === "Identifier") return node.name === "platform";
  return (
    node.type === "MemberExpression" &&
    isGlobal(node.object as AnyNode) &&
    propertyName(node) === "platform"
  );
}

function patternSource(
  pattern: AnyNode,
  parent: AnyNode | undefined,
): AnyNode | undefined {
  if (parent?.type === "VariableDeclarator" && parent.id === pattern)
    return (parent.init as AnyNode | null) ?? undefined;
  if (parent?.type === "AssignmentExpression" && parent.left === pattern)
    return parent.right as AnyNode;
  return undefined;
}

function patternKey(property: AnyNode): string | undefined {
  const key = property.key as AnyNode;
  if (!property.computed && key.type === "Identifier")
    return key.name as string;
  return literal(key);
}

function isKeyName(node: AnyNode, parent: AnyNode | undefined): boolean {
  if (!parent || node.type !== "Identifier") return false;
  const keyed =
    parent.type === "Property" ||
    parent.type === "PropertyDefinition" ||
    parent.type === "MethodDefinition";
  return (
    keyed &&
    parent.key === node &&
    !parent.computed &&
    parent.shorthand !== true
  );
}

function isTestPosition(node: AnyNode, parent: AnyNode | undefined): boolean {
  if (!parent) return false;
  if (parent.type === "IfStatement" || parent.type === "ConditionalExpression")
    return parent.test === node;
  if (parent.type === "UnaryExpression") return parent.operator === "!";
  if (parent.type === "LogicalExpression") return true;
  return parent.type === "WhileStatement" && parent.test === node;
}

function children(node: AnyNode): AnyNode[] {
  const out: AnyNode[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    if (Array.isArray(value)) {
      for (const v of value)
        if (
          v &&
          typeof v === "object" &&
          typeof (v as AnyNode).type === "string"
        )
          out.push(v as AnyNode);
    } else if (
      value &&
      typeof value === "object" &&
      typeof (value as AnyNode).type === "string"
    )
      out.push(value as AnyNode);
  }
  return out;
}

function isFunction(node: AnyNode): boolean {
  return (
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionDeclaration"
  );
}

function opensHandler(parent: AnyNode | undefined, node: AnyNode): boolean {
  if (!parent || !isFunction(node)) return false;
  if (
    parent.type === "AssignmentExpression" &&
    parent.right === node &&
    /^on[a-z]+$/i.test(propertyName(parent.left as AnyNode) ?? "")
  )
    return true;
  if (
    parent.type === "Property" &&
    parent.value === node &&
    /^on[A-Z]/.test(
      literal(parent.key as AnyNode) ??
        ((parent.key as AnyNode).name as string) ??
        "",
    )
  )
    return true;
  if (
    parent.type === "CallExpression" &&
    (parent.arguments as AnyNode[]).includes(node) &&
    propertyName(parent.callee as AnyNode) === "addEventListener"
  )
    return USER_EVENTS.has(literal((parent.arguments as AnyNode[])[0]) ?? "");
  return false;
}

/* UNIT_BOUNDARY_DESCRIPTION: reads an interactive page's HTML the way the publish check needs it: which bridge calls the page makes, whether each runs while the page loads or only from a person's action, which page data names it reads, and where it reaches the bridge in a way the check cannot follow. It runs no page code. */
export function scanPageScripts(html: string): PageScriptFacts {
  const facts: PageScriptFacts = {
    requests: [],
    dataReads: [],
    prompts: 0,
    conversations: [],
    hiddenBridge: [],
    unreadable: [],
    externalScripts: [],
  };
  const { scripts, external } = scriptsOf(html);
  facts.externalScripts = external;

  for (const script of scripts) {
    let ast: AnyNode;
    try {
      ast = parse(script.code, {
        ecmaVersion: "latest",
        sourceType: "module",
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        locations: true,
      }) as unknown as AnyNode;
    } catch (error) {
      try {
        ast = parse(script.code, {
          ecmaVersion: "latest",
          sourceType: "script",
          allowReturnOutsideFunction: true,
          locations: true,
        }) as unknown as AnyNode;
      } catch {
        facts.unreadable.push({
          line: script.line,
          message: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
    }
    const lineOf = (node: AnyNode) =>
      script.line - 1 + (node.loc as { start: { line: number } }).start.line;

    const visit = (node: AnyNode, parents: AnyNode[], inHandler: boolean) => {
      const parent = parents[parents.length - 1];
      const handler = inHandler || opensHandler(parent, node);

      if (
        node.type === "MemberExpression" &&
        node.computed &&
        isGlobal(node.object as AnyNode) &&
        literal(node.property as AnyNode) === undefined
      )
        facts.hiddenBridge.push({
          line: lineOf(node),
          how: "a global looked up by a computed name",
        });

      if (node.type === "ObjectPattern") {
        const source = patternSource(node, parent);
        const fromGlobal = source !== undefined && isGlobal(source);
        for (const property of node.properties as AnyNode[]) {
          if (property.type !== "Property") continue;
          const key = patternKey(property);
          if (key === "platform" && property.shorthand !== true)
            facts.hiddenBridge.push({
              line: lineOf(property),
              how: fromGlobal
                ? "the bridge taken out of the window by destructuring"
                : "the bridge reached through another name for the window",
            });
          else if (property.computed && key === undefined && fromGlobal)
            facts.hiddenBridge.push({
              line: lineOf(property),
              how: "a global looked up by a computed name",
            });
        }
      }

      if (
        node.type === "MemberExpression" &&
        propertyName(node) === "platform" &&
        !isGlobal(node.object as AnyNode)
      ) {
        const usedAsBridge =
          (parent?.type === "MemberExpression" &&
            parent.object === node &&
            BRIDGE_NAMES.has(propertyName(parent) ?? "")) ||
          (parent?.type === "VariableDeclarator" && parent.init === node) ||
          (parent?.type === "AssignmentExpression" && parent.right === node);
        if (usedAsBridge)
          facts.hiddenBridge.push({
            line: lineOf(node),
            how: "the bridge reached through another name for the window",
          });
      }

      if (isPlatformRef(node) && !isKeyName(node, parent)) {
        const use = parent;
        const member =
          use?.type === "MemberExpression" &&
          use.object === node &&
          !use.computed
            ? (use as AnyNode)
            : undefined;
        const asGlobalProp =
          node.type === "Identifier" &&
          use?.type === "MemberExpression" &&
          use.property === node &&
          !use.computed;
        const onlyTested =
          (use?.type === "UnaryExpression" &&
            (use.operator === "typeof" || use.operator === "!")) ||
          (use?.type === "IfStatement" && use.test === node) ||
          (use?.type === "ConditionalExpression" && use.test === node) ||
          (use?.type === "LogicalExpression" &&
            (use.left === node ||
              isTestPosition(use, parents[parents.length - 2]))) ||
          (use?.type === "BinaryExpression" &&
            ["===", "!==", "==", "!="].includes(use.operator as string));
        if (
          !member &&
          !asGlobalProp &&
          !onlyTested &&
          !(use?.type === "MemberExpression" && use.object === node)
        ) {
          facts.hiddenBridge.push({
            line: lineOf(node),
            how: "the bridge passed around or stored under another name",
          });
        } else if (
          use?.type === "MemberExpression" &&
          use.object === node &&
          use.computed
        ) {
          facts.hiddenBridge.push({
            line: lineOf(node),
            how: "a bridge function looked up by a computed name",
          });
        } else if (member) {
          const name = (member.property as AnyNode).name as string;
          const grand = parents[parents.length - 2];
          if (CALLED_BRIDGE_FUNCTIONS.has(name)) {
            const called =
              grand?.type === "CallExpression" && grand.callee === member;
            if (!called)
              facts.hiddenBridge.push({
                line: lineOf(node),
                how: `platform.${name} used without calling it`,
              });
            else if (name === "request") {
              const arg = (grand.arguments as AnyNode[])[0];
              const props =
                arg?.type === "ObjectExpression"
                  ? (arg.properties as AnyNode[])
                  : [];
              const prop = (key: string) =>
                props.find(
                  (p) =>
                    p.type === "Property" &&
                    ((p.key as AnyNode).name === key ||
                      literal(p.key as AnyNode) === key),
                );
              facts.requests.push({
                line: lineOf(node),
                method: literal(prop("method")?.value as AnyNode) ?? null,
                path: literal(prop("path")?.value as AnyNode) ?? null,
                onLoad: !handler,
              });
            } else if (name === "sendPrompt") facts.prompts += 1;
            else if (CONVERSATION_FUNCTIONS.has(name))
              facts.conversations.push({ line: lineOf(node) });
          } else if (name === "data") {
            const reader = grand;
            const fn =
              reader?.type === "MemberExpression" &&
              reader.object === member &&
              !reader.computed
                ? ((reader.property as AnyNode).name as string)
                : undefined;
            const call = parents[parents.length - 3];
            if (
              !fn ||
              call?.type !== "CallExpression" ||
              call.callee !== reader
            ) {
              facts.hiddenBridge.push({
                line: lineOf(node),
                how: "platform.data used without calling one of its functions",
              });
            } else {
              const arg = (call.arguments as AnyNode[])[0];
              const exact = literal(arg);
              facts.dataReads.push({
                line: lineOf(node),
                fn,
                name: fn === "list" ? null : (exact ?? null),
                prefix:
                  fn === "list"
                    ? (exact ?? "")
                    : exact === undefined
                      ? (staticPrefix(arg) ?? null)
                      : null,
              });
            }
          }
        }
      }

      const next = [...parents, node];
      for (const child of children(node)) visit(child, next, handler);
    };
    visit(ast, [], script.inHandler);
  }
  return facts;
}
