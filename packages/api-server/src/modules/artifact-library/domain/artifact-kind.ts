import type { ArtifactKind } from "api-server-api";

const CODE_EXTENSIONS = new Set([
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "py",
  "go",
  "rs",
  "java",
  "kt",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "rb",
  "php",
  "swift",
  "sh",
  "bash",
  "zsh",
  "sql",
  "yaml",
  "yml",
  "json",
  "toml",
  "xml",
  "css",
  "scss",
  "dockerfile",
  "tf",
  "proto",
  "graphql",
  "lua",
  "r",
  "pl",
  "ex",
  "exs",
]);

const TEXT_EXTENSIONS = new Set(["txt", "log", "csv", "tsv", "env", "ini"]);

const KIND_BY_EXTENSION: ReadonlyArray<[ArtifactKind, ReadonlySet<string>]> = [
  ["html", new Set(["html", "htm"])],
  ["jsx", new Set(["jsx"])],
  ["markdown", new Set(["md", "markdown"])],
  ["code", CODE_EXTENSIONS],
  ["text", TEXT_EXTENSIONS],
];

const KIND_BY_MIME = new Map<string, ArtifactKind>([
  ["text/html", "html"],
  ["text/jsx", "jsx"],
  ["text/markdown", "markdown"],
  ["application/json", "code"],
  ["application/xml", "code"],
  ["text/csv", "text"],
]);

function kindFromContentType(contentType: string): ArtifactKind | null {
  const mime = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return KIND_BY_MIME.get(mime) ?? (mime.startsWith("text/") ? "text" : null);
}

export const DEFAULT_CONTENT_TYPE: Record<ArtifactKind, string> = {
  html: "text/html; charset=utf-8",
  jsx: "text/jsx; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  code: "text/plain; charset=utf-8",
  text: "text/plain; charset=utf-8",
  binary: "application/octet-stream",
};

export function extensionOf(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function detectTextKind(content: string): ArtifactKind | null {
  const trimmed = content.trimStart();
  if (trimmed.startsWith("import ")) return "jsx";
  const lower = trimmed.slice(0, 200).toLowerCase();
  if (
    lower.startsWith("<!doctype html") ||
    lower.startsWith("<html") ||
    lower.startsWith("<head") ||
    lower.startsWith("<body") ||
    content.trimEnd().toLowerCase().endsWith("</html>")
  ) {
    return "html";
  }
  if (
    /\bexport default\b/.test(content) ||
    /from ["']react["']/.test(content) ||
    content.includes("React.createElement") ||
    /\buse(State|Effect|Ref|Memo)\s*\(/.test(content)
  ) {
    return "jsx";
  }
  return null;
}

function looksLikeText(content: Buffer): boolean {
  const probe = content.subarray(0, 8192);
  return !probe.includes(0);
}

export function detectKind(input: {
  explicit?: ArtifactKind;
  fileName?: string;
  contentType?: string;
  content?: Buffer;
}): ArtifactKind {
  if (input.explicit) return input.explicit;
  const ext = input.fileName ? extensionOf(input.fileName) : "";
  for (const [kind, exts] of KIND_BY_EXTENSION) {
    if (exts.has(ext)) return kind;
  }
  const fromMime = input.contentType
    ? kindFromContentType(input.contentType)
    : null;
  if (fromMime === "text" && input.content && looksLikeText(input.content)) {
    return detectTextKind(input.content.toString("utf8")) ?? "text";
  }
  if (fromMime) return fromMime;
  if (ext !== "") return "binary";
  if (input.content && looksLikeText(input.content)) {
    const text = input.content.toString("utf8");
    return detectTextKind(text) ?? "text";
  }
  return input.content ? "binary" : "text";
}

export function isTextKind(kind: ArtifactKind): boolean {
  return kind !== "binary";
}

const GENERIC_CONTENT_TYPES = new Set([
  "",
  "application/octet-stream",
  "application/x-www-form-urlencoded",
  "binary/octet-stream",
]);

const INLINE_SAFE_CONTENT_TYPE_BY_EXTENSION = new Map<string, string>([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["pdf", "application/pdf"],
]);

const ONE_MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

const PICTURE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/tiff",
]);

/* UNIT_BOUNDARY_DESCRIPTION: the one media type a content type names, without its parameters. This is what goes into a response header: a browser that gets several types in one header takes the last, so a stored text with a list in it must never be sent as it is. */
export function mediaType(contentType: string): string {
  const named = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return ONE_MEDIA_TYPE.test(named) ? named : "application/octet-stream";
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a media type is a picture made of pixels alone, which can hold no markup, no link and no script. */
export function isPicture(contentType: string): boolean {
  return PICTURE_TYPES.has(mediaType(contentType));
}

export function effectiveContentType(fileName: string, stored: string): string {
  const mime = mediaType(stored);
  if (!GENERIC_CONTENT_TYPES.has(mime)) return stored;
  const fromExtension = INLINE_SAFE_CONTENT_TYPE_BY_EXTENSION.get(
    extensionOf(fileName),
  );
  return fromExtension ?? "application/octet-stream";
}

export function downloadFileName(name: string): string {
  const cleaned = name.replace(/[\r\n"\\]/g, "").trim();
  return cleaned.length > 0 ? cleaned : "artifact";
}

export function defaultFileName(title: string, kind: ArtifactKind): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "artifact";
  const ext: Record<ArtifactKind, string> = {
    html: "html",
    jsx: "jsx",
    markdown: "md",
    code: "txt",
    text: "txt",
    binary: "bin",
  };
  return `${base}.${ext[kind]}`;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  py: "python",
  rs: "rust",
  kt: "kotlin",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  sh: "bash",
  zsh: "bash",
  yml: "yaml",
  rb: "ruby",
  pl: "perl",
  h: "c",
  hpp: "cpp",
  cs: "csharp",
};

export function codeLanguage(fileName: string): string {
  const extension = extensionOf(fileName);
  return LANGUAGE_BY_EXTENSION[extension] ?? extension;
}

export function isSvg(fileName: string, contentType: string): boolean {
  return (
    extensionOf(fileName) === "svg" ||
    mediaType(contentType) === "image/svg+xml"
  );
}
