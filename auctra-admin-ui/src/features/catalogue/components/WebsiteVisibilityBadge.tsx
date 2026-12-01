import type { WebsiteVisibility } from "@/lib/api/resources/catalogue-workflow";

export function WebsiteVisibilityBadge({
  visibility,
}: {
  visibility?: WebsiteVisibility;
}) {
  if (!visibility) {
    return <span className="text-xs text-muted-foreground">Unavailable</span>;
  }
  const visible = visibility === "VISIBLE";
  return (
    <span
      className={
        "inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium " +
        (visible
          ? "bg-success-50 text-success-700"
          : "bg-ink-100 text-ink-600")
      }
    >
      {visible ? "Visible" : "Hidden"}
    </span>
  );
}
