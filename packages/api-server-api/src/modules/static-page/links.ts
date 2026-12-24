export const LEAVING_PATH = "/leaving";

export interface PageLinks {
  /** UNIT_BOUNDARY_DESCRIPTION: the address a link out of the page gets, or null when it opens nothing. */
  out: (address: string) => string | null;
  /** UNIT_BOUNDARY_DESCRIPTION: whether an address is one `out` wrote: the platform's question for an address that `out` would send there. The cleaner reads its own page again, and must find its links as it left them. */
  own: (address: string) => boolean;
  /** UNIT_BOUNDARY_DESCRIPTION: what stands before the `#name` of a link to a section of the page itself. A page drawn as `srcdoc` takes the address of the app around it as its base, so there the link has to name the page. */
  self: "" | "about:srcdoc";
}

export function openableLink(address: string): URL | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  return ["https:", "http:", "mailto:"].includes(url.protocol) ? url : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: a static page runs no script, so nothing in it can ask before a link opens. Each link out of the organization therefore points to the platform's own page, which shows the whole address and opens it only when the person agrees. A link to a host inside the organization stays as it is. */
export function askFirst(opts: {
  leaving: string;
  isInside: (host: string) => boolean;
  self: PageLinks["self"];
}): PageLinks {
  const asked = `${opts.leaving}?to=`;
  const out = (address: string): string | null => {
    const url = openableLink(address);
    if (!url) return null;
    if (url.protocol !== "mailto:" && opts.isInside(url.hostname))
      return url.href;
    return `${asked}${encodeURIComponent(url.href)}`;
  };
  return {
    self: opts.self,
    out,
    own: (address) => {
      if (!address.startsWith(asked)) return false;
      try {
        return out(decodeURIComponent(address.slice(asked.length))) === address;
      } catch {
        return false;
      }
    },
  };
}
