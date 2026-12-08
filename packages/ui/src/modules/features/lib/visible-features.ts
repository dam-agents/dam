import {
  type FeatureId,
  type FeatureLevel,
  type FeatureModes,
  featuresOfLevel,
} from "api-server-api";

type Install = { features: FeatureModes } | undefined;

/* UNIT_BOUNDARY_DESCRIPTION: the features whose switch is offered only while the
 * install says `user` for them explicitly. Each of these ships dormant, so an
 * api-server from before the feature, still answering during a rolling deploy,
 * omits its mode; reading that omission as `user` would offer a switch on an
 * install that never opted in, which is the one thing a dormant feature must not
 * do. Every other feature keeps the older fallback. */
const EXPLICIT_USER_ONLY: ReadonlySet<FeatureId> = new Set([
  "slack-dm-actions",
]);

// UNIT_BOUNDARY_DESCRIPTION: whether Settings offers a switch for a feature. A feature the install pins on or off is left out, since the switch would change nothing. Nothing is offered until the install has answered, so no row flashes in and out on load. A current api-server names every feature (see `EXPLICIT_USER_ONLY` for the ones that must be named).
export function isFeatureOffered(id: FeatureId, install: Install): boolean {
  if (!install) return false;
  if (EXPLICIT_USER_ONLY.has(id)) return install.features[id] === "user";
  return (install.features[id] ?? "user") === "user";
}

// UNIT_BOUNDARY_DESCRIPTION: the features of one level that Settings offers a switch for. The Experimental features tab shows itself only while this is not empty for its level.
export function offeredFeatures(
  level: FeatureLevel,
  install: Install,
): FeatureId[] {
  return featuresOfLevel(level).filter((id) => isFeatureOffered(id, install));
}
