import type { PublishingDesk } from "@/lib/api/types/catalogue";

export const PUBLISHER_DESK_TABS: Array<{ key: PublishingDesk; label: string }> = [
  { key: "all", label: "All" },
  { key: "published", label: "Published" },
  { key: "ready", label: "Ready to publish" },
  { key: "unpublished", label: "Unpublished" },
  { key: "archived", label: "Archived" },
];

export function asPublisherDesk(value: string): PublishingDesk {
  return PUBLISHER_DESK_TABS.some((tab) => tab.key === value)
    ? (value as PublishingDesk)
    : "all";
}

/** Properties list for a publish-only user. `all` omits the query. */
export function publisherPropertiesHref(desk: PublishingDesk, cursor = "") {
  const params = new URLSearchParams();
  if (desk !== "all") {
    params.set("desk", desk);
  }
  if (cursor) {
    params.set("cursor", cursor);
  }
  const query = params.toString();
  return query ? `/admin/properties?${query}` : "/admin/properties";
}
