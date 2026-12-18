import { TRPCError } from "@trpc/server";
import {
  formatJobRef,
  type JobView,
  type SatelliteView,
  type SatellitesService,
} from "api-server-api";
import { isOnline } from "../domain/admission.js";
import { isTerminal } from "../domain/types.js";
import type { SatellitesRepository } from "../infrastructure/satellites-repository.js";
import type { SatelliteFileChannel } from "./file-channel.js";

export interface SatellitesServiceDeps {
  repo: SatellitesRepository;
  fileChannel: Pick<
    SatelliteFileChannel,
    "revoke" | "satelliteOffline" | "clearRevoked"
  >;
  owner: string;
  agentBinding: readonly string[] | "*";
  isAgentOwnedBy: (agentId: string, owner: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent carries the restricted mark. A Restricted Agent is given no Satellite: what it sent there would reach a machine outside the platform's network control. */
  isRestrictedAgent: (agentId: string) => Promise<boolean>;
  deliverOutcome: (input: {
    owner: string;
    agentId: string;
    satellite: string;
    sequence: number;
  }) => Promise<void>;
  stopDispatch: (
    scope: { satellite?: string; agentId?: string },
    reason: string,
  ) => Promise<void>;
  now?: () => Date;
}

const CANCEL_ATTEMPTS = 3;

export function createSatellitesService(
  deps: SatellitesServiceDeps,
): SatellitesService {
  const now = deps.now ?? (() => new Date());
  const binding = deps.agentBinding;
  const bound = (agentId: string): boolean =>
    binding === "*" || binding.includes(agentId);

  function mustBind(agentId: string): void {
    if (!bound(agentId))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `API key is not bound to agent ${agentId}`,
      });
  }

  async function mustExist(name: string): Promise<void> {
    if ((await deps.repo.get(deps.owner, name)) === null)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `no satellite "${name}"`,
      });
  }

  return {
    async list(): Promise<SatelliteView[]> {
      const at = now();
      const rows = await deps.repo.listForOwner(deps.owner);
      return Promise.all(
        rows.map(async (row) => ({
          name: row.name,
          kind: row.kind,
          filesWritable: row.filesWritable,
          description: row.description,
          host: row.host,
          online: isOnline(row, at),
          draining: row.draining,
          lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
          tools: row.tools,
          maxConcurrent: row.maxConcurrent,
          activeJobs: (await deps.repo.activeJobs(deps.owner, row.name)).length,
          grantedAgentIds: (
            await deps.repo.grantedAgentIds(deps.owner, row.name)
          ).filter(bound),
        })),
      );
    },

    async remove(name: string): Promise<void> {
      await mustExist(name);
      await deps.stopDispatch({ satellite: name }, "satellite removed");
      await deps.repo.remove(deps.owner, name);
      await deps.fileChannel.satelliteOffline(deps.owner, name);
    },

    async grant(name: string, agentId: string): Promise<void> {
      mustBind(agentId);
      await mustExist(name);
      if (!(await deps.isAgentOwnedBy(agentId, deps.owner)))
        throw new TRPCError({ code: "FORBIDDEN", message: "not your agent" });
      if (await deps.isRestrictedAgent(agentId))
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "This agent is restricted, so it is given no Satellite: what it sent there would leave the platform's network control.",
        });
      await deps.repo.grant(deps.owner, name, agentId);
      await deps.fileChannel.clearRevoked(deps.owner, name, agentId);
    },

    async revoke(name: string, agentId: string): Promise<void> {
      mustBind(agentId);
      await mustExist(name);
      await deps.repo.revoke(deps.owner, name, agentId);
      await deps.stopDispatch(
        { satellite: name, agentId },
        "the agent's access to this satellite was revoked",
      );
      await deps.fileChannel.revoke(deps.owner, name, agentId);
    },

    async listJobs(name: string): Promise<JobView[]> {
      await mustExist(name);
      const jobs = await deps.repo.listJobs(deps.owner, name);
      return jobs
        .filter((job) => bound(job.agentId))
        .map((job) => ({
          satellite: job.satellite,
          sequence: job.sequence,
          ref: formatJobRef(job.satellite, job.sequence),
          agentId: job.agentId,
          tool: job.tool,
          args: job.args,
          status: job.status,
          exitCode: job.exitCode,
          startedAt: job.startedAt?.toISOString() ?? null,
          endedAt: job.endedAt?.toISOString() ?? null,
          createdAt: job.createdAt.toISOString(),
        }));
    },

    async cancelJob(name: string, sequence: number): Promise<void> {
      await mustExist(name);
      for (let attempt = 0; attempt < CANCEL_ATTEMPTS; attempt++) {
        const satellite = await deps.repo.get(deps.owner, name);
        const job = await deps.repo.getJob(deps.owner, name, sequence);
        if (satellite === null || job === null || !bound(job.agentId))
          throw new TRPCError({ code: "NOT_FOUND", message: "no such job" });
        const incarnation = satellite.incarnation;
        if (isTerminal(job.status)) return;
        if (job.status === "running") {
          await deps.repo.requestCancel(
            deps.owner,
            name,
            sequence,
            incarnation,
          );
          return;
        }
        const settled = await deps.repo.settle(
          deps.owner,
          name,
          sequence,
          { status: "cancelled", reason: "cancelled before it started" },
          job.status,
          incarnation,
        );
        if (settled === null) continue;
        await deps.deliverOutcome({
          owner: deps.owner,
          agentId: settled.agentId,
          satellite: name,
          sequence,
        });
        return;
      }
    },
  };
}
