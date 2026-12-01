import type { Metadata } from "next";
import { CatalogueUnauthorized } from "@/features/catalogue/components/CatalogueUnauthorized";
import { PropertyDetailOverview } from "@/features/properties/components/PropertyDetailOverview";
import { failedPage } from "@/components/shared/failed-page";
import { loadResult } from "@/lib/api/load-result";
import { getCatalogueProperty } from "@/features/catalogue/api/properties";
import { getOperationsReferenceData } from "@/lib/api/resources/reference-data";
import { getSessionProfile } from "@/lib/api/server-session";
import {
  asPublisherDesk,
  publisherPropertiesHref,
} from "@/features/catalogue/lib/publisher-desk";
import { resolveReturnTo } from "@/lib/navigation/return-to";
import { catalogueWorkflowNavigation } from "@/features/catalogue/lib/workflow-navigation";
import {
  canAccessCatalogue,
  canPublishProperties,
  isPublishOnly,
} from "@/lib/auth/permissions";

export const metadata: Metadata = {
  title: "Property",
};

type PropertyDetailPageProps = {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Read-only property detail for steward-approved catalogue records. */
export default async function PropertyDetailPage({
  params,
  searchParams,
}: PropertyDetailPageProps) {
  const { publicId } = await params;
  const query = await searchParams;
  const session = await getSessionProfile();
  const permissions = session?.permissions ?? [];
  const hasCatalogue = canAccessCatalogue(
    session?.groupCodes ?? [],
    permissions,
  );
  const canPublish = canPublishProperties(permissions);
  if (!hasCatalogue && !canPublish) {
    return <CatalogueUnauthorized />;
  }

  const [result, referenceResult] = await Promise.all([
    loadResult(
      () => getCatalogueProperty(publicId),
      "Unable to load this property.",
    ),
    canPublish
      ? loadResult(
          () => getOperationsReferenceData(),
          "Unable to load reference data.",
        )
      : Promise.resolve(null),
  ]);

  if (!result.ok) return failedPage(result, { notFoundOn404: true });

  const deskValue = typeof query.desk === "string" ? query.desk.trim() : "";
  const fallbackHref =
    (!hasCatalogue || isPublishOnly(permissions)) && canPublish && deskValue
      ? publisherPropertiesHref(asPublisherDesk(deskValue))
      : "/admin/properties";
  const backHref = resolveReturnTo(
    typeof query.returnTo === "string" ? query.returnTo : undefined,
    fallbackHref,
  );

  const queueNav =
    query.returnTo && typeof query.returnTo === "string"
      ? await catalogueWorkflowNavigation("properties", publicId, backHref)
      : null;

  return (
    <PropertyDetailOverview
      property={result.data}
      canPublish={canPublish}
      backHref={backHref}
      backLabel="Properties"
      queueNav={queueNav}
      unpublishReasonCodes={
        referenceResult?.ok ? referenceResult.data.unpublishReasonCodes : []
      }
    />
  );
}
