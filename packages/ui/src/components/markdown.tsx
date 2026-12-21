import { useMemo, useState } from "react";
import ReactMarkdown, {
  type Components,
  defaultUrlTransform,
} from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";

import { MarkdownCodeBlock } from "@/components/markdown-code-block";
import { DisclosureToggle } from "@/components/ui/disclosure";
import { cn } from "@/lib/utils";

import { AgentLink } from "../modules/agents/components/agent-link.js";
import { AgentLinkCard } from "../modules/agents/components/agent-link-card.js";
import { AgentMedia } from "../modules/agents/components/agent-media.js";
import { PlatformContentScope } from "../modules/agents/contexts/outside-content-context.js";
import {
  AGENT_LINK_SCHEME,
  parseAgentLink,
} from "../modules/agents/lib/agent-link.js";
import {
  ARTIFACT_LINK_PREFIX,
  ArtifactLinkChip,
  parseArtifactLink,
} from "../modules/artifacts/components/artifact-link-chip.js";
import { BrowserCard } from "../modules/browser/components/browser-card.js";
import {
  BROWSER_LINK_PREFIX,
  parseBrowserLink,
} from "../modules/browser/lib/browser-link.js";

function allowPlatformLinks(url: string): string {
  return url.startsWith(ARTIFACT_LINK_PREFIX) ||
    url.startsWith(BROWSER_LINK_PREFIX) ||
    url.startsWith(AGENT_LINK_SCHEME)
    ? url
    : defaultUrlTransform(url);
}

export const CAPPED_CODE_BLOCK = "[&_pre]:max-h-[70vh] [&_pre]:overflow-auto";

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeHighlight];

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function splitFrontmatter(source: string): {
  frontmatter: string | null;
  body: string;
} {
  const match = source.match(FRONTMATTER_RE);
  if (!match) return { frontmatter: null, body: source };
  return { frontmatter: match[1], body: source.slice(match[0].length) };
}

function isRelativePath(href: string) {
  if (!href) return false;
  if (href.startsWith("//")) return false;
  if (/^https?:\/\//.test(href)) return false;
  if (href.startsWith("mailto:")) return false;
  if (href.startsWith("#")) return false;
  return true;
}

function FrontmatterBlock({ source }: { source: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="not-prose mb-3 text-xs">
      <DisclosureToggle
        open={open}
        onToggle={() => setOpen((v) => !v)}
        chevronSize={12}
        className="gap-1.5 text-muted-foreground hover:text-foreground"
      >
        <span className="font-mono uppercase tracking-[0.05em] text-2xs">
          Frontmatter
        </span>
      </DisclosureToggle>
      {open && (
        <pre className="mt-1.5 font-mono text-2xs leading-[1.6] text-muted-foreground whitespace-pre-wrap overflow-x-auto">
          {source}
        </pre>
      )}
    </div>
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: renders Markdown text. Whoever shows it says who wrote it: the platform's own text loads what it names, and text an Agent wrote follows the outside-content scope around it, which holds outside images and asks before a link leaves when the Agent is restricted or not known. */
export function Markdown({
  children,
  author,
  onFileClick,
  className,
}: {
  children: string;
  author: "platform" | "agent";
  onFileClick?: (path: string) => void;
  className?: string;
}) {
  const { frontmatter, body } = useMemo(
    () => splitFrontmatter(children),
    [children],
  );

  const components = useMemo<Components>(
    () => ({
      pre: MarkdownCodeBlock,
      a({ href, children }) {
        const browserLink = parseBrowserLink(href);
        if (browserLink) return <BrowserCard link={browserLink} />;
        if (href?.startsWith(BROWSER_LINK_PREFIX)) {
          return <span>{children}</span>;
        }
        const agentLink = parseAgentLink(href);
        if (agentLink)
          return <AgentLinkCard link={agentLink}>{children}</AgentLinkCard>;
        if (href?.startsWith(AGENT_LINK_SCHEME)) {
          return <span>{children}</span>;
        }
        const artifactId = parseArtifactLink(href);
        if (artifactId) {
          return (
            <ArtifactLinkChip artifactId={artifactId}>
              {children}
            </ArtifactLinkChip>
          );
        }
        if (href?.startsWith(ARTIFACT_LINK_PREFIX)) {
          return <span>{children}</span>;
        }
        if (onFileClick && href && isRelativePath(href)) {
          const path = href.replace(/^\.\//, "");
          return (
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                onFileClick(path);
              }}
              className="cursor-pointer"
            >
              {children}
            </a>
          );
        }
        return <AgentLink href={href}>{children}</AgentLink>;
      },
      img({ src, alt, title }) {
        if (!src) return null;
        return (
          <AgentMedia kind="image" address={src} label={alt}>
            <img src={src} alt={alt} title={title} />
          </AgentMedia>
        );
      },
    }),
    [onFileClick],
  );

  const rendered = (
    <div className={cn("prose", className)}>
      {frontmatter !== null && <FrontmatterBlock source={frontmatter} />}
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={components}
        urlTransform={allowPlatformLinks}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
  return author === "platform" ? (
    <PlatformContentScope>{rendered}</PlatformContentScope>
  ) : (
    rendered
  );
}
