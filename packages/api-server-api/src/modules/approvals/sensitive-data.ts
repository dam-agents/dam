export const SENSITIVE_DATA_KINDS = [
  "email",
  "phone",
  "payment_card",
  "iban",
  "api_key",
  "token",
  "private_key",
  "password",
  "ssn",
] as const;

export type SensitiveDataKind = (typeof SENSITIVE_DATA_KINDS)[number];

export interface SensitiveSpan {
  kind: SensitiveDataKind;
  start: number;
  end: number;
}

// UNIT_BOUNDARY_DESCRIPTION: what the platform found in a web search's query that looks like personal data or a secret. `kinds` names every kind found in the whole query, in the order of `SENSITIVE_DATA_KINDS`. `spans` are the places in the query as the approval shows it, as offsets in UTF-16 code units, in order and without overlap; a find past the shown part has a kind and no span.
export interface FlaggedQuery {
  kinds: SensitiveDataKind[];
  spans: SensitiveSpan[];
}

const KIND_NAMES: Record<SensitiveDataKind, string> = {
  email: "an email address",
  phone: "a phone number",
  payment_card: "a payment card number",
  iban: "a bank account number",
  api_key: "an API key",
  token: "an access token",
  private_key: "a private key",
  password: "a password",
  ssn: "a social security number",
};

export function sensitiveKindName(kind: SensitiveDataKind): string {
  return KIND_NAMES[kind];
}

// UNIT_BOUNDARY_DESCRIPTION: the kinds of a flagged query as one phrase for a sentence, such as "an email address and an API key", the same in the web UI, on a Slack card and in the text an agent reads.
export function sensitiveKindsPhrase(
  kinds: readonly SensitiveDataKind[],
): string {
  const names = kinds.map(sensitiveKindName);
  const last = names.pop();
  if (last === undefined) return "sensitive data";
  return names.length === 0 ? last : `${names.join(", ")} and ${last}`;
}

export function flaggedQueryLine(kinds: readonly SensitiveDataKind[]): string {
  return `This query looks like it holds ${sensitiveKindsPhrase(kinds)}.`;
}

export function flaggedQueryNote(kinds: readonly SensitiveDataKind[]): string {
  return `${flaggedQueryLine(kinds)} If you allow it, that text goes to the search provider.`;
}
