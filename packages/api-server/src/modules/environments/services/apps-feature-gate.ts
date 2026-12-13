import { TRPCError } from "@trpc/server";
import type { EnvironmentsServiceImpl } from "./environments-service.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: an owner's Apps as one request reads them, where
 * making a new one waits for the Apps feature: on for the install, or turned
 * on by the owner where the install leaves it to each person. Everything
 * else an owner or an Agent does to the Apps that exist still works with the
 * feature off, so turning it off strands none of them.
 */
export function appsGatedByFeature(
  apps: EnvironmentsServiceImpl,
  featureOn: () => Promise<boolean>,
): EnvironmentsServiceImpl {
  return {
    ...apps,
    async create(owningAgentId, input, by) {
      if (!(await featureOn()))
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Apps are off for this account: its owner turns on the Apps feature in Settings",
        });
      return apps.create(owningAgentId, input, by);
    },
  };
}
