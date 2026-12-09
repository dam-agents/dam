import { createInterface } from "node:readline";

export interface ChatConsole {
  onLine(handler: (line: string) => void): void;
  onInterrupt(handler: (typing: boolean) => void): void;
  onClose(handler: () => void): void;
  prompt(label?: string): void;
  clearInput(): void;
  write(text: string): void;
  line(text: string, key?: string): void;
  replace(key: string, text: string): void;
  close(): void;
}

const INPUT_PROMPT = "> ";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The person's side of `dam chat`: a readline
 * prompt on the terminal, and the agent's reply streamed beside it. Agent text
 * is written as it arrives; a whole line, such as a tool call or a notice,
 * starts at the left edge even when the reply before it did not end its line.
 * A line given a key can be redrawn in place while nothing was written after
 * it, so a tool call's line gains its result instead of printing twice.
 * Ctrl+C reaches the chat as an interrupt that says whether the person was
 * typing, and Ctrl+D or the end of input closes it.
 */
export function createChatConsole(
  input: NodeJS.ReadStream,
  output: NodeJS.WriteStream,
): ChatConsole {
  const rl = createInterface({ input, output, prompt: INPUT_PROMPT });
  let atLineStart = true;
  let lastKey: string | null = null;
  let closed = false;
  rl.on("close", () => {
    closed = true;
  });

  const writeRaw = (text: string): void => {
    if (text === "") return;
    output.write(text);
    atLineStart = text.endsWith("\n");
  };

  return {
    onLine(handler) {
      rl.on("line", (line) => {
        atLineStart = true;
        lastKey = null;
        handler(line);
      });
    },
    onInterrupt(handler) {
      rl.on("SIGINT", () => handler(rl.line !== ""));
    },
    onClose(handler) {
      rl.on("close", handler);
    },
    prompt(label) {
      if (closed) return;
      if (!atLineStart) writeRaw("\n");
      rl.setPrompt(label ?? INPUT_PROMPT);
      rl.prompt();
      atLineStart = false;
      lastKey = null;
    },
    clearInput() {
      rl.write(null, { ctrl: true, name: "u" });
    },
    write(text) {
      writeRaw(text);
      lastKey = null;
    },
    line(text, key) {
      if (!atLineStart) writeRaw("\n");
      writeRaw(`${text}\n`);
      lastKey = key ?? null;
    },
    replace(key, text) {
      if (lastKey === key && atLineStart) {
        writeRaw(`\x1b[1A\r\x1b[2K${text}\n`);
        return;
      }
      this.line(text, key);
    },
    close() {
      if (!closed) rl.close();
    },
  };
}
