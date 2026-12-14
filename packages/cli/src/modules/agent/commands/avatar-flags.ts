import type { Command } from "commander";
import type { AgentService } from "../services/agent-service.js";
import {
  describeAvatarFlagError,
  parseAvatarFlags,
} from "../domain/agent-avatar.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT } from "../../shared/exit-codes.js";

export interface AvatarOpts {
  avatar?: string;
  avatarDefault?: boolean;
}

export function addAvatarOptions(cmd: Command, verb: string): Command {
  return cmd
    .option(
      "--avatar <character>",
      `${verb} one of the built-in characters (see \`dam agent avatars\`)`,
    )
    .option(
      "--avatar-default",
      "show the character picked from your identity and the agent's name",
    );
}

function invalid(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  return process.exit(EXIT_INVALID_INPUT);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the avatar flags become the value for the
 * agent's `avatar` field under the web app picker's rules: a character only
 * once the Getting Started Checklist unlocked it, unless the agent already
 * shows it. `undefined` leaves the avatar alone and `null` clears it, so the
 * agent shows its default character again.
 */
export async function avatarFromFlagsOrExit(
  opts: AvatarOpts,
  deps: {
    agentService: AgentService;
    host: string;
    current?: string | null;
  },
): Promise<string | null | undefined> {
  const parsed = parseAvatarFlags(opts);
  if (!parsed.ok) invalid(describeAvatarFlagError(parsed.error));
  const choice = parsed.value;
  if (choice === undefined) return undefined;
  if (choice.kind === "default") return null;
  if (choice.avatar === deps.current) return choice.avatar;
  const unlocked = await deps.agentService.unlockedCharacters();
  exitOnServiceError(unlocked, deps.host);
  if (!unlocked.value.includes(choice.avatar))
    invalid(
      `the \`${choice.avatar}\` avatar is still locked; finish a Getting Started task in the web app to unlock it\nhint: run \`dam agent avatars\` to see which are unlocked`,
    );
  return choice.avatar;
}
