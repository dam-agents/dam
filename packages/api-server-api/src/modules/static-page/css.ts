const LOADING_FUNCTIONS = new Set(["src", "image-set", "-webkit-image-set"]);
const PLAIN_IN_LOADING =
  /^(?:url|src|type|calc|(?:-webkit-)?image-set|[a-z-]*-gradient)$/;
const NAME_START = /[a-z_\-\u0080-\uffff]/i;
const NAME = /[\w\-\u0080-\uffff]/;
const SPACE = /\s/;
const HEX = /[0-9a-f]/i;

interface Address {
  value: string;
  from: number;
  to: number;
  written: "url" | "string";
}

function carried(address: string): boolean {
  const trimmed = address.trim().toLowerCase();
  return (
    trimmed === "" || trimmed.startsWith("data:") || trimmed.startsWith("#")
  );
}

class Reader {
  at = 0;

  constructor(readonly css: string) {}

  peek(): string {
    return this.css[this.at] ?? "";
  }

  escapes(): boolean {
    return (
      this.peek() === "\\" && !/^[\n\r\f]?$/.test(this.css[this.at + 1] ?? "")
    );
  }

  skipSpace(): void {
    while (this.peek() && SPACE.test(this.peek())) this.at += 1;
  }

  escaped(): string {
    this.at += 1;
    let hex = "";
    while (hex.length < 6 && HEX.test(this.peek())) {
      hex += this.peek();
      this.at += 1;
    }
    if (!hex) {
      const char = this.peek();
      this.at += 1;
      return char;
    }
    if (SPACE.test(this.peek())) this.at += 1;
    const code = Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
  }

  name(): string {
    const parts: string[] = [];
    for (;;) {
      if (this.escapes()) parts.push(this.escaped());
      else if (this.peek() && NAME.test(this.peek())) {
        parts.push(this.peek());
        this.at += 1;
      } else return parts.join("");
    }
  }

  string(): string {
    const quote = this.peek();
    const parts: string[] = [];
    this.at += 1;
    while (this.peek() && this.peek() !== quote && this.peek() !== "\n") {
      if (this.escapes()) parts.push(this.escaped());
      else if (this.peek() === "\\") this.at += 2;
      else {
        parts.push(this.peek());
        this.at += 1;
      }
    }
    if (this.peek() === quote) this.at += 1;
    return parts.join("");
  }

  bareUrl(): string {
    const parts: string[] = [];
    while (this.peek() && this.peek() !== ")") {
      if (this.escapes()) parts.push(this.escaped());
      else {
        parts.push(this.peek());
        this.at += 1;
      }
    }
    this.at += 1;
    return parts.join("");
  }

  comment(): void {
    const end = this.css.indexOf("*/", this.at + 2);
    this.at = end < 0 ? this.css.length : end + 2;
  }
}

function addressesIn(css: string): Address[] {
  const reader = new Reader(css);
  const found: Address[] = [];
  const open: string[] = [];
  let rule: "import" | "namespace" | null = null;

  const add = (value: string, from: number, written: Address["written"]) => {
    if (rule !== "namespace")
      found.push({ value, from, to: reader.at, written });
  };

  while (reader.at < css.length) {
    const from = reader.at;
    const char = reader.peek();
    if (char === "/" && css[from + 1] === "*") reader.comment();
    else if (char === '"' || char === "'") {
      const value = reader.string();
      const inside = open[open.length - 1];
      if (inside === "url" || LOADING_FUNCTIONS.has(inside ?? ""))
        add(value, from, "string");
      else if (rule === "import" && open.length === 0)
        add(value, from, "string");
    } else if (char === "@") {
      reader.at += 1;
      const name = reader.name().toLowerCase();
      rule = name === "import" || name === "namespace" ? name : null;
    } else if (NAME_START.test(char) || reader.escapes()) {
      const name = reader.name().toLowerCase();
      if (reader.peek() !== "(") continue;
      reader.at += 1;
      if (
        LOADING_FUNCTIONS.has(open[open.length - 1] ?? "") &&
        !PLAIN_IN_LOADING.test(name)
      )
        found.push({ value: `${name}()`, from, to: from, written: "string" });
      if (name === "url") {
        reader.skipSpace();
        if (reader.peek() !== '"' && reader.peek() !== "'") {
          add(reader.bareUrl().trim(), from, "url");
          continue;
        }
      }
      open.push(name);
    } else {
      reader.at += 1;
      if (char === "(") open.push("");
      else if (char === ")") open.pop();
      else if (char === ";" || char === "{" || char === "}") {
        rule = null;
        open.length = 0;
      }
    }
  }
  return found.filter(({ value }) => !carried(value));
}

/* UNIT_BOUNDARY_DESCRIPTION: a stylesheet, a style attribute or a drawing's attribute without what it loads from an address, and those addresses. It reads the text as a browser does, token by token, so a comment mark inside a string hides nothing and an escaped name is read as the name. Each outside address gives way to an empty one and the rest of the text stays as written. One pass, so the time grows with the length alone. */
export function cleanCss(css: string): { css: string; outside: string[] } {
  const addresses = addressesIn(css);
  const parts: string[] = [];
  let at = 0;
  for (const { from, to, written } of addresses) {
    parts.push(css.slice(at, from));
    if (to > from) parts.push(written === "url" ? "url(data:,)" : '"data:,"');
    at = to;
  }
  parts.push(css.slice(at));
  return {
    css: parts.join(""),
    outside: [...new Set(addresses.map(({ value }) => value))],
  };
}
