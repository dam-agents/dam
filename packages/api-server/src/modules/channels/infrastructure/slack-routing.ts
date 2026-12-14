import { match } from "ts-pattern";
import type { SlackSender } from "./slack-sender.js";

export interface RosterEntry {
  teamId: string;
  instanceName: string;
  name: string;
  owner: string;
  ambient: boolean;
  history: boolean;
  isDefault: boolean;
}

export interface RoutedMention {
  target: RosterEntry | null;
  addressedByName: boolean;
  ambiguousName: string | null;
}

const LEADING_MENTIONS = /^(?:\s*<@[^>]+>)+\s*/;

const NAME_TERMINATOR = /^[\s:,;.!?—-]/;

export function stripLeadingMentions(text: string): string {
  return text.replace(LEADING_MENTIONS, "");
}

export function sessionTitleOf(text: string): string {
  return (
    stripLeadingMentions(text)
      .replace(/^:\s*/, "")
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function sameAgentName(a: string, b: string): boolean {
  const wanted = normalize(b);
  return wanted.length > 0 && normalize(a) === wanted;
}

function startsWithName(body: string, name: string): boolean {
  if (!name) return false;
  if (!body.startsWith(name)) return false;
  const rest = body.slice(name.length);
  return rest.length === 0 || NAME_TERMINATOR.test(rest);
}

export function defaultOf(roster: RosterEntry[]): RosterEntry | null {
  return roster.find((entry) => entry.isDefault) ?? null;
}

export function orderAmbientReaders(
  readers: RosterEntry[],
  rng: () => number = Math.random,
): RosterEntry[] {
  const primary = readers.filter((entry) => entry.isDefault);
  const rest = readers.filter((entry) => !entry.isDefault);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  return [...primary, ...rest];
}

export function senderReaches(
  sender: SlackSender,
  binding: { instanceName: string },
): boolean {
  return match(sender)
    .with({ kind: "person" }, () => true)
    .with({ kind: "agent" }, ({ agentId }) => agentId !== binding.instanceName)
    .with({ kind: "companion" }, { kind: "app" }, () => true)
    .exhaustive();
}

export function peerTaggedBy(
  text: string,
  author: string,
  roster: RosterEntry[],
  botUserId: string | null,
): RosterEntry | null {
  if (!botUserId || !text.includes(`<@${botUserId}>`)) return null;
  const target = routeMention(text, roster)?.target ?? null;
  return target && target.instanceName !== author ? target : null;
}

export function matchRosterName(
  roster: RosterEntry[],
  candidate: string,
): { matches: RosterEntry[]; name: string } {
  const wanted = normalize(candidate);
  const matches = roster.filter(
    (entry) => normalize(entry.name) === wanted && wanted.length > 0,
  );
  return { matches, name: wanted };
}

/* UNIT_BOUNDARY_DESCRIPTION: the name a mention opens with when it is one of
 * `names`, the longest when several fit. The worker asks it with the names of
 * the post-only Agents of a conversation: such an Agent is not in the roster,
 * so a mention that names it would otherwise go to the default Agent with
 * nobody told why. */
export function openingName(text: string, names: string[]): string | null {
  const body = normalize(stripLeadingMentions(text));
  return names
    .filter((name) => startsWithName(body, normalize(name)))
    .reduce<string | null>(
      (longest, name) =>
        longest === null || normalize(name).length > normalize(longest).length
          ? name
          : longest,
      null,
    );
}

export function routeMention(
  text: string,
  roster: RosterEntry[],
): RoutedMention | null {
  if (roster.length === 0) return null;
  const fallback = defaultOf(roster);

  const body = normalize(stripLeadingMentions(text));
  const named = roster.filter((entry) =>
    startsWithName(body, normalize(entry.name)),
  );

  if (named.length === 0)
    return { target: fallback, addressedByName: false, ambiguousName: null };

  const longest = named.reduce((a, b) =>
    normalize(b.name).length > normalize(a.name).length ? b : a,
  );
  const tied = named.filter(
    (entry) => normalize(entry.name).length === normalize(longest.name).length,
  );

  if (tied.length > 1)
    return {
      target: fallback,
      addressedByName: false,
      ambiguousName: longest.name,
    };

  return { target: longest, addressedByName: true, ambiguousName: null };
}

const OPENING_QUOTE = /["“”„]/;

const CLOSING_QUOTE = /["“”]\s*$/;

export interface WhisperRequest {
  name: string;
  message: string | null;
}

export function parseWhisperRequest(text: string): WhisperRequest {
  const trimmed = text.trim();
  const open = OPENING_QUOTE.exec(trimmed);
  if (!open) return { name: trimmed, message: null };
  const message = trimmed
    .slice(open.index + 1)
    .replace(CLOSING_QUOTE, "")
    .trim();
  return {
    name: trimmed.slice(0, open.index).trim(),
    message: message || null,
  };
}
