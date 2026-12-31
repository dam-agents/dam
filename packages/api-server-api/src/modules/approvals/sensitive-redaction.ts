import {
  findSensitiveSpans,
  maskedQuery,
  type SensitiveScanOptions,
} from "./sensitive-query.js";
import { SENSITIVE_DATA_KINDS } from "./sensitive-data.js";

// UNIT_BOUNDARY_DESCRIPTION: how a scan is set for text that goes to an agent or a model: every kind but an email address, so phone numbers, cards, keys and the rest are found and mail addresses stay; a social security number added; no limit on the length of the text; and the linear form of the shapes whose cost can grow with the square of the text.
export const REDACTION_SCAN: SensitiveScanOptions = {
  include: SENSITIVE_DATA_KINDS,
  exclude: ["email"],
  capped: false,
  linear: true,
};

// UNIT_BOUNDARY_DESCRIPTION: a text with the personal data and secrets in it replaced by their kind in brackets, such as `[a phone number]`, for text that goes to an agent or a model. It looks for every kind but an email address, with a social security number added, on a text of any length, and with the shapes that cost time in line with the text. The same text always gives the same result, and no placeholder holds a shape the scan finds, so redacting a redacted text changes nothing. It throws when the scan fails, and the caller must then not pass the text on.
export function redactSensitive(text: string): string {
  return maskedQuery(text, findSensitiveSpans(text, REDACTION_SCAN));
}
