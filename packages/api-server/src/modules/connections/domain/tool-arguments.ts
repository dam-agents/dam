import {
  type ArgumentValue,
  argumentValueSchema,
  type ToolArgument,
  toolArgumentSchema,
} from "api-server-api";
import { z } from "zod";

const MAX_ARGUMENTS = 200;
const MAX_VALUES = 50;

const KINDS: Readonly<Record<string, NonNullable<ToolArgument["type"]>>> = {
  string: "text",
  number: "number",
  integer: "number",
  boolean: "boolean",
  array: "list",
  object: "object",
};

type Schema = Readonly<Record<string, unknown>>;

function isSchema(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* UNIT_BOUNDARY_DESCRIPTION: a schema with the one part that is not null in place of an `anyOf` or `oneOf`, the way servers write an argument that may be left empty. */
function nonNull(schema: Schema): Schema {
  const choices = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(choices)) return schema;
  const parts = choices.filter(
    (part) => isSchema(part) && part.type !== "null",
  );
  return parts.length === 1 ? parts[0] : schema;
}

function kindOf({ type }: Schema): ToolArgument["type"] {
  const names = (Array.isArray(type) ? type : [type]).filter(
    (name) => name !== "null",
  );
  const [name] = names;
  return names.length === 1 &&
    typeof name === "string" &&
    Object.hasOwn(KINDS, name)
    ? KINDS[name]
    : undefined;
}

function valuesOf(schema: Schema): ArgumentValue[] {
  const listed = "const" in schema ? [schema.const] : schema.enum;
  if (!Array.isArray(listed)) return [];
  const values = z
    .array(argumentValueSchema)
    .safeParse(listed.filter((value) => value !== null));
  return values.success ? values.data : [];
}

/* UNIT_BOUNDARY_DESCRIPTION: the arguments an MCP tool takes, read from the input schema its server lists: each with its kind, for a list the kind of its items, the values it, or each item of a list, is limited to and whether it is required. At most 200 are kept. A list of more than 50 values, or with one that no rule can hold, is left out, so that the owner types a value instead of picking from a part of them. What the schema says another way, such as through a reference, is left out, so an owner can always type a name the list does not hold. */
export function toolArgumentsOf(inputSchema: unknown): ToolArgument[] {
  if (!isSchema(inputSchema) || !isSchema(inputSchema.properties)) return [];
  const required = Array.isArray(inputSchema.required)
    ? inputSchema.required
    : [];
  return Object.entries(inputSchema.properties)
    .flatMap(([name, raw]) => {
      const property = isSchema(raw) ? nonNull(raw) : {};
      const type = kindOf(property);
      const item =
        type === "list" && isSchema(property.items)
          ? nonNull(property.items)
          : undefined;
      const items = item && kindOf(item);
      const values = valuesOf(item ?? property);
      const argument = toolArgumentSchema.safeParse({
        name,
        ...(type && { type }),
        ...(items && items !== "list" && items !== "object" && { items }),
        ...(values.length > 0 && values.length <= MAX_VALUES && { values }),
        required: required.includes(name),
      });
      return argument.success ? [argument.data] : [];
    })
    .slice(0, MAX_ARGUMENTS);
}
