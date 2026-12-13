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

// UNIT_BOUNDARY_DESCRIPTION: whether a document that JSON.parse accepted repeats a key in one of its objects, with keys compared in any letter case. JSON.parse keeps the last of two keys, while another reader upstream may keep the first, or match keys either way, so a body with a repeated key is one the gate and the upstream could read differently.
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
        const key = (
          JSON.parse(validJson.slice(i, end)) as string
        ).toLowerCase();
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
