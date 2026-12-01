import Link from "next/link";
import { Building2, ChevronRight, Clipboard, ClipboardList, Gavel, Inbox } from "lucide-react";

export type MobileQueueCard = {
  href: string;
  value: string;
  label: string;
  icon: "review" | "intervention" | "leads" | "properties" | "auctions";
};

const ICONS = {
  review: ClipboardList,
  intervention: Inbox,
  leads: Clipboard,
  properties: Building2,
  auctions: Gavel,
};

type MobileQueueCardsProps = {
  cards: MobileQueueCard[];
};

/** Stacked queue shortcuts for the mobile dashboard (mock 08). */
export function MobileQueueCards({ cards }: MobileQueueCardsProps) {
  return (
    <ul className="grid gap-3 md:hidden">
      {cards.map((card) => {
        const Icon = ICONS[card.icon];
        return (
          <li key={card.href}>
            <Link
              href={card.href}
              className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="text-lg font-semibold tabular-nums">
                  {card.value}
                </p>
                <p className="text-sm text-muted-foreground">{card.label}</p>
              </div>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
