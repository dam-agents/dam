const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/* UNIT_BOUNDARY_DESCRIPTION: a Slack call that fails carries its error code
 * such as `message_not_found`, and that code is the only part of the failure a
 * log keeps. Anything else the error holds is Slack's own text, which can name
 * the message or the file it refused. */
export function slackErrorCode(err: unknown): string | undefined {
  const code = (err as { data?: { error?: unknown } } | null)?.data?.error;
  return typeof code === "string" && CODE.test(code) ? code : undefined;
}
