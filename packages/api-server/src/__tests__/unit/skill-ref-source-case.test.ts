// TEST_OVERVIEW: A Skill Source on github.com is stored with its owner and repository in lower case. A skill ref is stored with the same normalised URL, whatever URL the install names, such as the capitalised URL a Starter Kit's kit.yaml names. So an update replaces the ref, and an uninstall removes it, however the URL is written.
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

function agentWithRef(installed: SkillRef[] = []) {
  const sources: SkillSource[] = [
    { id: "qiskit", name: "qiskit", gitUrl: SOURCE_URL },
  ];
  const refs: SkillRef[] = installed.map((r) => ({ ...r }));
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

const installedRef: SkillRef = {
  source: SOURCE_URL,
  name: NAME,
  version: OLD_SHA,
};

describe("a skill named by a capitalised github.com URL", () => {
  // TEST_SCENARIO: an agent has no skill yet, and a kit installs one from https://github.com/Qiskit/skills; the ref is stored with the source's lower-case URL, so the source and the ref match.
  it("is stored with the normalised source URL", async () => {
    const { svc, refs } = agentWithRef();
    await svc.applyBatch({
      agentId: "agent-1",
      install: [{ source: KIT_URL, name: NAME, version: NEW_SHA }],
      uninstall: [],
    });
    expect(refs).toEqual([
      expect.objectContaining({ source: SOURCE_URL, version: NEW_SHA }),
    ]);
  });

  // TEST_SCENARIO: the skill is installed from the lower-case source, and a client installs it again by the capitalised URL; the update replaces the ref, and adds no second ref for the same skill.
  it("replaces the installed ref when installed again", async () => {
    const { svc, refs } = agentWithRef([installedRef]);
    await svc.install({
      agentId: "agent-1",
      source: KIT_URL,
      name: NAME,
      version: NEW_SHA,
    });
    expect(refs).toEqual([
      expect.objectContaining({ source: SOURCE_URL, version: NEW_SHA }),
    ]);
  });

  // TEST_SCENARIO: a client uninstalls the skill by the capitalised URL; the ref stored with the lower-case URL is removed, not left behind while the call reports success.
  it("removes the installed ref when uninstalled", async () => {
    const { svc, refs } = agentWithRef([installedRef]);
    const remaining = await svc.uninstall({
      agentId: "agent-1",
      source: KIT_URL,
      name: NAME,
    });
    expect(refs).toEqual([]);
    expect(remaining).toEqual([]);
  });
});
