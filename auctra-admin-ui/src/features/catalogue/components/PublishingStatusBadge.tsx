import type { PublishingStatus } from "@/lib/api/types/catalogue";

const LABEL: Record<PublishingStatus, string> = {
  PUBLISHED: "Published",
  READY: "Ready to publish",
  UNPUBLISHED: "Unpublished",
  ARCHIVED: "Archived",
};

const COLOR: Record<PublishingStatus, string> = {
  PUBLISHED: "bg-success-50 text-success-700",
  READY: "bg-warning-50 text-warning-700",
  UNPUBLISHED: "bg-error-50 text-error-700",
  ARCHIVED: "bg-ink-100 text-ink-700",
};

/** Status used on the publishing desk. */
export function PublishingStatusBadge({
  status,
}: {
  status: PublishingStatus;
}) {
  return (
    <span
      className={`inline-flex shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${COLOR[status]}`}
    >
      {LABEL[status]}
    </span>
  );
}
