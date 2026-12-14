import { useEffect, useRef, useState } from "react";

import { useDiscoverMcp } from "../api/mutations.js";
import { validateMcpUrl } from "../lib/mcp-url.js";
import { mutationMessage } from "../lib/mutation-message.js";

const DETECT_DEBOUNCE_MS = 500;
const DISCOVERY_FALLBACK_ERROR = "Couldn't check this MCP server URL.";

export type McpAuthDetection =
  | { status: "idle" }
  | { status: "detecting" }
  | { status: "detected"; auth: "oauth" | "none" }
  | { status: "error"; message: string };

export function useMcpAuthDetection(url: string): McpAuthDetection {
  const [state, setState] = useState<McpAuthDetection>({ status: "idle" });
  const discover = useDiscoverMcp({ silent: true });
  const latestUrlRef = useRef(url);
  latestUrlRef.current = url;

  useEffect(() => {
    if (validateMcpUrl(url) !== null) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "detecting" });
    const handle = setTimeout(() => {
      discover
        .mutateAsync({ url })
        .then((r) => {
          if (latestUrlRef.current === url)
            setState({ status: "detected", auth: r.auth });
        })
        .catch((err: unknown) => {
          if (latestUrlRef.current === url) {
            setState({
              status: "error",
              message:
                mutationMessage(err, DISCOVERY_FALLBACK_ERROR) ??
                DISCOVERY_FALLBACK_ERROR,
            });
          }
        });
    }, DETECT_DEBOUNCE_MS);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  return state;
}
