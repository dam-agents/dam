import { Close } from "@carbon/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface Props {
  items: readonly { key: string; text: string; invalid?: boolean }[];
  onRemove: (index: number) => void;
  typed: string;
  onType: (text: string) => void;
  onAdd: () => void;
  addsEmpty?: boolean;
  label: string;
  placeholder: string;
  invalid: boolean;
  testId: string;
}

// UNIT_BOUNDARY_DESCRIPTION: a list the owner types one item at a time: each item with a button that removes it, then a field whose Enter or Add puts its text in the list. Where it adds empty, Add in an empty field puts the empty text in the list; Enter there adds nothing. An item marked invalid is shown so.
export function TypedList({
  items,
  onRemove,
  typed,
  onType,
  onAdd,
  addsEmpty = false,
  label,
  placeholder,
  invalid,
  testId,
}: Props) {
  return (
    <div className="flex flex-1 flex-col gap-2">
      {items.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" data-testid={`${testId}-items`}>
          {items.map(({ key, text, invalid: wrong }, i) => (
            <li
              key={key}
              aria-invalid={wrong}
              className={cn(
                "inline-flex max-w-full items-center gap-1 rounded-md bg-muted py-0.5 pl-2 pr-1 font-mono text-xs",
                wrong && "text-destructive ring-1 ring-destructive",
              )}
            >
              <span className="min-w-0 break-all">{text}</span>
              <button
                type="button"
                aria-label={`Remove ${text}`}
                className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onRemove(i)}
              >
                <Close size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          size="sm"
          variant={invalid ? "invalid" : "monospace"}
          aria-label={label}
          placeholder={placeholder}
          aria-invalid={invalid}
          data-testid={testId}
          value={typed}
          onChange={(event) => onType(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (typed !== "") onAdd();
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid={`${testId}-add`}
          disabled={typed === "" && !addsEmpty}
          onClick={onAdd}
        >
          Add
        </Button>
      </div>
    </div>
  );
}
