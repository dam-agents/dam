import type {
  ConnectionTemplateView,
  EgressPreset,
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
];

export const CATEGORY_LABEL: Record<StarterKitView["category"], string> = {
  software: "Software",
  knowledge: "Knowledge",
  productivity: "Productivity",
  research: "Research",
};

interface KitBadge {
  key: string;
  label: string;
  iconSlug?: string;
}

export function kitBadges(
  kit: Pick<
    StarterKitView,
    | "schedules"
    | "channels"
    | "connections"
    | "skills"
    | "skillsInKit"
    | "knowledgeBase"
    | "egressPreset"
    | "startupItems"
  >,
  templates: readonly ConnectionTemplateView[],
  templateById: ReadonlyMap<string, ConnectionTemplateView>,
): KitBadge[] {
  const badges: KitBadge[] = [];

  if (kit.schedules.length > 0) {
    badges.push({
      key: "schedules",
      label: `${kit.schedules.length} ${kit.schedules.length === 1 ? "schedule" : "schedules"}`,
    });
  }

  for (const channel of kit.channels) {
    badges.push({
      key: `channel:${channel.type}`,
      label: channel.type === "slack" ? "Slack" : "Telegram",
      iconSlug: channel.type,
    });
  }

  for (const req of connectionRequirements(kit)) {
    const match = templates.find(
      (t) =>
        req.accepts.includes(t.id) ||
        (t.family && req.accepts.includes(t.family.id)),
    );
    badges.push({
      key: `conn:${req.accepts.join("|")}`,
      label: describeAccepts(req.accepts, templateById),
      ...(match?.iconSlug ? { iconSlug: match.iconSlug } : {}),
    });
  }

  if (kit.knowledgeBase) badges.push({ key: "kb", label: "Knowledge base" });

  if (kit.egressPreset && kit.egressPreset !== "trusted")
    badges.push({
      key: "egress",
      label: EGRESS_PRESET_LABEL[kit.egressPreset],
    });

  const skills = kit.skillsInKit.length + kit.skills.length;
  if (skills > 0) {
    badges.push({
      key: "skills",
      label: `${skills} ${skills === 1 ? "skill" : "skills"}`,
    });
  }

  const loginItems = kit.startupItems.length;
  if (loginItems > 0) {
    badges.push({
      key: "login-items",
      label: `${loginItems} ${loginItems === 1 ? "login item" : "login items"}`,
    });
  }
  return badges;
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
