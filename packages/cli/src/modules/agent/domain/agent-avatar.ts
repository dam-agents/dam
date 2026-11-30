import { avatarSchema } from "api-server-api";
import {
  type AvatarCharacter,
  AVATAR_CHARACTERS,
} from "api-server-api/avatar/svg";
import { err, ok, type Result } from "../../../result.js";

export type AvatarChoice =
  { kind: "value"; avatar: AvatarCharacter } | { kind: "default" };

export type AvatarFlagError =
  { kind: "conflict" } | { kind: "unknown"; input: string };

/**
 * UNIT_BOUNDARY_DESCRIPTION: the avatar flags of `dam agent create` and
 * `update` name one avatar at most. `--avatar` takes what the web app's
 * picker stores: one of the built-in characters.
 */
export function parseAvatarFlags(opts: {
  avatar?: string;
  avatarDefault?: boolean;
}): Result<AvatarChoice | undefined, AvatarFlagError> {
  const given = [opts.avatar !== undefined, opts.avatarDefault === true].filter(
    Boolean,
  ).length;
  if (given > 1) return err({ kind: "conflict" });
  if (opts.avatarDefault) return ok({ kind: "default" });
  if (opts.avatar === undefined) return ok(undefined);
  const parsed = avatarSchema.safeParse(opts.avatar.trim());
  return parsed.success
    ? ok({ kind: "value", avatar: parsed.data })
    : err({ kind: "unknown", input: opts.avatar });
}

export function describeAvatarFlagError(e: AvatarFlagError): string {
  if (e.kind === "conflict") return "pass one of --avatar and --avatar-default";
  return `unknown avatar \`${e.input}\`; pass a character (${AVATAR_CHARACTERS.join(", ")})\nhint: run \`dam agent avatars\` to list them`;
}

export function renderAvatar(avatar: string | null | undefined): string {
  return avatar ?? "<default>";
}
