import { Close } from "@carbon/icons-react";
import { useRef, useState } from "react";

import { Modal } from "@/components/modal";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import { useMarkWelcomed } from "../api/mark-welcomed.js";
import { useAssistantWelcome } from "../hooks/use-assistant-welcome.js";
import { type WelcomeStep, welcomeSteps } from "../lib/welcome-steps.js";
import { WelcomeStepContent } from "./welcome-step-content.js";

const BAND_ART: Record<WelcomeStep, { src: string; height: number }> = {
  product: { src: "/welcome/welcome-product.svg", height: 166 },
  curveBender: { src: "/welcome/welcome-curve-bender.svg", height: 316 },
  assistant: { src: "/welcome/welcome-assistant.svg", height: 316 },
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: The welcome a new person meets over their
 * assistant's chat on the first landing: what the product is, that it is free
 * with the shared CurveBender, and that the assistant is the next step. It draws
 * nothing until it knows whether it has the CurveBender step, so the count of
 * steps never jumps. X, Esc and the last step's button close it and record it as
 * seen; a click outside does nothing, so a one-time message does not close by
 * accident.
 */
export function AssistantWelcome({ agentId }: { agentId: string }) {
  const { ready, withCurveBender } = useAssistantWelcome(agentId);
  if (!ready) return null;
  return <WelcomeModal steps={welcomeSteps(withCurveBender)} />;
}

function WelcomeModal({ steps }: { steps: WelcomeStep[] }) {
  const [at, setAt] = useState(0);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const markWelcomed = useMarkWelcomed();
  const index = Math.min(at, steps.length - 1);
  const step = steps[index]!;
  const last = index === steps.length - 1;

  const handleClose = () => {
    markWelcomed.mutate();
    useStore.getState().closeAssistantWelcome();
  };
  const handleBack = () => {
    setAt(index - 1);
    // UNIT_BOUNDARY_DESCRIPTION: the first step has no Back button, so the keyboard moves to the step's main button rather than to the page behind the modal.
    if (index === 1) primaryRef.current?.focus();
  };

  return (
    <Modal
      size="md"
      heightClass="h-[681px]"
      dismissOnBackdrop={false}
      onClose={handleClose}
    >
      <WelcomeBand step={step} onClose={handleClose} />
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 pt-6 leading-[1.45] md:px-8">
        <p className="text-[13px] font-medium text-muted-foreground">
          {index + 1} of {steps.length}
        </p>
        <WelcomeStepContent step={step} />
      </div>
      <div className="flex shrink-0 items-center gap-2 px-5 pb-6 pt-2.5 md:px-8">
        <StepDots count={steps.length} index={index} />
        {index > 0 && (
          <Button type="button" variant="outline" onClick={handleBack}>
            Back
          </Button>
        )}
        <Button
          ref={primaryRef}
          type="button"
          onClick={last ? handleClose : () => setAt(index + 1)}
        >
          {last ? "Let’s go!" : "Next"}
        </Button>
      </div>
    </Modal>
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the step's art, which stays light in both themes and keeps its proportions as a phone narrows the panel. The close button sits on it, so its ink is fixed dark rather than the theme's. */
function WelcomeBand({
  step,
  onClose,
}: {
  step: WelcomeStep;
  onClose: () => void;
}) {
  const art = BAND_ART[step];
  return (
    <div
      data-testid="assistant-welcome"
      className="relative shrink-0 bg-[#fafaf9]"
    >
      <img
        src={art.src}
        alt=""
        width={560}
        height={art.height}
        className="block h-auto w-full"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onClose}
        aria-label="Close"
        tooltip="Close"
        data-dialog-close
        className="absolute right-3 top-3 text-[#121619] hover:bg-black/5 hover:text-[#121619]"
      >
        <Close size={20} />
      </Button>
    </div>
  );
}

function StepDots({ count, index }: { count: number; index: number }) {
  return (
    <div aria-hidden className="flex flex-1 items-center gap-1.5">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className={cn(
            "h-2 rounded-[4px]",
            i === index ? "w-[22px] bg-foreground" : "w-2 bg-border",
          )}
        />
      ))}
    </div>
  );
}
