import { Launch } from "@carbon/icons-react";
import type { ReactNode } from "react";

import { getBrand } from "@/brand";
import { useModalLabelId } from "@/components/modal";
import { externalLinkProps } from "@/lib/external-link";

import { routeToPath } from "../../platform/lib/routes.js";
import { CURVE_BENDER_RESTRICTIONS_URL } from "../../providers/components/curve-bender-restriction.js";
import type { WelcomeStep } from "../lib/welcome-steps.js";

const PRODUCT_FEATURES = [
  {
    title: "Agents in Slack DMs and team channels",
    text: "Slack agents watch channels, answer questions, triage issues, schedule meetings, and organize team knowledge.",
  },
  {
    title: "Safe, secure, private",
    text: "Each agent remembers and maintains separate files, skills, and tools. Your credentials stay private.",
  },
  {
    title: "Works on a schedule",
    text: "Automate daily or weekly tasks that will run with your laptop closed.",
  },
] as const;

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
            <div key={feature.title} className="flex flex-col gap-0.5">
              <p className="text-sm font-semibold text-foreground">
                {feature.title}
              </p>
              <p className="text-sm text-muted-foreground">{feature.text}</p>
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
            className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-sm font-semibold text-foreground hover:bg-muted"
          >
            <span className="flex-1">
              What can’t I use CurveBender models for?
            </span>
            <Launch size={16} aria-hidden />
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
    <div className="flex flex-col gap-2">
      <h2 id={labelId} className="text-xl font-semibold text-foreground">
        {title}
      </h2>
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
