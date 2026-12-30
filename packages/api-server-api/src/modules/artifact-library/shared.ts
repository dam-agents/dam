import { z } from "zod";
import { artifactApiRequestInputSchema } from "agent-runtime-api";

import type {
  ArtifactCallAgentApiResult,
  ArtifactContent,
  ArtifactDownloadTicket,
  ArtifactKind,
} from "./types.js";
import type { PageDataListResult, PageDataReadResult } from "./page-data.js";

export const sharedAgentIdSchema = z.string().trim().min(1).max(253);

/* UNIT_BOUNDARY_DESCRIPTION: what an artifact's share list gives one Agent: reading it, or also publishing new versions of it. */
export const artifactAgentAccessSchema = z.object({
  agentId: sharedAgentIdSchema,
  canEdit: z.boolean(),
});

export type ArtifactAgentAccess = z.infer<typeof artifactAgentAccessSchema>;

/* UNIT_BOUNDARY_DESCRIPTION: an Agent on an artifact's share list as the artifact's owner sees it. `actsAsOwner` marks one that uses the platform as its owner: it is no Agent to the platform then, so the share gives it nothing until it acts as itself. */
export interface ArtifactAgentViewer extends ArtifactAgentAccess {
  name: string;
  ownerName: string | null;
  actsAsOwner: boolean;
  lastReadAt: string | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: an artifact as an Agent it is shared with reads it. It names the Agent and the person it comes from, and leaves out who else has access, the owner's folder and the path in the publisher's workspace. `fromVersion` is the oldest version this Agent reads. `opensInApp` says whether the one who asks may open the artifact in the web app: a person who looks at their Agent's list may see one of another owner there, which only the Agent reads. */
export interface SharedArtifact {
  id: string;
  sharedWithYou: true;
  title: string;
  description: string | null;
  icon: string | null;
  kind: ArtifactKind;
  contentType: string;
  fileName: string;
  sizeBytes: number;
  version: number;
  fromVersion: number;
  interactive: boolean;
  canEdit: boolean;
  agentName: string | null;
  ownerName: string | null;
  opensInApp: boolean;
  updatedAt: string;
}

export const sharedArtifactsInputSchema = z.object({
  agentId: sharedAgentIdSchema,
});

export const sharedArtifactPublishInputSchema = z
  .object({
    id: z.string().min(1),
    content: z
      .string()
      .max(2 * 1024 * 1024)
      .optional(),
    uploadRef: z.string().min(1).max(1024).optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .refine((v) => (v.content == null) !== (v.uploadRef == null), {
    message: "provide exactly one of content or uploadRef",
    path: ["content"],
  });

export const sharedArtifactApiInputSchema =
  artifactApiRequestInputSchema.safeExtend({ id: z.string().min(1) });

export type SharedArtifactPublishInput = z.infer<
  typeof sharedArtifactPublishInputSchema
>;
export type SharedArtifactApiInput = z.infer<
  typeof sharedArtifactApiInputSchema
>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The artifacts shared with the Agent that asks,
 * of any owner. `sharedWith` lists them for one Agent; every other call is
 * the listed Agent's own and is decided on the artifact's share list each
 * time, so an Agent taken off the list is refused at its next call. `get`
 * answers null for an artifact that is not shared with the caller, and the
 * others refuse it as not found.
 */
export interface SharedArtifactsService {
  sharedWith(agentId: string): Promise<SharedArtifact[]>;
  get(id: string): Promise<SharedArtifact | null>;
  getContent(id: string, version?: number): Promise<ArtifactContent>;
  downloadUrl(id: string, version?: number): Promise<ArtifactDownloadTicket>;
  publish(input: SharedArtifactPublishInput): Promise<SharedArtifact>;
  listPieceNames(id: string, prefix?: string): Promise<PageDataListResult>;
  readPiece(id: string, name: string): Promise<PageDataReadResult>;
  callApi(input: SharedArtifactApiInput): Promise<ArtifactCallAgentApiResult>;
}
