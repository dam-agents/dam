import { findSensitiveSpans } from "../domain/sensitive-query.js";
import type { QueryInspector } from "./web-search-hold.js";

// UNIT_BOUNDARY_DESCRIPTION: the query inspector every install has: the platform's own patterns for personal data and secrets, run in the api-server, so no query leaves the cluster to be checked.
export function createPatternQueryInspector(): QueryInspector {
  return {
    inspect: (query) => Promise.resolve(findSensitiveSpans(query)),
  };
}
