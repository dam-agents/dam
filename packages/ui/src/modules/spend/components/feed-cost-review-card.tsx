import type { CostReviewOffer } from "api-server-api";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { AgentView } from "../../../types.js";
import { AgentAvatar } from "../../agents/components/avatar/agent-avatar.js";
import { FeedNoticeCard } from "../../home/components/feed-notice-card.js";
import type { CostReviewOffers } from "../hooks/use-cost-review-offers.js";
import {
  costReviewHeadline,
  OFFER_FOOTER,
  offerSpendLine,
} from "../lib/cost-review-copy.js";

function CostReviewAgentRow({
  offer,
  name,
  avatar,
  starting,
  reviewDisabled,
  dismissDisabled,
  onReview,
  onDismiss,
}: {
  offer: CostReviewOffer;
  name: string;
  avatar: string | null | undefined;
  starting: boolean;
  reviewDisabled: boolean;
  dismissDisabled: boolean;
  onReview: () => void;
  onDismiss: () => void;
}) {
  return (
    <li className="flex items-center gap-2" data-testid="cost-review-agent">
      <AgentAvatar name={name} avatar={avatar} size={20} />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-sm">
        <span className="max-w-full truncate text-foreground">{name}</span>
        <span className="whitespace-nowrap text-muted-foreground">
          {offerSpendLine(offer)}
        </span>
      </div>
      {starting ? (
        <span className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
          <Spinner size={14} />
          Opening the review…
        </span>
      ) : (
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="link"
            size="inline"
            disabled={dismissDisabled}
            onClick={onDismiss}
            className="text-sm"
          >
            Later
          </Button>
          <Button size="sm" disabled={reviewDisabled} onClick={onReview}>
            Find savings
          </Button>
        </div>
      )}
    </li>
  );
}

interface Props {
  view: CostReviewOffers;
  agentOf: (agentId: string) => AgentView | undefined;
}

export function FeedCostReviewCard({ view, agentOf }: Props) {
  const nameOf = (agentId: string) => agentOf(agentId)?.name ?? agentId;
  const { offers } = view;
  return (
    <FeedNoticeCard
      testId="feed-cost-review-card"
      warning={false}
      meta={<span className="truncate">Cost review</span>}
      headline={costReviewHeadline(offers, nameOf)}
      dismiss={
        view.startingAgentId !== null || view.dismissing
          ? null
          : {
              title: "Asks again later for every agent here.",
              onDismiss: () => view.dismiss(offers.map((o) => o.agentId)),
            }
      }
      footerStart={OFFER_FOOTER}
      footerEnd={null}
    >
      <p className="mt-2 text-sm text-muted-foreground">
        Spend in the past week. The agent checks its recent runs and suggests
        what to change. It takes one chat session, and nothing changes unless
        you agree.
      </p>
      {offers.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5 rounded-md border border-border/50 bg-muted/40 px-2.5 py-1.5">
          {offers.map((offer) => {
            const agent = agentOf(offer.agentId);
            return (
              <CostReviewAgentRow
                key={offer.agentId}
                offer={offer}
                name={nameOf(offer.agentId)}
                avatar={agent?.avatar}
                starting={view.startingAgentId === offer.agentId}
                reviewDisabled={
                  view.dismissing || view.startingAgentId !== null
                }
                dismissDisabled={view.dismissing}
                onReview={() => view.review(offer.agentId)}
                onDismiss={() => view.dismiss([offer.agentId])}
              />
            );
          })}
        </ul>
      )}
    </FeedNoticeCard>
  );
}
