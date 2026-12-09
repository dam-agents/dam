import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  ARTIFACT_TOUCH_MARKER_VERSION,
  ARTIFACT_TITLE_MAX_LENGTH,
  artifactKindSchema,
  PAGE_DATA_MAX_PIECES,
  PAGE_DATA_WRITE_MAX_PIECES,
  pageDataNameSchema,
  pageDataPrefixSchema,
} from "api-server-api";

import { toAgentArtifact } from "./agent-artifact.js";
import { effectiveContentType } from "./domain/artifact-kind.js";
import { securityLog } from "../../core/security-log.js";
import { errorResult, json, run } from "../../core/mcp-tool-result.js";
import type { ArtifactLibraryServiceImpl } from "./services/artifact-library-service.js";

function touched(
  artifact: ReturnType<typeof toAgentArtifact>,
): Record<string, unknown> {
  return {
    ...artifact,
    platform_artifact_touch: {
      v: ARTIFACT_TOUCH_MARKER_VERSION,
      artifactId: artifact.id,
      version: artifact.version,
    },
  };
}

function withPageCheck(
  result: Record<string, unknown>,
  artifact: object,
): Record<string, unknown> {
  const warnings =
    "pageWarnings" in artifact && Array.isArray(artifact.pageWarnings)
      ? artifact.pageWarnings
      : [];
  return warnings.length > 0
    ? { ...result, page_check_warnings: warnings }
    : result;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

const iconInput = z
  .string()
  .optional()
  .describe(
    'Exactly one emoji, e.g. "📈". It marks the artifact in the library and is the favicon of its browser tab. Pick one that tells this artifact apart from the others you published: two artifacts on one subject get different emoji.',
  );

const pieceInput = z.object({
  name: pageDataNameSchema.describe(
    'The piece\'s name, like a file path: "sections/intro.md", "data/costs.json", "img/arch.png". The page reads it with platform.data.get(name).',
  ),
  content: z
    .string()
    .optional()
    .describe("Inline utf-8 text, such as Markdown, JSON or SVG."),
  upload_ref: z
    .string()
    .optional()
    .describe(
      "A completed upload from create_artifact_upload_url, for images, other binary files and big text.",
    ),
  content_type: z
    .string()
    .optional()
    .describe("Media type; guessed from the name's extension when omitted."),
});

const pageDataInput = z
  .array(pieceInput)
  .max(PAGE_DATA_WRITE_MAX_PIECES)
  .optional()
  .describe(
    "Page data pieces to publish with the page (interactive pages only), as in set_artifact_data. Everything the page shows when it opens must come from page data or the HTML itself.",
  );

function pieceInputs(pieces: z.infer<typeof pieceInput>[]) {
  return pieces.map((p) => ({
    name: p.name,
    ...(p.content !== undefined ? { content: p.content } : {}),
    ...(p.upload_ref !== undefined ? { uploadRef: p.upload_ref } : {}),
    ...(p.content_type !== undefined ? { contentType: p.content_type } : {}),
  }));
}

const folderIdInput = z
  .string()
  .optional()
  .describe('Folder id; pass "" to move the artifact out of its folder.');

export function registerArtifactLibraryTools(
  server: McpServer,
  deps: {
    artifactLibrary: ArtifactLibraryServiceImpl;
    agentId: string;
  },
): void {
  const lib = deps.artifactLibrary;

  server.tool(
    "create_artifact",
    "Publish an artifact (HTML page, React/JSX component, markdown, code, text, or a binary file) to the platform artifact library. Always set `icon` as you set `title`, without being asked: one emoji that tells this artifact apart from the others you published. PREFER THIS for handing work products to humans — artifacts outlive this sandbox, are versioned, and render on a share page (HTML/JSX render live; markdown and code render formatted). Content must be a single self-contained file: anything available only in your sandbox — companion files, installed packages, running services — does not exist for viewers, so inline all resources or reference them via absolute public URLs. Provide `content` inline for text, or `upload_ref` from create_artifact_upload_url for anything big or binary. Artifacts are private by default: only the user sees them, in the app. Keep them private until the user picks how to share; publishing is not sharing. Set visibility='public' only when the user asks for a link anyone can open, with no sign-in (the unguessable URL is the access control). Before you publish, call list_artifact_folders: when one of the user's folders fits the artifact by its name, pass its id as `folder_id`; when none fits, leave the artifact ungrouped — do not create a folder unless the user asks for one. A folder the user or your instructions name for this work wins over your own match. Say in your reply whether the artifact is private or public, and which folder it went into, if any. Set `expires_in_hours` only if the platform should permanently delete the artifact after that time. To share it with named people, call set_artifact_sharing after publishing. When the user asks to share, name the three levels and recommend the narrowest that fits: private (only the user, in the app), restricted (only the people the user names, by email address, once they sign in), or public (anyone with the link, with no sign-in). The response includes `internal_link` (platform://artifacts/<id>) — paste it into your chat reply as a markdown link, e.g. [My dashboard](platform://artifacts/<id>), and the user sees an inline chip that opens a live preview beside the chat. That link works only in the app's chat: in a Slack or Telegram message, link `shareUrl` instead. A private artifact has no `shareUrl`, so say there that it must be shared first. A channel message that carries a platform://artifacts link gets the share URL in its place, or is refused while the artifact is private — except in a 1:1 DM between you and your owner, where a private artifact's link becomes the app's artifact page.",
    {
      title: z.string().trim().min(1).max(ARTIFACT_TITLE_MAX_LENGTH),
      icon: iconInput,
      content: z
        .string()
        .optional()
        .describe("Inline utf-8 source (up to 2 MB); use upload_ref beyond."),
      upload_ref: z
        .string()
        .optional()
        .describe("Completed direct upload from create_artifact_upload_url."),
      file_name: z.string().optional(),
      type: artifactKindSchema
        .optional()
        .describe("Auto-detected from file name / content when omitted."),
      folder_id: z
        .string()
        .optional()
        .describe(
          "Id of the user's folder that fits this artifact, from list_artifact_folders; omit to leave it ungrouped.",
        ),
      visibility: z
        .enum(["private", "public"])
        .optional()
        .describe(
          "Defaults to private. Pass 'public' only when the user asked for a public link.",
        ),
      interactive: z
        .boolean()
        .optional()
        .describe(
          "HTML that reads page data, sends you prompts and shares live state with a server you run. Set it when the page must act or keep state with you, such as a dashboard whose buttons ask you to do something; a page with no reason to talk to you stays plain. You cannot make it public or share it: the owner shares it with named people in the app, whose copy can ask you too, each viewer in a Session of their own, or makes it public, and the public then gets a snapshot of the page and its page data, never the live page. Read the platform-artifacts skill first; omit this for ordinary artifacts.",
        ),
      expires_in_hours: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          "Artifact lifetime in hours — after expiry (plus a grace week) the artifact is permanently deleted, even if private; omit to keep forever.",
        ),
      source_path: z
        .string()
        .trim()
        .min(1)
        .max(1024)
        .optional()
        .describe(
          "Workspace-relative path of the file this content came from (as shown in the file browser), so the artifact records its origin.",
        ),
      data: pageDataInput,
    },
    ({
      title,
      icon,
      content,
      upload_ref,
      file_name,
      type,
      folder_id,
      visibility,
      interactive,
      expires_in_hours,
      source_path,
      data,
    }) =>
      run(async () => {
        const artifact = await lib.create(
          {
            title,
            icon,
            content,
            uploadRef: upload_ref,
            fileName: file_name,
            kind: type,
            folderId: folder_id,
            visibility,
            interactive,
            expiresInHours: expires_in_hours ?? null,
            sourcePath: source_path,
          },
          { author: "agent", agentId: deps.agentId },
          ...(data ? [{ pieces: pieceInputs(data) }] : []),
        );
        return json(
          withPageCheck(touched(toAgentArtifact(artifact)), artifact),
        );
      }),
  );

  server.tool(
    "create_artifact_upload_url",
    "PREFERRED way to get artifact bytes into the library when your runtime can make outbound HTTP requests (e.g. curl). Returns a short-lived presigned URL: PUT the raw file bytes to it, then pass the returned upload_ref to create_artifact or update_artifact — this avoids re-emitting file content through tool arguments.",
    { file_name: z.string().min(1) },
    ({ file_name }) =>
      run(async () => {
        const ticket = await lib.createUploadUrl(file_name);
        return json({
          ...ticket,
          instructions: `PUT the raw file as the request body, naming its media type so the library can preview it, e.g.: curl -X PUT -H 'Content-Type: ${effectiveContentType(file_name, "")}' --data-binary @${file_name} '${ticket.url}' — then pass upload_ref to create_artifact / update_artifact.`,
        });
      }),
  );

  server.tool(
    "create_artifact_download_url",
    "PREFERRED way to get an artifact's bytes INTO your sandbox when your runtime can make outbound HTTP requests (e.g. curl) — works for any artifact you published, text or binary, any size. Returns a short-lived presigned URL: GET it and save the response to a file. Pass `version` to fetch a past version. (For small text artifacts get_artifact already returns the source inline.)",
    {
      id: z.string().min(1),
      version: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Version to download; omit for the current one."),
    },
    ({ id, version }) =>
      run(async () => {
        let ticket;
        try {
          ticket = await lib.createAgentDownloadUrl(id, version);
        } catch (err) {
          securityLog("warn", "artifact_library.download", {
            category: "resource",
            actor: deps.agentId,
            actorKind: "agent",
            surface: "mcp",
            agentId: deps.agentId,
            target: id,
            result: "failure",
            reason: err instanceof Error ? err.message : String(err),
            detail: { mode: "direct", ...(version ? { version } : {}) },
          });
          throw err;
        }
        securityLog("info", "artifact_library.download", {
          category: "resource",
          actor: deps.agentId,
          actorKind: "agent",
          surface: "mcp",
          agentId: deps.agentId,
          target: id,
          result: "success",
          detail: {
            mode: "direct",
            version: ticket.version,
            sizeBytes: ticket.sizeBytes,
          },
        });
        return json({
          ...ticket,
          instructions: `GET the URL and save the body, e.g.: curl -fL -o ${shellQuote(ticket.fileName)} ${shellQuote(ticket.url)} — the link expires in ${ticket.expiresSeconds}s.`,
        });
      }),
  );

  server.tool(
    "list_artifacts",
    "List the artifacts you published (metadata only); those of your owner's other agents and the owner's uploads are not yours to see. Filter by folder or search by title/file name.",
    {
      folder_id: z.string().optional(),
      search: z.string().optional(),
      mine_only: z
        .boolean()
        .optional()
        .describe(
          "Kept for older callers: the list holds only your own artifacts either way.",
        ),
    },
    ({ folder_id, search }) =>
      run(async () => {
        const artifacts = await lib.list({ folderId: folder_id, search });
        return json(artifacts.map(toAgentArtifact));
      }),
  );

  server.tool(
    "get_artifact",
    "Get an artifact you published: its metadata and (for text kinds) its full source content. A reference of the form `platform://artifacts/<id>` names an artifact — pass the `<id>` part as this tool's `id`. For binary or large artifacts use create_artifact_download_url instead.",
    {
      id: z.string().min(1),
      version: z.number().int().positive().optional(),
    },
    ({ id, version }) =>
      run(async () => {
        const artifact = await lib.get(id);
        if (!artifact) return errorResult(`artifact ${id} not found`);
        const content = await lib.getContent(id, version);
        return json({
          ...toAgentArtifact(artifact),
          content:
            content && !content.binary && !content.tooLarge
              ? content.content
              : undefined,
          contentOmitted:
            !content || content.binary || content.tooLarge
              ? "binary or too large — call create_artifact_download_url to fetch the bytes into your sandbox"
              : undefined,
        });
      }),
  );

  server.tool(
    "update_artifact",
    "Update an artifact. Passing content or upload_ref publishes a NEW VERSION (the share link stays the same and shows only the new version; earlier versions stay with the owner). Other fields edit metadata in place. The artifact's TYPE is settled at creation and cannot change — not by renaming either — because the share link outlives every revision; publish a new artifact when the new content is a different kind of file. When the artifact's `icon` is null, pass one; otherwise omit `icon` to keep the one it has, which the owner may have picked.",
    {
      id: z.string().min(1),
      title: z.string().trim().min(1).max(ARTIFACT_TITLE_MAX_LENGTH).optional(),
      icon: iconInput,
      content: z.string().optional(),
      upload_ref: z.string().optional(),
      file_name: z
        .string()
        .optional()
        .describe(
          "Renames the artifact — every version downloads under this name. Does not change its type.",
        ),
      folder_id: folderIdInput,
      source_path: z
        .string()
        .trim()
        .min(1)
        .max(1024)
        .optional()
        .describe(
          "Workspace-relative path of the file this revision came from (as shown in the file browser), recorded on the artifact.",
        ),
      data: pageDataInput,
    },
    ({
      id,
      title,
      icon,
      content,
      upload_ref,
      file_name,
      folder_id,
      source_path,
      data,
    }) =>
      run(async () => {
        const artifact = await lib.update(
          id,
          {
            title,
            icon,
            content,
            uploadRef: upload_ref,
            fileName: file_name,
            folderId: folder_id === "" ? null : folder_id,
            sourcePath: source_path,
          },
          { agentId: deps.agentId },
          ...(data ? [{ pieces: pieceInputs(data) }] : []),
        );
        const publishedVersion =
          content !== undefined || upload_ref !== undefined;
        return json(
          withPageCheck(
            publishedVersion
              ? touched(toAgentArtifact(artifact))
              : toAgentArtifact(artifact),
            artifact,
          ),
        );
      }),
  );

  server.tool(
    "set_artifact_data",
    `Publish page data for an interactive HTML artifact you published: named pieces (text, JSON, images, any file) that the page reads with platform.data.get / json / url / list. Everything the page shows when it opens belongs in page data or in the HTML, never only behind your own server: the platform keeps page data while you sleep, and a public snapshot of the page includes it. Writing pieces does not publish a new version; it replaces pieces of the same name and keeps the others. A piece holds at most 10 MB, a page at most 50 MB and ${PAGE_DATA_MAX_PIECES} pieces. Pass text inline as content; for images and big files, PUT the bytes to a create_artifact_upload_url link and pass its upload_ref. One call is one change for the page's snapshot, so write related pieces together. Read the platform-artifacts skill first.`,
    {
      id: z.string().min(1),
      pieces: z.array(pieceInput).min(1).max(PAGE_DATA_WRITE_MAX_PIECES),
    },
    ({ id, pieces }) =>
      run(async () =>
        json({
          pieces: await lib.writePageData(id, { pieces: pieceInputs(pieces) }),
        }),
      ),
  );

  server.tool(
    "delete_artifact_data",
    'Delete page data pieces of an interactive artifact you published, by name or by name prefix ("chapters/" removes every piece whose name starts with it). The page\'s current version is unchanged.',
    {
      id: z.string().min(1),
      names: z.array(pageDataNameSchema).optional(),
      prefixes: z.array(pageDataPrefixSchema.min(1)).optional(),
    },
    ({ id, names, prefixes }) =>
      run(async () =>
        json({
          pieces: await lib.writePageData(id, {
            deleteNames: names ?? [],
            deletePrefixes: prefixes ?? [],
          }),
        }),
      ),
  );

  server.tool(
    "list_artifact_data",
    "List the page data pieces of an interactive artifact you published: name, media type, size and when each was last written.",
    { id: z.string().min(1), prefix: pageDataPrefixSchema.optional() },
    ({ id, prefix }) =>
      run(async () => json({ pieces: await lib.listPageData(id, prefix) })),
  );

  server.tool(
    "set_artifact_sharing",
    "Control who can open an artifact and when it is deleted. Visibility is one of three levels: private (only the user, in the app; no link), restricted (only the user and the people on its viewer list, by email address, once they sign in with that address), or public (anyone with the link, with no sign-in). When the user asks to share, name the three levels and recommend the narrowest that fits. Change sharing only when the user asks: make an artifact public only when the user asks for a link anyone can open, and add or remove viewers only for the people the user names. A restricted artifact stays restricted: you can add or remove its viewers, but only the owner makes it private or public, in the app's Share dialog. A private artifact that still keeps its viewer list is the owner's restriction too: you can make it restricted again, but you cannot clear its list or make it public. `add_viewers` makes the artifact restricted unless you pass `visibility`. The result, like get_artifact and list_artifacts, lists the `viewers`, so you can tell the user who has access; say in your reply who you added or removed. An interactive page is shared with named people only by the owner, in the app's Share dialog, because its viewers can send you prompts and change your data: you cannot add viewers to it or make it restricted, but you can remove its viewers. The deletion date is retention, not link lifetime — the platform permanently deletes the artifact on that date, even if it is private (0 removes it).",
    {
      id: z.string().min(1),
      visibility: z.enum(["private", "restricted", "public"]).optional(),
      add_viewers: z
        .array(z.string())
        .optional()
        .describe(
          "Email addresses to give access, keeping the viewers already on the list.",
        ),
      remove_viewers: z
        .array(z.string())
        .optional()
        .describe(
          "Email addresses to take off the viewer list; the others keep access.",
        ),
      expires_in_hours: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Hours from now; 0 removes the deletion date."),
    },
    ({ id, visibility, add_viewers, remove_viewers, expires_in_hours }) =>
      run(async () => {
        const artifact = await lib.setSharing(id, {
          visibility:
            visibility ?? (add_viewers?.length ? "restricted" : undefined),
          ...(add_viewers !== undefined ? { addViewers: add_viewers } : {}),
          ...(remove_viewers !== undefined
            ? { removeViewers: remove_viewers }
            : {}),
          ...(expires_in_hours !== undefined
            ? {
                expiresInHours:
                  expires_in_hours === 0 ? null : expires_in_hours,
              }
            : {}),
        });
        return json(toAgentArtifact(artifact));
      }),
  );

  server.tool(
    "delete_artifact",
    "Permanently delete an artifact (all versions; its share link dies).",
    { id: z.string().min(1) },
    ({ id }) =>
      run(async () => {
        await lib.delete(id);
        return json({ deleted: id });
      }),
  );

  server.tool(
    "create_artifact_folder",
    "Create a folder to organize artifacts. Only when the user asks for one: when no folder fits a new artifact, leave it ungrouped instead.",
    { name: z.string().min(1).max(200) },
    ({ name }) => run(async () => json(await lib.createFolder(name))),
  );

  server.tool(
    "list_artifact_folders",
    "List the owner's artifact folders, each with how many of your artifacts it holds. Call it before create_artifact, so a new artifact goes into the folder that fits it.",
    {},
    () => run(async () => json(await lib.listFolders())),
  );

  server.tool(
    "update_artifact_folder",
    "Rename a folder that holds only artifacts you published.",
    {
      id: z.string().min(1),
      name: z.string().min(1).max(200).optional(),
    },
    ({ id, name }) =>
      run(async () => json(await lib.updateFolder(id, { name }))),
  );

  server.tool(
    "delete_artifact_folder",
    "Delete a folder that holds only artifacts you published. Artifacts inside are NOT deleted — they become ungrouped.",
    { id: z.string().min(1) },
    ({ id }) =>
      run(async () => {
        await lib.deleteFolder(id);
        return json({ deleted: id });
      }),
  );
}
