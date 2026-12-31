import type { LocalSkill, Skill, SkillSource } from "api-server-api";
import { platformSkillFeature } from "api-server-api";
import { useMemo } from "react";

import { repoSlug } from "@/lib/git-source";

import {
  latestPublishByName,
  resolveTrackTarget,
  type TrackTarget,
} from "../components/skills/publish-target.js";
import { publishedDuplicatesBySource } from "../components/skills/published-duplicates.js";
import { isDrifted } from "../components/skills/skill-drift.js";
import { sameSourcePath } from "../lib/skill-identity.js";
import type { SkillsSurface } from "./use-skills-surface.js";

function filterByQuery<T extends { name: string; description: string }>(
  items: T[],
  query: string,
): T[] {
  const needle = query.toLowerCase();
  if (!needle) return items;
  return items.filter((item) =>
    `${item.name} ${item.description}`.toLowerCase().includes(needle),
  );
}

export interface SkillsDerivations {
  q: string;
  searching: boolean;
  publishableSources: SkillSource[];
  listBySource: ReadonlyMap<string, Skill[]>;
  suppressedBySource: ReadonlyMap<string, ReadonlySet<string>>;
  totals: { skills: number; sources: number; on: number };
  shownCreatedHere: LocalSkill[];
  shownPlatform: LocalSkill[];
  shownBuiltIn: LocalSkill[];
  filteredBySource: ReadonlyMap<string, ReadonlySet<string>> | null;
  shownSources: SkillSource[];
  matchCount: number | null;
  drifted: Skill[];
  trackTargets: ReadonlyMap<string, TrackTarget>;
  snapshotRows: { label: string; names: string[]; capturedAt?: string }[];
  snapshotOnCount: number;
}

export function useSkillsDerivations(
  surface: SkillsSurface,
  opts: { readOnly: boolean; query: string },
): SkillsDerivations {
  const {
    sources,
    skillsBySource,
    errorBySource,
    standalone,
    standaloneSnapshot,
    publishes,
    installed,
    installedRef,
  } = surface;
  const { readOnly, query } = opts;

  const publishableSources = useMemo(
    () => sources.filter((s) => s.canPublish),
    [sources],
  );

  const createdHere = useMemo(
    () =>
      standalone.filter((s) => s.origin === undefined || s.origin === "user"),
    [standalone],
  );
  const platform = useMemo(
    () => standalone.filter((s) => platformSkillFeature(s) !== undefined),
    [standalone],
  );
  const builtIn = useMemo(
    () =>
      standalone.filter(
        (s) =>
          (s.origin === "system" || s.origin === "system-modified") &&
          platformSkillFeature(s) === undefined,
      ),
    [standalone],
  );

  const suppressedBySource = useMemo(
    () =>
      publishedDuplicatesBySource(
        standalone,
        publishes,
        sources,
        skillsBySource,
      ),
    [standalone, publishes, sources, skillsBySource],
  );

  const q = readOnly ? "" : query.trim().toLowerCase();
  const searching = q.length > 0;

  const listBySource = useMemo(() => {
    const out = new Map<string, Skill[]>();
    for (const src of sources) {
      const scanned = skillsBySource[src.id];
      if (scanned === undefined) continue;
      const suppressed = suppressedBySource.get(src.id);
      out.set(
        src.id,
        suppressed ? scanned.filter((s) => !suppressed.has(s.name)) : scanned,
      );
    }
    return out;
  }, [sources, skillsBySource, suppressedBySource]);

  const totals = useMemo(() => {
    let skills = createdHere.length + platform.length + builtIn.length;
    let on = 0;
    for (const list of listBySource.values()) {
      skills += list.length;
      on += list.filter((s) => installedRef(s) !== undefined).length;
    }
    return { skills, sources: sources.length, on };
  }, [
    createdHere.length,
    platform.length,
    builtIn.length,
    listBySource,
    installedRef,
    sources,
  ]);

  const shownCreatedHere = useMemo(
    () => filterByQuery(createdHere, q),
    [createdHere, q],
  );
  const shownPlatform = useMemo(
    () => filterByQuery(platform, q),
    [platform, q],
  );
  const shownBuiltIn = useMemo(() => filterByQuery(builtIn, q), [builtIn, q]);
  const filteredBySource = useMemo(() => {
    if (!searching) return null;
    const out = new Map<string, ReadonlySet<string>>();
    for (const [id, list] of listBySource) {
      out.set(id, new Set(filterByQuery(list, q).map((s) => s.name)));
    }
    return out;
  }, [searching, listBySource, q]);

  const shownSources = useMemo(() => {
    if (!filteredBySource) return sources;
    return sources.filter((src) => {
      if (errorBySource[src.id]) return true;
      const matches = filteredBySource.get(src.id);
      return matches === undefined || matches.size > 0;
    });
  }, [filteredBySource, sources, errorBySource]);

  const matchCount = filteredBySource
    ? shownCreatedHere.length +
      shownPlatform.length +
      shownBuiltIn.length +
      [...filteredBySource.values()].reduce((n, names) => n + names.size, 0)
    : null;

  const drifted = useMemo(() => {
    const out: Skill[] = [];
    for (const list of listBySource.values()) {
      for (const skill of list) {
        if (isDrifted(installedRef(skill), skill)) {
          out.push(skill);
        }
      }
    }
    return out;
  }, [listBySource, installedRef]);

  const trackTargets = useMemo(() => {
    const out = new Map<string, TrackTarget>();
    for (const p of latestPublishByName(publishes).values()) {
      if (p.prState !== "merged") continue;
      out.set(p.skillName, resolveTrackTarget(p, sources, skillsBySource));
    }
    return out;
  }, [publishes, sources, skillsBySource]);

  const snapshotRows = useMemo(() => {
    const rows: { label: string; names: string[]; capturedAt?: string }[] = [];
    if (createdHere.length > 0) {
      rows.push({
        label: "Created here",
        names: createdHere.map((s) => s.name),
        ...(standaloneSnapshot
          ? { capturedAt: standaloneSnapshot.capturedAt }
          : {}),
      });
    }
    const unclaimed = [...installed];
    for (const src of sources) {
      const names: string[] = [];
      for (let i = unclaimed.length - 1; i >= 0; i--) {
        const ref = unclaimed[i];
        if (ref.source !== src.gitUrl || !sameSourcePath(ref.path, src.path))
          continue;
        names.unshift(ref.name);
        unclaimed.splice(i, 1);
      }
      if (names.length > 0) rows.push({ label: src.name, names });
    }
    const byUrl = new Map<string, string[]>();
    for (const ref of unclaimed) {
      const names = byUrl.get(ref.source);
      if (names) names.push(ref.name);
      else byUrl.set(ref.source, [ref.name]);
    }
    for (const [gitUrl, names] of byUrl) {
      rows.push({ label: repoSlug(gitUrl), names });
    }
    if (platform.length > 0) {
      rows.push({
        label: "From platform features",
        names: platform.map((s) => s.name),
      });
    }
    if (builtIn.length > 0) {
      rows.push({ label: "With the image", names: builtIn.map((s) => s.name) });
    }
    return rows;
  }, [createdHere, platform, builtIn, installed, sources, standaloneSnapshot]);

  return {
    q,
    searching,
    publishableSources,
    listBySource,
    suppressedBySource,
    totals,
    shownCreatedHere,
    shownPlatform,
    shownBuiltIn,
    filteredBySource,
    shownSources,
    matchCount,
    drifted,
    trackTargets,
    snapshotRows,
    snapshotOnCount: installed.length,
  };
}
