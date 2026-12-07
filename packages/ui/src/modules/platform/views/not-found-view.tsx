import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

import { useStore } from "../../../store.js";

export function NotFoundView() {
  const setView = useStore((s) => s.setView);
  return (
    <EmptyState
      variant="page"
      title="Page not found"
      action={
        <Button className="mt-1" onClick={() => setView("home")}>
          Go to Home
        </Button>
      }
    >
      This address does not match any page.
    </EmptyState>
  );
}
