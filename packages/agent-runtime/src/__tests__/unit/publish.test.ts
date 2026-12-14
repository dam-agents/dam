import { afterEach, describe, expect, it, vi } from "vitest";
import { ok } from "agent-runtime-api";
import type { SkillPublishInput } from "agent-runtime-api";
import type { GitProtocolClient } from "../../modules/git/protocol-client.js";
import { createGitHubRestClient } from "../../modules/skills/infrastructure/github-rest-client.js";
import type { LocalSkillRepository } from "../../modules/skills/infrastructure/local-skill-repository.js";
import type { SkillPath } from "../../modules/skills/domain/skill-path.js";
import { createSkillsService } from "../../modules/skills/services/skills-service.js";

interface RecordedCall {
  method: string;
  url: string;
  body: unknown;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function makePublishEnv(opts: {
  files: { relPath: string; content: string; base64?: boolean }[];
  failAt?: { path: string; status: number; body?: unknown };
  now?: () => Date;
}) {
  const calls: RecordedCall[] = [];
  let blobCount = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (inputUrl: string | URL, init?: RequestInit) => {
      const url = String(inputUrl);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });

      const pathname = new URL(url).pathname;
      if (opts.failAt && pathname === opts.failAt.path) {
        return new Response(
          JSON.stringify(opts.failAt.body ?? { message: "boom" }),
          { status: opts.failAt.status },
        );
      }
      if (method === "GET" && pathname === "/repos/acme/skills-repo") {
        return new Response(JSON.stringify({ default_branch: "main" }), {
          status: 200,
        });
      }
      if (
        method === "GET" &&
        pathname === "/repos/acme/skills-repo/git/refs/heads/main"
      ) {
        return new Response(JSON.stringify({ object: { sha: "head-sha" } }), {
          status: 200,
        });
      }
      if (
        method === "POST" &&
        pathname === "/repos/acme/skills-repo/git/blobs"
      ) {
        blobCount += 1;
        return new Response(JSON.stringify({ sha: `blob-sha-${blobCount}` }), {
          status: 201,
        });
      }
      if (
        method === "POST" &&
        pathname === "/repos/acme/skills-repo/git/trees"
      ) {
        return new Response(JSON.stringify({ sha: "tree-sha" }), {
          status: 201,
        });
      }
      if (
        method === "POST" &&
        pathname === "/repos/acme/skills-repo/git/commits"
      ) {
        return new Response(JSON.stringify({ sha: "commit-sha" }), {
          status: 201,
        });
      }
      if (
        method === "POST" &&
        pathname === "/repos/acme/skills-repo/git/refs"
      ) {
        return new Response(JSON.stringify({ ref: "refs/heads/created" }), {
          status: 201,
        });
      }
      if (method === "POST" && pathname === "/repos/acme/skills-repo/pulls") {
        return new Response(
          JSON.stringify({ html_url: "https://example/pr/1" }),
          { status: 201 },
        );
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    }),
  );

  const github = createGitHubRestClient({
    token: () => "tok",
    sleep: async () => {},
  });
  const repo = {
    readLocal: async () => ok({ files: opts.files }),
  } as unknown as LocalSkillRepository;
  const service = createSkillsService({
    github,
    git: {} as GitProtocolClient,
    repo,
    skillPaths: ["/home/.claude/skills" as SkillPath],
    pristineSkillPaths: [],
    now: opts.now ?? (() => new Date(0)),
    log: () => {},
  });

  return { service, calls };
}

const input = (path?: string): SkillPublishInput => ({
  name: "my-skill",
  owner: "acme",
  repo: "skills-repo",
  title: "Add my-skill",
  body: "Published from agent",
  ...(path !== undefined ? { path } : {}),
});

describe("skills publish", () => {
  it("defaults to skills/ and sends the Git Data + PR sequence with text and binary blobs", async () => {
    let nowCalls = 0;
    const { service, calls } = makePublishEnv({
      files: [
        { relPath: "SKILL.md", content: "# hi" },
        { relPath: "assets/icon.png", content: "iVBORw0KGgo=", base64: true },
      ],
      now: () => {
        nowCalls += 1;
        return new Date(0);
      },
    });

    const res = await service.publish(input());
    expect(res).toEqual(
      ok({
        prUrl: "https://example/pr/1",
        branch: "platform/publish-my-skill-19700101000000",
      }),
    );
    expect(nowCalls).toBe(1);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /repos/acme/skills-repo",
      "GET /repos/acme/skills-repo/git/refs/heads/main",
      "POST /repos/acme/skills-repo/git/blobs",
      "POST /repos/acme/skills-repo/git/blobs",
      "POST /repos/acme/skills-repo/git/trees",
      "POST /repos/acme/skills-repo/git/commits",
      "POST /repos/acme/skills-repo/git/refs",
      "POST /repos/acme/skills-repo/pulls",
    ]);
    expect(calls[2]!.body).toEqual({ content: "# hi", encoding: "utf-8" });
    expect(calls[3]!.body).toEqual({
      content: "iVBORw0KGgo=",
      encoding: "base64",
    });
    expect(calls[4]!.body).toEqual({
      base_tree: "head-sha",
      tree: [
        {
          path: "skills/my-skill/SKILL.md",
          mode: "100644",
          type: "blob",
          sha: "blob-sha-1",
        },
        {
          path: "skills/my-skill/assets/icon.png",
          mode: "100644",
          type: "blob",
          sha: "blob-sha-2",
        },
      ],
    });
    expect(calls[5]!.body).toEqual({
      message: "Add my-skill skill",
      tree: "tree-sha",
      parents: ["head-sha"],
      author: {
        name: "Platform",
        email: "platform-publish@users.noreply.github.com",
      },
    });
    expect(calls[6]!.body).toEqual({
      ref: "refs/heads/platform/publish-my-skill-19700101000000",
      sha: "commit-sha",
    });
    expect(calls[7]!.body).toEqual({
      title: "Add my-skill",
      body: "Published from agent",
      head: "platform/publish-my-skill-19700101000000",
      base: "main",
    });
  });

  it("publishes into the source's configured subdir", async () => {
    const { service, calls } = makePublishEnv({
      files: [{ relPath: "SKILL.md", content: "# hi" }],
    });
    const res = await service.publish(input(".claude/skills"));
    expect(res.ok).toBe(true);
    const treeCall = calls.find((c) => c.url.endsWith("/git/trees"));
    expect(treeCall?.body).toEqual({
      base_tree: "head-sha",
      tree: [
        {
          path: ".claude/skills/my-skill/SKILL.md",
          mode: "100644",
          type: "blob",
          sha: "blob-sha-1",
        },
      ],
    });
  });

  // TEST_SCENARIO: a failing intermediate POST returns that first upstream error immediately without retrying or issuing later write calls.
  it("stops on the first failing intermediate request", async () => {
    let nowCalls = 0;
    const { service, calls } = makePublishEnv({
      files: [{ relPath: "SKILL.md", content: "# hi" }],
      failAt: {
        path: "/repos/acme/skills-repo/git/trees",
        status: 422,
        body: { message: "tree invalid" },
      },
      now: () => {
        nowCalls += 1;
        return new Date(0);
      },
    });

    const res = await service.publish(input());
    expect(res).toEqual({
      ok: false,
      error: {
        kind: "UpstreamGitHubError",
        method: "POST",
        path: "/repos/acme/skills-repo/git/trees",
        status: 422,
        body: { message: "tree invalid" },
      },
    });
    expect(nowCalls).toBe(0);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /repos/acme/skills-repo",
      "GET /repos/acme/skills-repo/git/refs/heads/main",
      "POST /repos/acme/skills-repo/git/blobs",
      "POST /repos/acme/skills-repo/git/trees",
    ]);
  });
});
