import type { CodeBlockComponent } from "api-server-api/chat-forms";

import { Markdown } from "@/components/markdown";

import { useA2uiBindings } from "../../hooks/use-a2ui-bindings.js";
import { fencedCode } from "../../lib/fence.js";

const LANGUAGE = /^[\w+#.-]*$/;

interface Props {
  component: CodeBlockComponent;
}

export function A2uiCodeBlock({ component }: Props) {
  const code = useA2uiBindings().text(component.code);
  const language = LANGUAGE.test(component.language ?? "")
    ? (component.language ?? "")
    : "";
  return (
    <Markdown author="agent" className="prose-flush">
      {fencedCode(code, language)}
    </Markdown>
  );
}
