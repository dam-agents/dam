import { EventSchedule, Help, Launch, Security } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { getBrand } from "@/brand";
import { SlackColorIcon } from "@/components/brand-icons";
import { useModalLabelId } from "@/components/modal";
import { externalLinkProps } from "@/lib/external-link";
import { cn } from "@/lib/utils";

import { routeToPath } from "../../platform/lib/routes.js";
import { CURVE_BENDER_RESTRICTIONS_URL } from "../../providers/components/curve-bender-restriction.js";
import type { WelcomeStep } from "../lib/welcome-steps.js";

const PRODUCT_FEATURES = [
  {
    title: "Agents in Slack DMs and team channels",
    text: "Slack agents watch channels, answer questions, triage issues, schedule meetings, and organize team knowledge.",
    chip: "border border-border bg-card",
    icon: <SlackColorIcon width={20} height={20} aria-hidden />,
  },
  {
    title: "Safe, secure, private",
    text: "Each agent remembers and maintains separate files, skills, and tools. Your credentials stay private.",
    chip: "bg-[#de9950] text-white",
    icon: <Security size={20} aria-hidden />,
  },
  {
    title: "Works on a schedule",
    text: "Automate daily or weekly tasks that will run with your laptop closed.",
    chip: "bg-[#5b76d2] text-white",
    icon: <EventSchedule size={20} aria-hidden />,
  },
];

/**
 * UNIT_BOUNDARY_DESCRIPTION: what one step of the welcome says, in the words of
 * the design, named by the install's brand. Its links open in a new tab, so the
 * welcome stays where the person left it.
 */
export function WelcomeStepContent({ step }: { step: WelcomeStep }) {
  const brand = getBrand();
  switch (step) {
    case "product":
      return (
        <>
          <StepHeader title="Build AI teammates without code!">
            Talk to {brand.name} in natural language to create custom AI agents
            that learn how you work.
          </StepHeader>
          {PRODUCT_FEATURES.map((feature) => (
            <div key={feature.title} className="flex items-start gap-3.5">
              <span
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-[10px]",
                  feature.chip,
                )}
              >
                {feature.icon}
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-[15px] font-semibold text-foreground">
                  {feature.title}
                </p>
                <p className="text-[14px] text-muted-foreground">
                  {feature.text}
                </p>
              </div>
            </div>
          ))}
        </>
      );
    case "curveBender":
      return (
        <>
          <StepHeader
            title={`${brand.name} is free to use with IBM-hosted open-source models in CurveBender`}
          >
            No bill for you or your manager, no token limits, and no API key
            needed. Change providers in{" "}
            <a
              href={routeToPath({ view: "settings", settingsTab: "providers" })}
              {...externalLinkProps}
              className="text-accent underline underline-offset-2"
            >
              Settings
            </a>
            .
          </StepHeader>
          <a
            href={CURVE_BENDER_RESTRICTIONS_URL}
            {...externalLinkProps}
            className="flex items-center gap-3 rounded-lg border border-border bg-card py-2.5 pl-3 pr-3.5 hover:bg-muted"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border text-accent">
              <Help size={16} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 text-[15px] font-semibold text-foreground">
              What can’t I use CurveBender models for?
            </span>
            <Launch size={16} aria-hidden className="shrink-0 text-accent" />
          </a>
        </>
      );
    case "assistant":
      return (
        <StepHeader title="Let’s set up your first AI teammate">
          {brand.assistantName} is your personal assistant. It learns your role,
          your projects, and what matters in your daily work so it can pick up
          tasks you hand off.
        </StepHeader>
      );
  }
}

function StepHeader({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const labelId = useModalLabelId();
  return (
    <div className="flex flex-col gap-2 pb-2.5">
      <h2
        id={labelId}
        className="text-[26px] font-semibold leading-[1.45] text-foreground"
      >
        {title}
      </h2>
      <p className="text-[15px] text-muted-foreground">{children}</p>
    </div>
  );
}
