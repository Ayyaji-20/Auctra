import type { Metadata } from "next";
import { AuctionDetailOverview } from "@/features/auctions/components/AuctionDetailOverview";
import { CatalogueUnauthorized } from "@/features/catalogue/components/CatalogueUnauthorized";
import { failedPage } from "@/components/shared/failed-page";
import { loadResult } from "@/lib/api/load-result";
import { getCatalogueAuction } from "@/features/catalogue/api/auctions";
import { getCatalogueProperty } from "@/features/catalogue/api/properties";
import { getSessionProfile } from "@/lib/api/server-session";
import { resolveReturnTo } from "@/lib/navigation/return-to";
import { catalogueWorkflowNavigation } from "@/features/catalogue/lib/workflow-navigation";
import {
  canAccessCatalogue,
  canPublishProperties,
} from "@/lib/auth/permissions";

export const metadata: Metadata = {
  title: "Auction",
};

type AuctionDetailPageProps = {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Read-only auction detail for steward-approved catalogue records. */
export default async function AuctionDetailPage({
  params,
  searchParams,
}: AuctionDetailPageProps) {
  const { publicId } = await params;
  const query = await searchParams;
  const session = await getSessionProfile();
  if (
    !canAccessCatalogue(session?.groupCodes ?? [], session?.permissions ?? [])
  ) {
    return <CatalogueUnauthorized />;
  }

  const result = await loadResult(
    () => getCatalogueAuction(publicId),
    "Unable to load this auction.",
  );

  if (!result.ok) return failedPage(result, { notFoundOn404: true });

  const propertyResult = await loadResult(
    () => getCatalogueProperty(result.data.propertyPublicId),
    "Unable to load linked property.",
  );
  const propertyCoverUrl = propertyResult.ok
    ? (propertyResult.data.images.find((image) => image.url)?.url ?? null)
    : null;

  const backHref = resolveReturnTo(
    typeof query.returnTo === "string" ? query.returnTo : undefined,
    "/admin/auctions",
  );

  const queueNav =
    query.returnTo && typeof query.returnTo === "string"
      ? await catalogueWorkflowNavigation("auctions", publicId, backHref)
      : null;

  return (
    <AuctionDetailOverview
      auction={result.data}
      property={propertyResult.ok ? propertyResult.data : null}
      canPublish={canPublishProperties(session?.permissions ?? [])}
      propertyCoverUrl={propertyCoverUrl}
      documents={propertyResult.ok ? propertyResult.data.documents : []}
      backHref={backHref}
      queueNav={queueNav}
    />
  );
}
