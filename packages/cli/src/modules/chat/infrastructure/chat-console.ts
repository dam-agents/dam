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
  redraw(key: string, text: string): void;
  close(): void;
}

const INPUT_PROMPT = "> ";

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The person's side of `dam chat`: a readline
 * prompt on the terminal, and the agent's reply streamed beside it. Agent text
 * is written as it arrives; a whole line, such as a tool call or a notice,
 * starts at the left edge even when the reply before it did not end its line.
 * Output that arrives while the prompt shows clears the prompt's row first, and
 * the next prompt draws it again with what the person had typed. A line given
 * a key can be redrawn in place while nothing was written after it, so a tool
 * call's line gains its result instead of printing twice; a line wider than
 * the terminal is redrawn over every row it wrapped to.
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
  let lastText = "";
  let shownPrompt: string | null = null;
  let closed = false;
  rl.on("close", () => {
    closed = true;
    if (shownPrompt !== null || !atLineStart) output.write("\n");
    shownPrompt = null;
    atLineStart = true;
  });

  const rowsOf = (text: string): number => {
    const width = output.columns && output.columns > 0 ? output.columns : 80;
    const visible = [...text.replace(ANSI, "")].length;
    return Math.max(1, Math.ceil(visible / width));
  };

  const clearPrompt = (): void => {
    if (shownPrompt === null) return;
    output.write("\r\x1b[2K");
    shownPrompt = null;
    atLineStart = true;
  };

  const writeRaw = (text: string): void => {
    if (text === "") return;
    clearPrompt();
    output.write(text);
    atLineStart = text.endsWith("\n");
  };

  return {
    onLine(handler) {
      rl.on("line", (line) => {
        atLineStart = true;
        shownPrompt = null;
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
      const text = label ?? INPUT_PROMPT;
      if (closed || shownPrompt === text) return;
      if (shownPrompt === null && !atLineStart) writeRaw("\n");
      rl.setPrompt(text);
      rl.prompt(true);
      shownPrompt = text;
      atLineStart = false;
      lastKey = null;
    },
    clearInput() {
      rl.write(null, { ctrl: true, name: "e" });
      rl.write(null, { ctrl: true, name: "u" });
    },
    write(text) {
      writeRaw(text);
      lastKey = null;
    },
    line(text, key) {
      clearPrompt();
      if (!atLineStart) writeRaw("\n");
      writeRaw(`${text}\n`);
      lastKey = key ?? null;
      lastText = text;
    },
    replace(key, text) {
      if (lastKey === key && atLineStart && shownPrompt === null) {
        output.write(`\x1b[${rowsOf(lastText)}A\r\x1b[0J${text}\n`);
        lastText = text;
        return;
      }
      this.line(text, key);
    },
    redraw(key, text) {
      if (lastKey === key && text !== lastText) this.replace(key, text);
    },
    close() {
      if (!closed) rl.close();
    },
  };
}
