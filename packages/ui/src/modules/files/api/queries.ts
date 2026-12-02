import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { DirListResult, HomeVolume } from "agent-runtime-api";

import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import { agentTrpc, agentTrpcHttp } from "../../agents/agent-trpc.js";
import {
  agentLacksLiveUpdates,
  useAgentLacksLiveUpdates,
  useIsAgentOperable,
} from "../../agents/api/queries.js";
import { MESSAGE_UPLOAD_ROOT } from "../lib/upload-path.js";
import { DEFAULT_EXPANDED_DIRS } from "../store.js";
import { fileKeys } from "./keys.js";
import {
  uploadFile,
  type UploadFileClient,
  type UploadFileInput,
} from "./upload-file.js";

const COMPAT_POLL_MS = 5_000;

function clientFor(agentId: string) {
  return agentLacksLiveUpdates(agentId)
    ? agentTrpcHttp(agentId)
    : agentTrpc(agentId);
}

export interface FileContent {
  path: string;
  content: string;
  binary?: boolean;
  mimeType?: string;
  mtimeMs?: number;
  tooLarge?: boolean;
}

interface ListDirsResponse {
  results: DirListResult[];
}

export function useExpandedDirs(agentId: string | null): ReadonlySet<string> {
  return useStore((s) =>
    agentId
      ? (s.expandedDirs[agentId] ?? DEFAULT_EXPANDED_DIRS)
      : DEFAULT_EXPANDED_DIRS,
  );
}

export function paramsForExpanded(expanded: ReadonlySet<string>): string[] {
  return ["", ...expanded].sort();
}

export function useDirSnapshot(
  agentId: string | null,
  path: string,
  enabled = true,
) {
  const expanded = useExpandedDirs(agentId);
  const paths = paramsForExpanded(expanded);
  const operable = useIsAgentOperable(agentId);
  const compat = useAgentLacksLiveUpdates(agentId);
  return useQuery({
    queryKey: fileKeys.treeForPaths(agentId ?? "_none", paths),
    queryFn: async (): Promise<ListDirsResponse> => {
      const trpc = clientFor(agentId!);
      return trpc.files.listDirs.query({ paths });
    },
    enabled: enabled && !!agentId && operable,
    refetchInterval: compat ? COMPAT_POLL_MS : false,
    staleTime: 2000,
    placeholderData: keepPreviousData,
    select: (data) => data.results.find((r) => r.path === path) ?? null,
    meta: { errorToast: "Couldn't refresh file tree" },
  });
}

const VOLUME_POLL_MS = 60_000;

export function useHomeVolume(agentId: string | null) {
  const operable = useIsAgentOperable(agentId);
  return useQuery({
    queryKey: fileKeys.volume(agentId ?? "_none"),
    queryFn: async (): Promise<HomeVolume | null> =>
      clientFor(agentId!).files.volume.query(),
    enabled: !!agentId && operable,
    refetchInterval: VOLUME_POLL_MS,
    retry: 0,
  });
}

export function useFileContentQuery(
  agentId: string | null,
  path: string | null,
) {
  const operable = useIsAgentOperable(agentId);
  const compat = useAgentLacksLiveUpdates(agentId);
  return useQuery({
    queryKey: fileKeys.content(agentId ?? "_none", path ?? "_none"),
    queryFn: async () => readFileContent(agentId!, path!),
    enabled: !!agentId && !!path && operable,
    refetchInterval: compat ? COMPAT_POLL_MS : false,
    staleTime: 2000,
    retry: 0,
  });
}

async function readFileContent(
  agentId: string,
  path: string,
): Promise<FileContent> {
  const trpc = clientFor(agentId);
  try {
    const result = await trpc.files.read.query({ path });
    return {
      path: result.path,
      content: result.content,
      binary: result.binary,
      mimeType: result.mimeType,
      mtimeMs: result.mtimeMs,
    };
  } catch (e) {
    if (e instanceof TRPCClientError && e.data?.code === "PAYLOAD_TOO_LARGE") {
      return { path, content: "", binary: true, tooLarge: true };
    }
    throw e;
  }
}

export async function fetchFileContent(
  agentId: string,
  path: string,
): Promise<FileContent> {
  return queryClient.query({
    queryKey: fileKeys.content(agentId, path),
    queryFn: async () => readFileContent(agentId, path),
  });
}

function invalidateFiles(
  qc: ReturnType<typeof useQueryClient>,
  agentId: string,
  path?: string,
) {
  qc.invalidateQueries({ queryKey: fileKeys.tree(agentId) });
  if (path) qc.invalidateQueries({ queryKey: fileKeys.content(agentId, path) });
}

export function useFileWriteMutation(agentId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    meta: { suppressErrorToast: true },
    mutationFn: async (input: {
      path: string;
      content: string;
      expectedMtimeMs?: number;
    }) => {
      const trpc = clientFor(agentId!);
      return trpc.files.write.mutate(input);
    },
    onSuccess: (_data, vars) => {
      if (agentId) invalidateFiles(qc, agentId, vars.path);
    },
  });
}

export function useFileCreateMutation(agentId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    meta: { suppressErrorToast: true },
    mutationFn: async (input: { path: string; content?: string }) => {
      const trpc = clientFor(agentId!);
      return trpc.files.create.mutate({
        path: input.path,
        content: input.content ?? "",
      });
    },
    onSuccess: (_data, vars) => {
      if (agentId) invalidateFiles(qc, agentId, vars.path);
    },
  });
}

export function useFolderCreateMutation(agentId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    meta: { suppressErrorToast: true },
    mutationFn: async (input: { path: string }) => {
      const trpc = clientFor(agentId!);
      return trpc.files.mkdir.mutate(input);
    },
    onSuccess: () => {
      if (agentId) invalidateFiles(qc, agentId);
    },
  });
}

export function useFileRenameMutation(agentId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    meta: { suppressErrorToast: true },
    mutationFn: async (input: {
      from: string;
      to: string;
      overwrite?: boolean;
    }) => {
      const trpc = clientFor(agentId!);
      return trpc.files.rename.mutate(input);
    },
    onSuccess: (_data, vars) => {
      if (agentId) {
        invalidateFiles(qc, agentId, vars.from);
        qc.invalidateQueries({
          queryKey: fileKeys.content(agentId, vars.to),
        });
      }
    },
  });
}

export function useFileDeleteMutation(agentId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    meta: { suppressErrorToast: true },
    mutationFn: async (input: { path: string }) => {
      const trpc = clientFor(agentId!);
      return trpc.files.remove.mutate(input);
    },
    onSuccess: (_data, vars) => {
      if (agentId) invalidateFiles(qc, agentId, vars.path);
    },
  });
}

export { MAX_UPLOAD_BYTES } from "./upload-file.js";

function uploadClient(agentId: string): UploadFileClient {
  return {
    freeBytes: async () =>
      (await clientFor(agentId).files.volume.query())?.freeBytes ?? null,
    relayUpload: (input) => clientFor(agentId).files.upload.mutate(input),
  };
}

function sanitizeSegment(s: string): string {
  return s.replace(/[^A-Za-z0-9._\-]+/g, "_").replace(/^\.+/, "") || "file";
}

export async function uploadMessageAttachment(
  agentId: string,
  sessionId: string,
  attachment: { name: string; file: File },
): Promise<{ absolutePath: string; relPath: string }> {
  const sid = sanitizeSegment(sessionId);
  const safeName = sanitizeSegment(attachment.name || "file");
  const unique = crypto.randomUUID().slice(0, 8);
  const relPath = `${MESSAGE_UPLOAD_ROOT}/${sid}/${unique}-${safeName}`;
  const res = await uploadFile(
    agentId,
    { path: relPath, file: attachment.file, overwrite: true },
    uploadClient(agentId),
  );
  return { absolutePath: res.absolutePath, relPath };
}

export async function workspaceFileExists(
  agentId: string,
  path: string,
): Promise<boolean> {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const name = path.slice(slash + 1);
  const { results } = await clientFor(agentId).files.listDirs.query({
    paths: [dir],
  });
  const listing = results[0];
  return listing?.ok === true && listing.entries.some((e) => e.name === name);
}

export function useFileUploadMutation(agentId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    meta: { suppressErrorToast: true },
    mutationFn: (input: UploadFileInput) =>
      uploadFile(agentId!, input, uploadClient(agentId!)),
    onSuccess: (_data, vars) => {
      if (agentId) invalidateFiles(qc, agentId, vars.path);
    },
  });
}
