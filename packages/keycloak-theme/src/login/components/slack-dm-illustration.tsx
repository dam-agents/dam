import { useEffect, useRef } from "react";

import {
  AgentLogo,
  BrandProvider,
  PersonAvatar,
  ReactionPill,
  Reveal,
  SLACK_ACTIVE,
  SLACK_AUBERGINE,
  SlackComposer,
  THREAD_BLUE,
  TypingDots,
  useAnimationStep,
  useBrand,
  useInView,
  useReducedMotion,
  WorkspaceHeader,
} from "./illustration-kit.js";

const BEATS = [0, 1600, 3200, 5200, 7000] as const;

const USER_COLOR = "#ee5396";

function DmSidebar() {
  const brand = useBrand();
  return (
    <div
      className="hidden w-[200px] shrink-0 flex-col md:flex"
      style={{ background: SLACK_AUBERGINE }}
    >
      <WorkspaceHeader />

      <div className="px-3 py-3">
        <p className="mb-1.5 px-2 text-[12px] font-medium text-white/50">
          Direct messages
        </p>
        <div
          className="flex items-center gap-1.5 rounded-md px-2 py-[3px] text-[13px] font-medium text-white"
          style={{ background: SLACK_ACTIVE }}
        >
          <AgentLogo size={20} />
          <span className="truncate">{brand}</span>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 rounded-md px-2 py-[3px] text-[13px] text-white/70">
          <div
            className="flex size-5 items-center justify-center rounded text-[9px] font-bold text-white"
            style={{ background: "#42be65" }}
          >
            SM
          </div>
          <span className="truncate">Sofia Martinez</span>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 rounded-md px-2 py-[3px] text-[13px] text-white/70">
          <div
            className="flex size-5 items-center justify-center rounded text-[9px] font-bold text-white"
            style={{ background: "#a56eff" }}
          >
            SD
          </div>
          <span className="truncate">Sasha Dubois</span>
        </div>
      </div>
    </div>
  );
}

function DmPane({ step }: { step: number }) {
  const brand = useBrand();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }, [step]);

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background">
      {}
      <div className="flex items-center gap-2.5 border-b border-input px-4 py-2.5">
        <AgentLogo size={28} />
        <div>
          <span className="text-[15px] font-bold text-foreground">{brand}</span>
          <span className="relative -top-px ml-1.5 rounded bg-muted px-1 py-px text-[10px] font-semibold text-muted-foreground">
            APP
          </span>
        </div>
      </div>

      {}
      <div ref={scrollRef} className="flex-1 overflow-y-auto py-2">
        {}
        <Reveal visible={step >= 0}>
          <div className="flex gap-2 px-4 py-1.5">
            <PersonAvatar initials="JJ" color={USER_COLOR} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[14px] font-bold text-foreground">
                  Jordan Jacobs
                </span>
                <span className="text-[11px] text-muted-foreground/60">
                  3:22 PM
                </span>
              </div>
              <p className="mt-0.5 text-[14px] leading-snug text-foreground">
                Create a schedule to update the product notes from{" "}
                <span
                  className="rounded-sm px-0.5 font-medium"
                  style={{
                    color: THREAD_BLUE,
                    background: "rgba(18,100,163,0.1)",
                  }}
                >
                  #user-feedback
                </span>{" "}
                every Friday at 8 PM.
              </p>
            </div>
          </div>
        </Reveal>

        {}
        <TypingDots visible={step === 1} keyframeName="dmDots" />

        {}
        <Reveal visible={step >= 2}>
          <div className="flex gap-2 px-4 py-1.5">
            <AgentLogo size={36} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[14px] font-bold text-foreground">
                  {brand}
                </span>
                <span className="relative -top-px rounded bg-muted px-1 py-px text-[10px] font-semibold text-muted-foreground">
                  APP
                </span>
                <span className="text-[11px] text-muted-foreground/60">
                  3:22 PM
                </span>
              </div>
              <p className="mt-0.5 text-[14px] leading-snug text-foreground">
                Done. I'll scan{" "}
                <span
                  className="rounded-sm px-0.5 font-medium"
                  style={{
                    color: THREAD_BLUE,
                    background: "rgba(18,100,163,0.1)",
                  }}
                >
                  #user-feedback
                </span>{" "}
                every Friday at 8 PM ET and update the product notes with new
                themes and issues.
              </p>

              {}
              <Reveal visible={step >= 3}>
                <div className="mt-2 overflow-hidden rounded-lg border border-input">
                  <div className="border-l-[3px] border-l-green-500 bg-muted/30 p-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] text-green-600">✓</span>
                      <span className="text-[12px] font-semibold text-muted-foreground">
                        Schedule created
                      </span>
                    </div>
                    <p className="mt-1 text-[13px] font-semibold leading-snug text-foreground">
                      Update product notes
                    </p>
                    <p className="mt-0.5 text-[12px] text-muted-foreground">
                      Every Friday · 8:00 PM ET · from #user-feedback
                    </p>
                    <div className="mt-1.5 border-t border-input pt-1.5">
                      <span
                        className="text-[12px] font-medium"
                        style={{ color: THREAD_BLUE }}
                      >
                        View schedule →
                      </span>
                    </div>
                  </div>
                </div>
              </Reveal>

              {}
              <div className="mt-1.5">
                <ReactionPill emoji="✅" count={1} visible={step >= 4} />
              </div>

              <p className="mt-1 text-[11px] text-muted-foreground/50">
                Powered by {brand}
              </p>
            </div>
          </div>
        </Reveal>
      </div>

      {}
      <SlackComposer
        placeholder={`Message ${brand}`}
        compact
        sendIconSize={12}
      />
    </div>
  );
}

export function SlackDmIllustration({
  brand,
  still = false,
}: {
  brand: string;
  still?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();
  const inView = useInView(containerRef);
  const step = useAnimationStep(BEATS, 300, !inView, reduceMotion || still);

  return (
    <BrandProvider value={brand}>
      <div
        ref={containerRef}
        className="h-full w-full"
        role="img"
        aria-label={`Illustration: a user asks their ${brand} agent to create a recurring schedule in Slack DMs.`}
      >
        <div
          aria-hidden="true"
          className="overflow-hidden rounded-xl shadow-[0_8px_40px_rgba(0,0,0,0.12),0_2px_8px_rgba(0,0,0,0.06)]"
          style={{ fontFamily: "'IBM Plex Sans', sans-serif" }}
        >
          <div className="flex h-[520px]">
            <DmSidebar />
            <DmPane step={step} />
          </div>
        </div>
      </div>
    </BrandProvider>
  );
}
