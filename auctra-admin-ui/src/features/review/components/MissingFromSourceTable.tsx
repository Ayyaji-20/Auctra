"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { EmptyState } from "@/components/shared/EmptyState";
import type { SourceListingSummary } from "@/lib/api/resources/source-listings";
import { formatUpdatedAt } from "@/features/catalogue/lib/format";
import { withReturnTo } from "@/lib/navigation/return-to";

type MissingFromSourceTableProps = {
  items: SourceListingSummary[];
  returnTo: string;
};

/** Stale source listings — not seen in the latest full inventory crawl. */
export function MissingFromSourceTable({
  items,
  returnTo,
}: MissingFromSourceTableProps) {
  const router = useRouter();

  if (items.length === 0) {
    return (
      <EmptyState
        title="Nothing missing from source"
        description="Listings appear here when a full inventory crawl no longer sees them on the source site."
      />
    );
  }

  return (
    <>
      <ul className="grid gap-3 md:hidden">
        {items.map((item) => (
          <li key={item.sourceListingId}>
            <Link
              href={withReturnTo(
                `/admin/properties/${item.property.publicId}`,
                returnTo,
              )}
              className="block rounded-xl border border-border bg-card px-4 py-3 hover:border-primary/50 transition-colors"
            >
              <p className="text-sm font-semibold">
                {item.property.title ?? item.property.addressLine}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {item.sourceCode}
                {item.property.city ? ` · ${item.property.city}` : ""}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Last seen {formatUpdatedAt(item.lastSeenAt)}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto rounded-xl border border-border bg-card md:block">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-b border-border text-xs tracking-wide text-muted-foreground uppercase">
            <tr>
              <th className="px-4 py-3 font-medium">Property</th>
              <th className="px-4 py-3 font-medium">Source</th>
              <th className="px-4 py-3 font-medium">City</th>
              <th className="px-4 py-3 font-medium">Last seen</th>
              <th className="px-4 py-3 font-medium">Record</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {items.map((item) => {
              const href = withReturnTo(
                `/admin/properties/${item.property.publicId}`,
                returnTo,
              );
              return (
                <tr
                  key={item.sourceListingId}
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest("a, button, input, textarea, select, [data-prevent-row-click]")) {
                      return;
                    }
                    const selection = window.getSelection();
                    if (selection && selection.toString().trim().length > 0) {
                      return;
                    }
                    if (e.metaKey || e.ctrlKey) {
                      window.open(href, "_blank");
                    } else {
                      router.push(href);
                    }
                  }}
                  className="group cursor-pointer hover:bg-muted/40 transition-colors"
                >
                  <td className="px-4 py-3 align-top">
                    <Link
                      href={href}
                      className="font-medium text-foreground hover:underline group-hover:text-primary transition-colors"
                    >
                      {item.property.title ?? item.property.addressLine}
                    </Link>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {item.property.addressLine}
                  </p>
                </td>
                <td className="px-4 py-3 align-top">{item.sourceCode}</td>
                <td className="px-4 py-3 align-top">
                  {item.property.city}
                  {item.property.stateCode
                    ? `, ${item.property.stateCode}`
                    : ""}
                </td>
                <td className="px-4 py-3 align-top text-muted-foreground">
                  {formatUpdatedAt(item.lastSeenAt)}
                </td>
                <td className="px-4 py-3 align-top text-muted-foreground">
                  {item.sourceRecordId ?? "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
        </table>
      </div>
    </>
  );
}
