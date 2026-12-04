import "./agent-avatar.css";

import {
  type AvatarCharacter,
  avatarCharacter,
  type AvatarMood,
  avatarSvg,
} from "api-server-api/avatar/svg";
import { useMemo } from "react";

import { cn } from "@/lib/utils";

import { getUser } from "../../../../auth.js";
import type { AgentView } from "../../../../types.js";
import type { AgentDisplayState } from "../../utils/agent-resolver.js";

export type AgentAvatarMood = AvatarMood | "disabled";

export function avatarMood(
  state: AgentDisplayState | undefined,
  agent: Partial<Pick<AgentView, "disabled">> | null | undefined,
): AgentAvatarMood {
  return agent?.disabled || state === "disabled" ? "disabled" : "awake";
}

export function resolveCharacter(
  name: string,
  avatar: string | null | undefined,
): AvatarCharacter {
  return avatarCharacter(
    avatar ?? undefined,
    getUser()?.profile.sub ?? "",
    name,
  );
}

interface Props {
  name: string;
  avatar?: string | null;
  size?: number;
  mood?: AgentAvatarMood;
  playing?: boolean;
  className?: string;
}

export function AgentAvatar({
  name,
  avatar,
  size = 24,
  mood = "awake",
  playing = false,
  className,
}: Props) {
  const owner = getUser()?.profile.sub ?? "";
  const character = useMemo(
    () => avatarCharacter(avatar ?? undefined, owner, name),
    [avatar, owner, name],
  );
  const svg = useMemo(
    () => avatarSvg(character, mood === "awake" ? "awake" : "asleep"),
    [character, mood],
  );
  const props = {
    "data-testid": "agent-avatar",
    "data-character": character,
    "data-mood": mood,
    "data-playing": playing || undefined,
    "aria-hidden": true,
    className: cn("agent-avatar inline-block shrink-0 select-none", className),
    style: { width: size, height: size },
  };
  return <span {...props} dangerouslySetInnerHTML={{ __html: svg }} />;
}
