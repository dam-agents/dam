import {
  AVATAR_CHARACTERS,
  type AvatarCharacter,
} from "api-server-api/avatar/svg";
import {
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import { useMarkAvatarPicked } from "../../../getting-started/api/mutations.js";
import { AvatarEgg } from "../../../getting-started/components/avatar-egg.js";
import { useOpenChecklist } from "../../../getting-started/hooks/use-open-checklist.js";
import {
  useFreshAvatars,
  useUnlockedAvatars,
} from "../../../getting-started/hooks/use-unlocked-avatars.js";
import { AgentAvatar } from "./agent-avatar.js";
import { NewAvatarDot } from "./new-avatar-dot.js";

const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 300;

/**
 * UNIT_BOUNDARY_DESCRIPTION: The owner chooses one of the fixed avatar
 * characters for an agent. The grid opens like a tooltip when a mouse rests on
 * the trigger or the trigger takes focus, and stays while the pointer moves
 * into it; a click or Enter opens it and moves focus into the grid. A pick
 * closes the grid. The figures are aria-hidden, so every control carries the
 * character's name for screen readers.
 */
export function AvatarPicker({
  value,
  onChange,
  children,
}: {
  value: AvatarCharacter;
  onChange: (avatar: AvatarCharacter) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const refocusing = useRef(false);
  const focusInside = useRef(false);
  const focusOnMount = useRef(false);
  const focusGrid = (grid: HTMLDivElement) =>
    (
      grid.querySelector<HTMLElement>("[aria-pressed=true]") ??
      grid.querySelector<HTMLElement>("button")
    )?.focus();
  useEffect(() => () => clearTimeout(timer.current), []);
  const later = (next: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!next && focusInside.current) return;
      setOpen(next);
    }, ms);
  };
  const set = (next: boolean) => {
    clearTimeout(timer.current);
    setOpen(next);
  };
  const hover = {
    onPointerEnter: (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      later(true, open ? 0 : HOVER_OPEN_MS);
    },
    onPointerLeave: (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      later(false, HOVER_CLOSE_MS);
    },
  };
  return (
    <Popover open={open} onOpenChange={set}>
      <PopoverAnchor asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label={`Avatar: ${value}. Choose an avatar`}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid="avatar-picker"
          className="relative flex shrink-0 rounded-md"
          {...hover}
          onFocus={(e) => {
            if (refocusing.current) refocusing.current = false;
            else if (e.currentTarget.matches(":focus-visible")) set(true);
          }}
          onClick={() => {
            set(true);
            if (gridRef.current) focusGrid(gridRef.current);
            else focusOnMount.current = true;
          }}
        >
          {children}
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-auto p-3"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (!focusInside.current) return;
          focusInside.current = false;
          refocusing.current = true;
          triggerRef.current?.focus();
        }}
        onInteractOutside={(e) => {
          if (triggerRef.current?.contains(e.target as Node))
            e.preventDefault();
        }}
        {...hover}
      >
        <div
          ref={(el) => {
            gridRef.current = el;
            if (!el || !focusOnMount.current) return;
            focusOnMount.current = false;
            focusGrid(el);
          }}
          onFocus={() => (focusInside.current = true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget))
              focusInside.current = false;
          }}
        >
          <AvatarGrid
            value={value}
            onPick={(character) => {
              set(false);
              if (character !== value) onChange(character);
            }}
            onLeave={() => set(false)}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The grid of avatar characters. A user picks from
 * the characters they unlocked on the Get started checklist, plus the one the
 * agent already shows; the rest are eggs. Opening the grid clears the new
 * marks for good, but they stay on while it is open so the user sees which
 * characters are new. While any are locked, a link opens the
 * checklist so the user can see how to unlock them.
 */
export function AvatarGrid({
  value,
  onPick,
  onLeave,
}: {
  value: AvatarCharacter;
  onPick: (avatar: AvatarCharacter) => void;
  onLeave: () => void;
}) {
  const unlocked = useUnlockedAvatars();
  const freshOnOpen = useFreshAvatars();
  const [fresh] = useState(freshOnOpen);
  const { mutate: markPicked } = useMarkAvatarPicked();
  useEffect(() => {
    for (const character of fresh) markPicked({ character });
  }, [fresh, markPicked]);
  const openChecklist = useOpenChecklist();
  const usable = AVATAR_CHARACTERS.filter(
    (c) => unlocked === null || c === value || unlocked.includes(c),
  );
  const locked = AVATAR_CHARACTERS.filter((c) => !usable.includes(c));
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Avatar" className="grid grid-cols-4 gap-2">
        {usable.map((character) => (
          <button
            key={character}
            type="button"
            aria-pressed={character === value}
            aria-label={character}
            onClick={() => onPick(character)}
            className={cn(
              "group relative flex size-14 items-center justify-center rounded-lg border transition-colors",
              character === value
                ? "border-primary bg-primary/5"
                : "border-border hover:bg-muted/40",
            )}
          >
            <AgentAvatar name="" avatar={character} size={36} />
            {fresh.includes(character) && (
              <>
                <NewAvatarDot className="top-1.5 right-1.5" />
                <span className="sr-only">New</span>
              </>
            )}
          </button>
        ))}
        {locked.map((character) => (
          <span
            key={character}
            role="img"
            aria-label="Locked avatar"
            className="flex size-14 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30"
          >
            <AvatarEgg className="size-7" />
          </span>
        ))}
      </div>
      {locked.length > 0 && (
        <button
          type="button"
          onClick={() => {
            onLeave();
            openChecklist();
          }}
          className="self-start text-sm text-primary hover:underline"
        >
          See how to unlock the rest
        </button>
      )}
    </div>
  );
}
