import type {
  ConnectionTemplateView,
  EgressPreset,
  FeaturedKitAddress,
  StarterKitView,
} from "api-server-api";
import { match } from "ts-pattern";

import { getBrand } from "../../../brand.js";
import { connectionRequirements, describeAccepts } from "./setup.js";

export const EGRESS_PRESET_LABEL: Record<EgressPreset, string> = {
  none: "No web access",
  trusted: "Trusted sites only",
  all: "Full web access",
};

export const EGRESS_PRESET_DETAIL: Record<EgressPreset, string> = {
  none: "Strict default-deny: no rules are added, so every host needs your approval.",
  trusted: "Trusted defaults: npm, PyPI, GitHub, Anthropic and similar.",
  all: "Every host is allowed.",
};

export function kitEgressPreset(
  kit: Pick<StarterKitView, "egressPreset">,
): EgressPreset {
  return kit.egressPreset ?? "trusted";
}

const CATEGORY_ORDER: StarterKitView["category"][] = [
  "software",
  "knowledge",
  "productivity",
  "research",
  "other",
];

export const CATEGORY_LABEL: Record<StarterKitView["category"], string> = {
  software: "Software",
  knowledge: "Knowledge",
  productivity: "Productivity",
  research: "Research",
  other: "Other",
};

interface KitTag {
  key: string;
  label: string;
  iconSlug?: string;
}

export function requiredConnectionTags(
  kit: Pick<StarterKitView, "connections">,
  templates: readonly ConnectionTemplateView[],
  templateById: ReadonlyMap<string, ConnectionTemplateView>,
): KitTag[] {
  return connectionRequirements(kit)
    .filter((req) => req.required)
    .map((req) => {
      const first = templates.find(
        (t) =>
          req.accepts.includes(t.id) ||
          (t.family && req.accepts.includes(t.family.id)),
      );
      return {
        key: req.accepts.join("|"),
        label: describeAccepts(req.accepts, templateById),
        ...(first?.iconSlug ? { iconSlug: first.iconSlug } : {}),
      };
    });
}

export const KIT_SOURCES = ["team", "community"] as const;

export type KitSource = (typeof KIT_SOURCES)[number];

export function kitSourceLabel(source: KitSource): string {
  return match(source)
    .with("team", () => `${getBrand().name} team`)
    .with("community", () => "Community")
    .exhaustive();
}

export function kitSource(kit: Pick<StarterKitView, "publisher">): KitSource {
  return match(kit.publisher)
    .with(undefined, { kind: "team" }, (): KitSource => "team")
    .with({ kind: "user" }, (): KitSource => "community")
    .exhaustive();
}

export function matchesSearch(kit: StarterKitView, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;
  return (
    kit.name.toLowerCase().includes(q) ||
    kit.description.toLowerCase().includes(q) ||
    (kit.tagline?.toLowerCase().includes(q) ?? false) ||
    kit.id.toLowerCase().includes(q)
  );
}

export function categoriesPresent(
  kits: readonly StarterKitView[],
): StarterKitView["category"][] {
  return CATEGORY_ORDER.filter((c) => kits.some((k) => k.category === c));
}

export function kitsByCategory(
  kits: readonly StarterKitView[],
): { category: StarterKitView["category"]; kits: StarterKitView[] }[] {
  return categoriesPresent(kits).map((category) => ({
    category,
    kits: sortKits(kits.filter((kit) => kit.category === category)),
  }));
}

export function sortKits(kits: readonly StarterKitView[]): StarterKitView[] {
  return [...kits].sort(
    (a, b) =>
      CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

export function resolveFeaturedKits(
  addresses: readonly FeaturedKitAddress[],
  kits: readonly StarterKitView[],
): StarterKitView[] {
  const found = addresses.flatMap((address) => {
    const kit = kits.find(
      (k) => k.catalog === address.catalog && k.id === address.id,
    );
    return kit ? [kit] : [];
  });
  return [...new Set(found)];
}
