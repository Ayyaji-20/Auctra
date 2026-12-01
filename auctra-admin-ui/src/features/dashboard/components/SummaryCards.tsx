import Link from "next/link";
import {
  Archive,
  Building2,
  ChevronRight,
  ClipboardList,
  Gavel,
  Inbox,
  Layers,
  SendHorizontal,
  Undo2,
} from "lucide-react";
import type { SummaryCardSource, SummaryCardView } from "@/features/dashboard/lib/view";
import { cn } from "cn";

const CARD_ICONS: Record<SummaryCardSource, typeof Inbox> = {
  toReview: ClipboardList,
  needsCorrection: Inbox,
  awaitingApproval: Layers,
  published: Layers,
  readyToPublish: SendHorizontal,
  unpublished: Undo2,
  archived: Archive,
  catalogueProperties: Building2,
  catalogueAuctions: Gavel,
};

type SummaryCardsProps = {
  cards: SummaryCardView[];
};

/** Three top dashboard cards for steward vs approval queues. */
export function SummaryCards({ cards }: SummaryCardsProps) {
  return (
    <ul
      className={cn(
        "grid gap-3",
        cards.length >= 4
          ? "sm:grid-cols-2 xl:grid-cols-4"
          : cards.length > 2
            ? "md:grid-cols-3"
            : "md:grid-cols-2",
      )}
    >
      {cards.map((card) => {
        const Icon = CARD_ICONS[card.source];
        const body = (
          <div
            data-source={card.source}
            className="flex h-full items-start gap-3 rounded-xl border border-border bg-card px-4 py-4"
          >
            <Icon className="mt-1 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="text-3xl font-semibold tracking-tight text-foreground">
                {card.value}
              </p>
              <p className="mt-1 text-sm font-medium text-foreground">
                {card.label}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">{card.detail}</p>
            </div>
            {card.href ? (
              <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" />
            ) : null}
          </div>
        );
        return (
          <li key={card.source}>
            {card.href ? (
              <Link
                href={card.href}
                className={cn(
                  "block rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                )}
              >
                {body}
              </Link>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ul>
  );
}
