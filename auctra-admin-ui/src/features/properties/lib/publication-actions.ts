import type { PublishingStatus, WebsiteState } from "@/lib/api/types/catalogue";

/** Which publication actions apply. `publishingStatus` wins; older records only have `websiteState`. */
export function publicationActions(
  publishingStatus: PublishingStatus | undefined,
  websiteState: WebsiteState,
) {
  if (publishingStatus) {
    return {
      canPublish: publishingStatus === "READY",
      canRepublish: publishingStatus === "UNPUBLISHED",
      canUnpublish: publishingStatus === "PUBLISHED",
      canArchive:
        publishingStatus === "PUBLISHED" ||
        publishingStatus === "READY" ||
        publishingStatus === "UNPUBLISHED",
    };
  }
  return {
    canPublish: websiteState === "NOT_PUBLISHED",
    canRepublish: false,
    canUnpublish: websiteState === "PUBLISHED",
    canArchive: websiteState !== "REMOVED",
  };
}
