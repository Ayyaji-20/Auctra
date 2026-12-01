"use client";

import { greetingForHour } from "@/features/dashboard/lib/view";
import {
  canApproveCandidates,
  isPublishOnly,
  canReviewCandidates,
} from "@/lib/auth/permissions";
import { useSessionProfile } from "@/components/layout/SessionProfileProvider";

/** Greeting uses the signed-in operator's name (not an API metric). */
export function DashboardGreeting() {
  const profile = useSessionProfile();
  const permissions = profile?.permissions ?? [];
  const name = profile?.displayName.trim() || "there";
  const greeting = greetingForHour(new Date().getHours());
  const canReview = canReviewCandidates(permissions);
  const canApprove = canApproveCandidates(permissions);
  const approveOnly = canApprove && !canReview;
  const publishOnly = isPublishOnly(permissions);
  const subtitle = approveOnly
    ? "Cases waiting for your group appear here after a steward sends them for approval."
    : publishOnly
      ? "Approved drafts wait here until you publish them. Unpublish returns a live listing to draft. Archive retires it."
      : "Scraped listings wait here until a steward checks them against the notice. Nothing goes live without you.";

  return (
    <header>
      <h2
        className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl"
        suppressHydrationWarning
      >
        {greeting}, {name}
      </h2>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
        {subtitle}
      </p>
    </header>
  );
}
