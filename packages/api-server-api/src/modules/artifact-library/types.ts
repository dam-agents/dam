import type { z } from "zod";
import type { SessionChoiceSlots } from "../harness-config/types.js";
import type {
  ArtifactPageState,
  PageDataListResult,
  PageDataPiece,
  PageDataReadResult,
  PageDataWrite,
} from "./page-data.js";
import type { Principal } from "../access/principals.js";
import type { ArtifactAgentAccess, ArtifactAgentViewer } from "./shared.js";
import type {
  ArtifactListConversationsInput,
  ArtifactListConversationsResult,
  ArtifactOpenConversationInput,
  ArtifactOpenConversationResult,
} from "./conversation.js";
import type {
  artifactCallAgentApiInputSchema,
  artifactPromptChoiceInputSchema,
  artifactCallAgentApiResultSchema,
  artifactSendPromptInputSchema,
  artifactSendPromptResultSchema,
} from "./schemas.js";

export const ARTIFACT_INTERNAL_LINK_PREFIX = "platform://artifacts/";

export const ARTIFACT_RESTORE_WINDOW_DAYS = 7;

export function artifactInternalLink(id: string): string {
  return `${ARTIFACT_INTERNAL_LINK_PREFIX}${id}`;
}

export type ArtifactKind =
  "html" | "jsx" | "markdown" | "code" | "text" | "binary";

export type ArtifactVisibility = "private" | "restricted" | "public";

type ArtifactCreateVisibility = Exclude<ArtifactVisibility, "restricted">;

export interface ArtifactFolder {
  id: string;
  name: string;
  slug: string;
  artifactCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryArtifact {
  id: string;
  title: string;
  description: string | null;
  icon: string | null;
  slug: string;
  kind: ArtifactKind;
  contentType: string;
  fileName: string;
  sizeBytes: number;
  version: number;
  folderId: string | null;
  agentId: string | null;
  sourcePath: string | null;
  visibility: ArtifactVisibility;
  interactive: boolean;
  expiresAt: string | null;
  viewCount: number;
  shareUrl: string | null;
  viewers: string[];
  createdAt: string;
  updatedAt: string;
}

export type ArtifactVersionAuthor = "user" | "agent";

export type ArtifactWriteAttribution = { agentId: string } | { user: true };

export interface ArtifactVersionInfo {
  version: number;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
  author: ArtifactVersionAuthor | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the name of the Agent that wrote the version, when it is one the artifact is shared with and not the artifact's own. */
  sharedAgentName: string | null;
}

export interface ArtifactContent {
  kind: ArtifactKind;
  contentType: string;
  fileName: string;
  content: string;
  binary: boolean;
  tooLarge: boolean;
}

export interface ArtifactListFilter {
  folderId?: string | null;
  agentId?: string;
  search?: string;
}

export interface ArtifactCreateInput {
  title: string;
  description?: string;
  icon?: string;
  content?: string;
  uploadRef?: string;
  fileName?: string;
  kind?: ArtifactKind;
  contentType?: string;
  folderId?: string;
  visibility?: ArtifactCreateVisibility;
  interactive?: boolean;
  expiresInHours?: number | null;
  sourcePath?: string;
  agentId?: string;
  sessionId?: string;
}

export interface ArtifactUpdateInput {
  title?: string;
  description?: string | null;
  icon?: string | null;
  folderId?: string | null;
  content?: string;
  uploadRef?: string;
  fileName?: string;
  contentType?: string;
  sourcePath?: string;
  expectedVersion?: number;
  sessionId?: string;
}

export interface ArtifactSharingInput {
  visibility?: ArtifactVisibility;
  expiresInHours?: number | null;
  viewers?: string[];
  addViewers?: string[];
  removeViewers?: string[];
  agents?: ArtifactAgentAccess[];
  addAgents?: ArtifactAgentAccess[];
  removeAgents?: string[];
}

export interface FolderUpdateInput {
  name?: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: a short-lived link to PUT one file's bytes to, and the reference a create, an update or a page data write takes in their place. The bytes are named with `contentType`, so the library previews them. */
export interface ArtifactUploadTicket {
  url: string;
  uploadRef: string;
  contentType: string;
  expiresSeconds: number;
  maxBytes: number;
}

/* UNIT_BOUNDARY_DESCRIPTION: a short-lived link that an Agent's sandbox GETs one version's bytes from. */
export interface ArtifactDownloadTicket {
  url: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  version: number;
  expiresSeconds: number;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the document the app shows for an artifact, and
 * whether it was rendered as a Sealed Page. What is on screen decides what the
 * page may do, so the app reads sealing from here, never from a flag it reads
 * later.
 */
export interface ArtifactPreview {
  html: string;
  sealed: boolean;
  /** UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's page: the platform drew it without scripts, and the app frames it so that none can run. */
  staticPage: boolean;
}

export interface ArtifactLibraryService {
  list(filter?: ArtifactListFilter): Promise<LibraryArtifact[]>;
  get(id: string): Promise<LibraryArtifact | null>;
  getContent(id: string, version?: number): Promise<ArtifactContent | null>;
  getPreview(id: string, version?: number): Promise<ArtifactPreview | null>;
  listVersions(id: string): Promise<ArtifactVersionInfo[]>;
  listPageData(id: string, prefix?: string): Promise<PageDataPiece[]>;
  readPiece(id: string, name: string): Promise<PageDataReadResult>;
  listPieceNames(id: string, prefix?: string): Promise<PageDataListResult>;
  getSnapshotCheckHtml(id: string): Promise<string | null>;
  refreshSnapshot(id: string): Promise<void>;
  pageState(id: string): Promise<ArtifactPageState | null>;
  create(
    input: ArtifactCreateInput,
    attribution?: {
      author: ArtifactVersionAuthor;
      agentId?: string;
      internal?: boolean;
    },
    data?: PageDataWrite,
  ): Promise<LibraryArtifact>;
  update(
    id: string,
    input: ArtifactUpdateInput,
    attribution?: ArtifactWriteAttribution,
    data?: PageDataWrite,
  ): Promise<LibraryArtifact>;
  writePageData(id: string, input: PageDataWrite): Promise<PageDataPiece[]>;
  setSharing(id: string, input: ArtifactSharingInput): Promise<LibraryArtifact>;
  agentViewers(id: string): Promise<ArtifactAgentViewer[]>;
  delete(id: string): Promise<void>;
  createUploadUrl(fileName: string): Promise<ArtifactUploadTicket>;
  createAgentDownloadUrl(
    id: string,
    version?: number,
    actor?: Principal,
  ): Promise<ArtifactDownloadTicket>;

  listFolders(): Promise<ArtifactFolder[]>;
  createFolder(name: string): Promise<ArtifactFolder>;
  updateFolder(id: string, input: FolderUpdateInput): Promise<ArtifactFolder>;
  deleteFolder(id: string): Promise<void>;
  folderShareUrl(id: string): Promise<string | null>;
  callAgentApi(
    input: ArtifactCallAgentApiInput,
    caller: { agentIds: readonly string[] | "*"; email: string | null },
  ): Promise<ArtifactCallAgentApiResult>;
  sendPrompt(
    input: ArtifactSendPromptInput,
    caller: { agentIds: readonly string[] | "*" },
  ): Promise<ArtifactSendPromptResult>;
  openConversation(
    input: ArtifactOpenConversationInput,
    caller: { agentIds: readonly string[] | "*"; actor: Principal },
  ): Promise<ArtifactOpenConversationResult>;
  listConversations(
    input: ArtifactListConversationsInput,
    caller: { agentIds: readonly string[] | "*"; actor: Principal },
  ): Promise<ArtifactListConversationsResult>;
  promptChoice(
    id: string,
    caller: { agentIds: readonly string[] | "*" },
  ): Promise<SessionChoiceSlots>;
  setPromptChoice(
    input: ArtifactPromptChoiceInput,
    caller: { agentIds: readonly string[] | "*" },
  ): Promise<void>;
  agentPromptChoices(
    agentId: string,
    caller: { agentIds: readonly string[] | "*" },
  ): Promise<ArtifactPromptChoiceRow[]>;
}

export interface ArtifactPromptChoiceRow {
  id: string;
  title: string;
  choice: SessionChoiceSlots;
}

export type ArtifactCallAgentApiInput = z.infer<
  typeof artifactCallAgentApiInputSchema
>;
export type ArtifactCallAgentApiResult = z.infer<
  typeof artifactCallAgentApiResultSchema
>;
export type ArtifactSendPromptInput = z.infer<
  typeof artifactSendPromptInputSchema
>;
export type ArtifactPromptChoiceInput = z.infer<
  typeof artifactPromptChoiceInputSchema
>;
export type ArtifactSendPromptResult = z.infer<
  typeof artifactSendPromptResultSchema
>;
