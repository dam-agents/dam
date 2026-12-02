import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";

export interface BindModeCopy {
  heading: string;
  chat: { label: string; description: string };
  postOnly: { label: string; description: string };
}

interface Props {
  copy: BindModeCopy;
  postOnly: boolean;
  onChange: (postOnly: boolean) => void;
  disabled: boolean;
}

const CHAT = "chat";
const POST = "post";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the choice of how a picked agent takes part in the conversation it is being connected to: people there can talk to it, or it only posts there. The choice sits above the connect button because it decides what that button agrees to: what the bind page says about sharing and the Terms of Use is true only for an agent people can talk to.
 */
export function BindModeChoice({ copy, postOnly, onChange, disabled }: Props) {
  return (
    <div className="mb-4" data-testid="bind-mode-choice">
      <span className="mb-2 block text-xs font-medium tracking-[1.65px] text-muted-foreground uppercase">
        {copy.heading}
      </span>
      <RadioGroup
        aria-label={copy.heading}
        className="grid grid-cols-2 gap-3"
        value={postOnly ? POST : CHAT}
        disabled={disabled}
        onValueChange={(next) => onChange(next === POST)}
      >
        <RadioGroupCard
          value={CHAT}
          label={copy.chat.label}
          description={copy.chat.description}
          testId="bind-mode-chat"
          className={postOnly ? undefined : "border-primary"}
        />
        <RadioGroupCard
          value={POST}
          label={copy.postOnly.label}
          description={copy.postOnly.description}
          testId="bind-mode-post-only"
          className={postOnly ? "border-primary" : undefined}
        />
      </RadioGroup>
    </div>
  );
}
