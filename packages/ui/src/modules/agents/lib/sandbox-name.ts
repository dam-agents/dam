const AGENT_NAME_PREFIX = "general-agent";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizedName(name: string): string {
  return name.trim().toLowerCase();
}

export function nextSandboxName(
  prefix: string,
  takenNames: Iterable<string>,
): string {
  const pattern = new RegExp(
    `^${escapeRegExp(prefix.toLowerCase())}(?:-(\\d+))?$`,
  );
  let highest = 0;
  for (const taken of takenNames) {
    const match = pattern.exec(normalizedName(taken));
    if (!match) continue;
    const ordinal = match[1] === undefined ? 1 : Number(match[1]);
    if (Number.isSafeInteger(ordinal) && ordinal > highest) highest = ordinal;
  }
  return highest === 0 ? prefix : `${prefix}-${highest + 1}`;
}

export function nextAgentName(takenNames: Iterable<string>): string {
  return nextSandboxName(AGENT_NAME_PREFIX, takenNames);
}
