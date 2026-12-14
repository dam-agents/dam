import type { CatalogModelView } from "agent-runtime-api";
import { internalModel } from "api-server-api";

import type { ModelGroup } from "./catalog-groups.js";

export interface ModelFamily {
  name: string;
  token: string;
  sizes: readonly string[];
  names?: readonly string[];
  variantSuffix?: boolean;
  versionless?: boolean;
  versionMark?: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the families and their size tiers, smallest to
 * largest, which is what makes a size one menu entry and orders it; a new
 * size is one string here, in that order. A family whose ids carry no size
 * word has no tiers, so it reads as one tier of its own. A family with fixed
 * names (Bob's service tiers) lists them in display order, and one whose ids
 * carry a variant tail after the size or version (Nemotron, Granite) says
 * so, and one whose ids carry no version at all (Muse Spark) says that. The
 * tail's parameter count (`230B`) is part of the name, so two sizes of one
 * version stay apart. A family whose vendor writes a letter onto the version
 * (Kimi's `K2.5`) names that letter, and the name keeps it.
 */
export const MODEL_FAMILIES: readonly ModelFamily[] = [
  {
    name: "Claude",
    token: "claude",
    sizes: ["haiku", "sonnet", "opus", "fable", "mythos"],
  },
  {
    name: "GPT",
    token: "gpt",
    sizes: ["luna", "terra", "sol", "astra"],
  },
  {
    name: "GLM",
    token: "glm",
    sizes: [],
  },
  {
    name: "DeepSeek",
    token: "deepseek",
    sizes: ["flash"],
  },
  {
    name: "Gemini",
    token: "gemini",
    sizes: ["flash", "pro", "argon"],
  },
  {
    name: "Kimi",
    token: "kimi",
    sizes: [],
    versionMark: "k",
  },
  {
    name: "Nemotron",
    token: "nemotron",
    sizes: ["nano", "ultra"],
    variantSuffix: true,
  },
  {
    name: "Granite",
    token: "granite",
    sizes: [],
    variantSuffix: true,
  },
  {
    name: "Muse",
    token: "muse",
    sizes: ["spark"],
    variantSuffix: true,
    versionless: true,
  },
  {
    name: "Inkling",
    token: "inkling",
    sizes: ["small"],
  },
  {
    name: "Bob",
    token: "bob",
    sizes: [],
    names: [
      "background",
      "dev-sec-ops-premium",
      "dev-sec-ops-premium-west",
      "explorer",
      "fast",
      "premium",
      "premium-ide",
      "premium-shell",
      "security",
      "ultra",
      "wxO-model",
    ],
  },
];

export interface ParsedModel {
  family: ModelFamily;
  size: string;
  version: readonly number[];
  /** UNIT_BOUNDARY_DESCRIPTION: a variant of the same size and version, such as GPT's `mini`, which is a model of its own. */
  variant?: string;
  buildStamp?: string;
}

const BUILD_STAMP = /^\d{4,8}$/;
const VERSION_PART = /^v?\d{1,2}$/;

/**
 * UNIT_BOUNDARY_DESCRIPTION: gateways prefix a model id with their own path
 * (`ibm/aws/…`) and Bedrock with dots (`eu.anthropic.…`), so only the last
 * path segment is read.
 */
const lastSegment = (name: string) => name.toLowerCase().split("/").pop() ?? "";

const tokensOf = (name: string) => lastSegment(name).split(/[^a-z0-9]+/);

const familyOf = (tokens: readonly string[]): ModelFamily | null =>
  MODEL_FAMILIES.find((family) => tokens.includes(family.token)) ?? null;

const namedFamilyOf = (name: string): ModelFamily | null =>
  MODEL_FAMILIES.find((family) =>
    family.names?.some((entry) => entry.toLowerCase() === lastSegment(name)),
  ) ?? null;

/**
 * UNIT_BOUNDARY_DESCRIPTION: a name is a family model only in one of the
 * shapes builders publish: `claude-opus-5-5`, `claude-3-5-sonnet` and
 * `gpt-6.1-sol`, with 1–2 version parts and an optional build stamp after
 * them, or, for a family with no size word, the version parts alone; a
 * version may carry the `v` marker (`DeepSeek-V4.1-Flash`). Any other token
 * (a variant such as `-mini`, a size in the middle) leaves it out, so it
 * stays a distinct model instead of merging with the model it resembles.
 * The stamp, a snapshot date or a build number, stays apart from the
 * version, so a stamped snapshot is the same model. A variant tail after the
 * size of a family that declares one is not read at all. A trailing
 * `preview` marks a pre-release of the model the rest names, so it is that
 * model's `preview` variant (`gemini-3.1-pro-preview`).
 */
export function parseModelFamily(name: string): ParsedModel | null {
  const named = namedFamilyOf(name);
  if (named !== null) {
    const size = named.names!.find(
      (entry) => entry.toLowerCase() === lastSegment(name),
    )!;
    return { family: named, size, version: [] };
  }
  const preview = /[^a-z0-9]preview$/i.exec(name);
  if (preview !== null) {
    const parsed = parseModelFamily(name.slice(0, preview.index));
    return parsed === null || parsed.family.names
      ? null
      : {
          ...parsed,
          variant: [parsed.variant, "preview"].filter(Boolean).join(" "),
        };
  }
  const tokens = tokensOf(name);
  const family = familyOf(tokens);
  if (family === null) return null;
  const unmarked = tokens.slice(tokens.indexOf(family.token) + 1);
  const marked = unmarked[0]?.slice(family.versionMark?.length);
  const after =
    family.versionMark !== undefined &&
    unmarked[0]?.startsWith(family.versionMark) &&
    VERSION_PART.test(marked!)
      ? [marked!, ...unmarked.slice(1)]
      : unmarked;
  const last = after[after.length - 1];
  const buildStamp =
    after.length > 1 && last !== undefined && BUILD_STAMP.test(last)
      ? last
      : undefined;
  const rest = buildStamp === undefined ? after : after.slice(0, -1);
  const versionOf = (parts: readonly string[]) =>
    parts.length > 0 && parts.every((p) => VERSION_PART.test(p))
      ? parts.map((p) => Number(p.replace(/^v/, "")))
      : null;
  if (family.sizes.length === 0 && !family.variantSuffix) {
    if (rest.length < 1 || rest.length > 2) return null;
    const version = versionOf(rest);
    return version === null
      ? null
      : {
          family,
          size: family.token,
          version,
          ...(buildStamp !== undefined && { buildStamp }),
        };
  }
  if (family.variantSuffix) {
    const paramCount = rest.find((p) => /^\d+b$/.test(p));
    const paramSize = paramCount && { variant: paramCount.toUpperCase() };
    if (family.sizes.length === 0) {
      const version = versionOf(rest.slice(0, 2));
      return version === null
        ? null
        : { family, size: family.token, version, ...paramSize };
    }
    for (const size of family.sizes) {
      const at = rest.indexOf(size);
      if (at < 0) continue;
      const before = versionOf(rest.slice(Math.max(0, at - 2), at));
      if (before !== null)
        return {
          family,
          size,
          version: before,
          ...paramSize,
          ...(buildStamp !== undefined && { buildStamp }),
        };
      const tail = rest.slice(at + 1, at + 3);
      const parts = tail.findIndex((p) => !VERSION_PART.test(p));
      const after = versionOf(tail.slice(0, parts < 0 ? 2 : parts));
      if (after !== null)
        return {
          family,
          size,
          version: after,
          ...paramSize,
          ...(buildStamp !== undefined && { buildStamp }),
        };
      if (at === 0 && family.versionless)
        return { family, size, version: [], ...paramSize };
    }
    return null;
  }
  for (const size of family.sizes) {
    if (rest.length < 2 || rest.length > 3) continue;
    const version =
      rest[0] === size
        ? versionOf(rest.slice(1))
        : rest[rest.length - 1] === size
          ? versionOf(rest.slice(0, -1))
          : null;
    if (version !== null)
      return {
        family,
        size,
        version,
        ...(buildStamp !== undefined && { buildStamp }),
      };
  }
  const variant =
    rest.length >= 2 &&
    !VERSION_PART.test(rest[rest.length - 1]!) &&
    /^[a-z][a-z0-9]*$/.test(rest[rest.length - 1]!)
      ? rest[rest.length - 1]
      : undefined;
  const versionParts = variant === undefined ? rest : rest.slice(0, -1);
  const tierless =
    versionParts.length >= 1 && versionParts.length <= 2
      ? versionOf(versionParts)
      : null;
  return tierless === null
    ? null
    : {
        family,
        size: family.token,
        version: tierless,
        ...(variant !== undefined && { variant }),
        ...(buildStamp !== undefined && { buildStamp }),
      };
}

const entryLabel = (parsed: ParsedModel) => {
  const version = [
    `${parsed.family.versionMark?.toUpperCase() ?? ""}${parsed.version.join(".")}`,
    parsed.variant,
  ]
    .filter(Boolean)
    .join(" ");
  return parsed.family.names
    ? parsed.size
    : parsed.family.sizes.length === 0 || parsed.size === parsed.family.token
      ? version
      : `${parsed.size.charAt(0).toUpperCase()}${parsed.size.slice(1)} ${version}`.trimEnd();
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the chat's own name for a matched model, family
 * then size or version (`Claude Opus 5.5`, `GLM 5.3`); a name the parser does
 * not match has no pretty name and the caller keeps its old label.
 */
export function prettyModelLabel(name: string): string | null {
  const parsed = parseModelFamily(name);
  return parsed === null ? null : `${parsed.family.name} ${entryLabel(parsed)}`;
}

export function compareVersions(
  a: readonly number[],
  b: readonly number[],
): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export interface ModelOption {
  group: ModelGroup;
  model: CatalogModelView;
}

export interface MenuEntry {
  key: string;
  label: string;
  options: ModelOption[];
}

export interface FamilyModel extends ParsedModel, MenuEntry {}

export interface FamilySection {
  family: ModelFamily;
  newest: FamilyModel[];
  more: MenuEntry[];
  expanded: MenuEntry[];
}

export interface OtherSection {
  models: MenuEntry[];
  unlisted: ModelGroup[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one entry per size tier holding the newest
 * version any provider lists, one option per provider offering that version;
 * collapsed it lists those by size, largest first, and open it lists every
 * entry by version newest first, then by size largest first. Older versions
 * and models of a known family whose size or variant is not recognised sit
 * behind that family's More; a model of no known family is one entry under
 * Other. A name another name of the same provider already represents stays
 * an entry of its own there, so no selectable name is lost. A provider that
 * listed nothing is kept for its listing state. A released model leads its
 * variants of the same version and size, a preview among them. An internal
 * model is never an entry, so no menu offers it.
 */
export function familyModelGroups(groups: readonly ModelGroup[]): {
  families: FamilySection[];
  other: OtherSection;
} {
  const recognized = new Map<string, FamilyModel>();
  const loose = new Map<
    string,
    { family: ModelFamily | null; entry: MenuEntry }
  >();
  const unlisted: ModelGroup[] = [];
  const addLoose = (
    family: ModelFamily | null,
    group: ModelGroup,
    model: CatalogModelView,
  ) => {
    const key = `${family?.token ?? "other"}/${model.upstreamId.toLowerCase()}`;
    let found = loose.get(key);
    if (found === undefined) {
      found = {
        family,
        entry: { key, label: model.upstreamId, options: [] },
      };
      loose.set(key, found);
    }
    if (
      !found.entry.options.some(
        (o) => o.group.connectionId === group.connectionId,
      )
    )
      found.entry.options.push({ group, model });
  };
  for (const group of groups) {
    if (group.models.length === 0) {
      unlisted.push(group);
      continue;
    }
    for (const model of group.models) {
      if (internalModel(model.upstreamId)) continue;
      const parsed = parseModelFamily(model.name);
      const family = parsed?.family ?? familyOf(tokensOf(model.name));
      if (parsed === null) {
        addLoose(family, group, model);
        continue;
      }
      const key = `${parsed.family.token}/${parsed.size}/${parsed.version.join(".")}${parsed.variant ? `/${parsed.variant}` : ""}`;
      let entry = recognized.get(key);
      if (entry === undefined) {
        entry = {
          ...parsed,
          key,
          label: entryLabel(parsed),
          options: [],
        };
        recognized.set(key, entry);
      }
      if (
        entry.options.some((o) => o.group.connectionId === group.connectionId)
      )
        continue;

      entry.options.push({ group, model });
    }
  }
  const families = MODEL_FAMILIES.map((family) => {
    const versioned = [...recognized.values()]
      .filter((e) => e.family === family)
      .sort(
        (a, b) =>
          compareVersions(b.version, a.version) ||
          family.sizes.indexOf(b.size) - family.sizes.indexOf(a.size) ||
          Number(a.variant !== undefined) - Number(b.variant !== undefined),
      );
    const newest: FamilyModel[] = [];
    if (family.names) {
      for (const name of family.names) {
        const entry = versioned.find((e) => e.size === name);
        if (entry !== undefined) newest.push(entry);
      }
      return { family, newest, more: [], expanded: newest };
    }
    const sizes =
      family.sizes.length === 0 ? [family.token] : [...family.sizes].reverse();
    for (const size of sizes) {
      const entry = versioned.find((e) => e.size === size);
      if (entry !== undefined) newest.push(entry);
    }
    const variants = [...loose.values()]
      .filter((l) => l.family?.token === family.token)
      .map((l) => l.entry);
    return {
      family,
      newest,
      more: [...versioned.filter((e) => !newest.includes(e)), ...variants],
      expanded: [...versioned, ...variants],
    };
  }).filter((section) => section.newest.length > 0 || section.more.length > 0);
  return {
    families,
    other: {
      models: [...loose.values()]
        .filter((l) => l.family === null)
        .map((l) => l.entry),
      unlisted,
    },
  };
}
