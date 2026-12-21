import type { VideoComponent } from "api-server-api/chat-forms";

import { AgentMedia } from "../../../agents/components/agent-media.js";
import { useOutsideContent } from "../../../agents/contexts/outside-content-context.js";
import { loadsBySelf } from "../../../agents/lib/outside-content.js";
import { useA2uiBindings } from "../../hooks/use-a2ui-bindings.js";
import { safeMediaUrl } from "../../lib/safe-url.js";

interface Props {
  component: VideoComponent;
}

export function A2uiVideo({ component }: Props) {
  const bindings = useA2uiBindings();
  const outside = useOutsideContent();
  const src = safeMediaUrl(bindings.text(component.url), "media");
  if (!src) return null;
  const named =
    component.posterUrl === undefined
      ? null
      : safeMediaUrl(bindings.text(component.posterUrl), "image");
  const poster =
    named !== null && loadsBySelf(outside, named, window.location.origin)
      ? named
      : undefined;
  return (
    <AgentMedia kind="video" address={src}>
      <video
        src={src}
        poster={poster}
        controls
        preload="metadata"
        className="max-h-80 w-full rounded-md bg-black"
      />
    </AgentMedia>
  );
}
