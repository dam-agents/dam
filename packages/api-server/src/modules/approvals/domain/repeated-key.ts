function stringEnd(text: string, start: number): number {
  let i = start + 1;
  while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
  return i + 1;
}

function nextToken(text: string, from: number): string | undefined {
  let i = from;
  while (
    text[i] === " " ||
    text[i] === "\t" ||
    text[i] === "\n" ||
    text[i] === "\r"
  )
    i++;
  return text[i];
}

// UNIT_BOUNDARY_DESCRIPTION: a key with its letter case folded letter by letter, each letter lowered and then raised, as a JSON reader that matches keys in any letter case compares them. A letter that would become several stays lowered, as such a reader matches letter for letter. Two keys with the same folded form may name the same field for such a reader.
export function foldedKey(key: string): string {
  let folded = "";
  for (const letter of key) {
    const lower = letter.toLowerCase();
    const upper = lower.toUpperCase();
    folded += [...upper].length === 1 ? upper : lower;
  }
  return folded;
}

// UNIT_BOUNDARY_DESCRIPTION: whether a document that JSON.parse accepted repeats a key in one of its objects, with keys compared by their folded form. JSON.parse keeps the last of two keys, while another reader upstream may keep the first, or match keys either way, so a body with a repeated key is one the gate and the upstream could read differently.
export function hasRepeatedKey(validJson: string): boolean {
  const open: (Set<string> | null)[] = [];
  let i = 0;
  while (i < validJson.length) {
    const c = validJson[i];
    if (c === "{") open.push(new Set());
    else if (c === "[") open.push(null);
    else if (c === "}" || c === "]") open.pop();
    else if (c === '"') {
      const end = stringEnd(validJson, i);
      const keys = open[open.length - 1];
      if (keys && nextToken(validJson, end) === ":") {
        const key = foldedKey(JSON.parse(validJson.slice(i, end)) as string);
        if (keys.has(key)) return true;
        keys.add(key);
      }
      i = end;
      continue;
    }
    i++;
  }
  return false;
}
