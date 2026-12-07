import { createContext, useContext, useEffect, useRef, useState } from "react";

/* UNIT_BOUNDARY_DESCRIPTION: What the login page's Slack illustrations share:
 * the Slack palette, brand context, reduced-motion and in-view hooks, the
 * play-once animation stepper, and the shared Slack chrome (workspace header,
 * avatars, reveal/typing/reaction primitives, and message composer). */

export const SLACK_AUBERGINE = "#3F0E40";
export const SLACK_ACTIVE = "#1164A3";
export const THREAD_BLUE = "#1264A3";
export const SEND_GREEN = "#007A5A";

const BrandContext = createContext("Platform");

export const BrandProvider = BrandContext.Provider;

export function useBrand() {
  return useContext(BrandContext);
}

function brandMark(brand: string) {
  const initials = brand
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0]!)
    .join("");
  return (initials.length > 1 ? initials : brand).slice(0, 3).toUpperCase();
}

export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const handler = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);
  return reduced;
}

export function useInView(ref: React.RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { threshold: 0.15 },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [ref]);
  return visible;
}

// UNIT_BOUNDARY_DESCRIPTION: the illustration's animation step. It plays once, the first time the illustration is in view, and then rests on the last step for good: scrolling it out of view again (paused) or back in never replays it, and if it leaves the view part way through, its pending steps are cancelled and it shows the last step. With reduced motion, or when the page asks for a still illustration, it shows the last step from the start.
export function useAnimationStep(
  beats: readonly number[],
  offsetMs: number,
  paused: boolean,
  reduceMotion: boolean,
) {
  const lastStep = beats.length - 1;
  const [step, setStep] = useState(reduceMotion ? lastStep : -1);
  const hasPlayed = useRef(false);

  useEffect(() => {
    const finished = reduceMotion || hasPlayed.current;
    if (finished) {
      setStep(lastStep);
      return;
    }
    if (paused) return;

    hasPlayed.current = true;

    const timers = beats.map((beat, i) =>
      setTimeout(() => setStep(i), beat + offsetMs),
    );
    return () => timers.forEach(clearTimeout);
  }, [beats, lastStep, offsetMs, paused, reduceMotion]);

  return step;
}

function IbmLogo() {
  return (
    <svg viewBox="0 0 113 45" fill="white" className="h-[10px]">
      <path d="M0 41.8671H21.9304V45H0V41.8671ZM0 39.019H21.9304V35.8861H0V39.019ZM6.26582 33.038H15.6646V29.9051H6.26582V33.038ZM6.26582 27.057H15.6646V23.9241H6.26582V27.057ZM6.26582 21.076H15.6646V17.943H6.26582V21.076ZM15.6646 11.962H6.26582V15.0949H15.6646V11.962ZM0 9.11392H21.9304V5.98101H0V9.11392ZM0 3.13291H21.9304V0H0V3.13291ZM25.0633 39.019H58.4915C59.0525 38.0506 59.4797 36.9997 59.7532 35.8861H25.0661V39.019H25.0633ZM55.874 23.9241H31.3291V27.057H58.4886C57.7994 25.8693 56.9165 24.8098 55.874 23.9241ZM31.3291 17.943V21.076H55.874C56.9136 20.1902 57.7994 19.1307 58.4886 17.943H31.3291ZM58.4915 5.98101H25.0633V9.11392H59.7503C59.4769 8.00032 59.0497 6.94937 58.4886 5.98101H58.4915ZM48.1329 0H25.0633V3.13291H56.2016C54.0741 1.18766 51.243 0 48.1329 0ZM31.3291 15.0949H40.7278V11.962H31.3291V15.0949ZM49.557 15.0949H59.6763C59.9468 14.0953 60.0949 13.0472 60.0949 11.962H49.557V15.0949ZM31.3291 33.038H40.7278V29.9051H31.3291V33.038ZM49.557 29.9051V33.038H60.0949C60.0949 31.9529 59.9468 30.9047 59.6763 29.9051H49.557ZM25.0633 45H48.1329C51.2658 45 54.0741 43.8123 56.2016 41.8671H25.0633V45ZM87.7215 45L88.8095 41.8671H86.6307L87.7187 45H87.7215ZM85.6339 39.019H89.812L90.9114 35.8861H84.5345L85.6339 39.019ZM91.9082 33.038L93.0076 29.9051H82.4298L83.5291 33.038H91.9082ZM81.4329 27.057H94.0101L95.1095 23.9241H80.3335L81.4329 27.057ZM85.8503 15.0949L84.7595 11.962H68.9212V15.0949H85.8503ZM91.6718 9.11392H112.785V5.98101H92.7627L91.6718 9.11392ZM94.8418 0L93.7538 3.13291H112.785V0H94.8418ZM62.6582 45H78.3228V41.8671H62.6582V45ZM62.6582 39.019H78.3228V35.8861H62.6582V39.019ZM68.9241 33.038H78.3228V29.9051H68.9241V33.038ZM68.9241 27.057H78.3228V23.9241H68.9241V27.057ZM106.519 11.962H90.6807L89.5899 15.0949H106.516V11.962H106.519ZM97.1203 21.076H106.519V17.943H88.6016L87.7215 20.475L86.8415 17.943H68.9241V21.076H78.3228V18.1965L79.3339 21.076H96.1092L97.1203 18.1965V21.076ZM106.519 23.9241H97.1203V27.057H106.519V23.9241ZM97.1203 33.038H106.519V29.9051H97.1203V33.038ZM97.1203 39.019H112.785V35.8861H97.1203V39.019ZM97.1203 45H112.785V41.8671H97.1203V45ZM83.7712 9.11392L82.6804 5.98101H62.6582V9.11392H83.7712ZM81.6921 3.13291L80.6013 0H62.6582V3.13291H81.6921Z" />
    </svg>
  );
}

export function WorkspaceHeader() {
  return (
    <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
      <div
        className="flex size-[28px] items-center justify-center rounded-md"
        style={{ background: "#0f62fe" }}
      >
        <IbmLogo />
      </div>
      <div className="flex items-center gap-1">
        <span className="text-[15px] font-bold text-white">IBM Research</span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          className="shrink-0 opacity-60"
        >
          <path
            d="M2.5 4L5 6.5L7.5 4"
            stroke="white"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  );
}

export function AgentLogo({ size }: { size?: number }) {
  const brand = useBrand();
  return (
    <div
      className={
        size === undefined
          ? "flex size-9 shrink-0 items-center justify-center rounded-lg"
          : "flex shrink-0 items-center justify-center rounded-lg"
      }
      style={{
        ...(size !== undefined ? { width: size, height: size } : undefined),
        background:
          "linear-gradient(135deg, #dbeafe 0%, #f3e8ff 50%, #fce7f3 100%)",
      }}
    >
      <span
        className={
          size === undefined
            ? "text-[14px] font-semibold leading-none text-[#121619]"
            : "font-semibold leading-none text-[#121619]"
        }
        style={
          size !== undefined ? { fontSize: Math.round(size * 0.36) } : undefined
        }
      >
        {brandMark(brand)}
      </span>
    </div>
  );
}

export function PersonAvatar({
  initials,
  color,
}: {
  initials: string;
  color: string;
}) {
  return (
    <div
      className="flex size-9 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold text-white"
      style={{ background: color }}
    >
      {initials}
    </div>
  );
}

export function Reveal({
  visible,
  children,
}: {
  visible: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className="transition-all duration-[250ms] ease-out"
      style={{
        opacity: visible ? 1 : 0,
        transform: visible ? "translateY(0)" : "translateY(6px)",
      }}
    >
      {children}
    </div>
  );
}

export function TypingDots({
  visible,
  keyframeName,
  avatar = <AgentLogo size={36} />,
}: {
  visible: boolean;
  keyframeName: string;
  avatar?: React.ReactNode;
}) {
  return (
    <div
      className="flex items-center gap-2 px-4 py-2 transition-all duration-[250ms]"
      style={{
        opacity: visible ? 1 : 0,
        maxHeight: visible ? 48 : 0,
        overflow: "hidden",
      }}
    >
      {avatar}
      <div className="flex gap-[3px]">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-[5px] rounded-full bg-muted-foreground/50"
            style={{
              animation: visible
                ? `${keyframeName} 1.2s ${i * 0.2}s ease-in-out infinite`
                : "none",
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function ReactionPill({
  emoji,
  count,
  visible,
}: {
  emoji: string;
  count: number;
  visible: boolean;
}) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-input bg-muted/50 px-1.5 py-0.5 text-[11px] transition-all duration-[250ms]"
      style={{
        opacity: visible ? 1 : 0,
        transform: visible ? "scale(1)" : "scale(0.8)",
      }}
    >
      <span>{emoji}</span>
      <span className="text-muted-foreground">{count}</span>
    </span>
  );
}

export function SlackComposer({
  placeholder,
  compact,
  sendIconSize = 16,
}: {
  placeholder: string;
  compact?: boolean;
  sendIconSize?: number;
}) {
  return (
    <div className="px-3 py-2">
      <div className="rounded-lg border border-input">
        <div className="px-3 py-1.5">
          <span className="text-[12px] text-placeholder">{placeholder}</span>
        </div>
        <div className="flex items-center justify-between border-t border-input px-2 py-1">
          <div className="flex items-center gap-0.5">
            {(compact ? ["B", "I"] : ["B", "I", "S"]).map((l) => (
              <div
                key={l}
                className="flex size-5 items-center justify-center rounded text-[10px] font-bold text-muted-foreground/25"
              >
                {l}
              </div>
            ))}
            {!compact && (
              <>
                <div className="mx-0.5 h-3 w-px bg-input" />
                {[0, 1].map((i) => (
                  <div
                    key={i}
                    className="size-5 rounded bg-muted-foreground/[0.05]"
                  />
                ))}
              </>
            )}
          </div>
          <div
            className="flex size-6 items-center justify-center rounded-md"
            style={{ background: SEND_GREEN }}
          >
            <svg
              width={sendIconSize}
              height={sendIconSize}
              viewBox="0 0 14 14"
              fill="none"
            >
              <path
                d="M4.156 7L9.844 4.156L7 9.844L6.344 7.656L4.156 7Z"
                fill="white"
              />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}
