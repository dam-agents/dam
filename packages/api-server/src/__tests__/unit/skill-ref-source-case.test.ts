// TEST_OVERVIEW: A Skill Source on github.com is stored with its owner and repository in lower case, but a skill ref keeps the source URL it was installed with, such as the capitalised URL a Starter Kit's kit.yaml names. Install and uninstall must still find that ref by its source, so an update replaces it and an uninstall removes it.
import { describe, expect, it } from "vitest";
import type { SkillRef, SkillSource } from "api-server-api";
import type { AgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import type { AgentSkillsRepository } from "../../modules/skills/infrastructure/agent-skills-repository.js";
import type { SkillsRepository } from "../../modules/skills/infrastructure/skills-repository.js";
import {
  createSkillsService,
  type SkillsServiceDeps,
} from "../../modules/skills/services/skills-service.js";

const KIT_URL = "https://github.com/Qiskit/skills";
const SOURCE_URL = "https://github.com/qiskit/skills";
const OLD_SHA = "d031f75000000000000000000000000000000000";
const NEW_SHA = "f6312f4000000000000000000000000000000000";
const NAME = "select-error-mitigation";

function agentWithKitRef() {
  const sources: SkillSource[] = [
    { id: "qiskit", name: "qiskit", gitUrl: SOURCE_URL },
  ];
  const refs: SkillRef[] = [{ source: KIT_URL, name: NAME, version: OLD_SHA }];
  const sameKey = (a: { source: string; name: string }, b: typeof a) =>
    a.source === b.source && a.name === b.name;
  const svc = createSkillsService({
    agentsRepo: {
      get: async () => ({ id: "agent-1", ready: true }),
      ensureReady: async () => {},
      list: async () => [{ id: "agent-1" }],
    } as unknown as AgentsRepository,
    repo: {
      list: async () => sources,
      get: async (id: string) => sources.find((s) => s.id === id) ?? null,
    } as unknown as SkillsRepository,
    agentSkillsRepo: {
      listSkills: async () => refs.map((r) => ({ ...r })),
      upsertSkill: async (_agentId: string, ref: SkillRef) => {
        const at = refs.findIndex((r) => sameKey(r, ref));
        if (at === -1) refs.push(ref);
        else refs[at] = ref;
      },
      removeSkill: async (
        _agentId: string,
        key: { source: string; name: string },
      ) => {
        const at = refs.findIndex((r) => sameKey(r, key));
        if (at !== -1) refs.splice(at, 1);
      },
    } as unknown as AgentSkillsRepository,
    runtimeMutator: {
      bump: async () => {},
      enqueueAfterCommit: async () => {},
    },
    unitOfWork: async (fn: (tx: unknown) => Promise<void>) => fn({}),
    seedSources: [],
    owner: "owner-1",
    surface: "test",
    egressDenies: () => async () => false,
  } as unknown as SkillsServiceDeps);
  return { svc, refs };
}

describe("a skill ref installed with a capitalised github.com URL", () => {
  // TEST_SCENARIO: the kit installed the skill from https://github.com/Qiskit/skills, and the CLI now installs it again from the registered source, whose URL is lower case; the update must replace the old ref, not add a second ref for the same skill.
  it("is replaced when the skill is installed again from its source", async () => {
    const { svc, refs } = agentWithKitRef();
    await svc.install({
      agentId: "agent-1",
      source: SOURCE_URL,
      name: NAME,
      version: NEW_SHA,
    });
    expect(refs.filter((r) => r.name === NAME)).toEqual([
      expect.objectContaining({ version: NEW_SHA }),
    ]);
  });

  // TEST_SCENARIO: the CLI uninstalls the skill by the registered source's lower-case URL; the ref the kit recorded with the capitalised URL must be removed, not left behind while the call reports success.
  it("is removed when the skill is uninstalled by its source", async () => {
    const { svc, refs } = agentWithKitRef();
    const remaining = await svc.uninstall({
      agentId: "agent-1",
      source: SOURCE_URL,
      name: NAME,
    });
    expect(refs).toEqual([]);
    expect(remaining).toEqual([]);
  });
});
