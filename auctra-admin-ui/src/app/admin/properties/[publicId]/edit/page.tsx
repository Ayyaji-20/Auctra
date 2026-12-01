import type { Metadata } from "next";
import { CatalogueUnauthorized } from "@/features/catalogue/components/CatalogueUnauthorized";
import { failedPage } from "@/components/shared/failed-page";
import { loadResult } from "@/lib/api/load-result";
import { getCatalogueProperty } from "@/features/catalogue/api/properties";
import { getPropertyDraft } from "@/features/properties/api/publications";
import { getOperationsReferenceData } from "@/lib/api/resources/reference-data";
import { getSessionProfile } from "@/lib/api/server-session";
import { canPublishProperties } from "@/lib/auth/permissions";
import { PropertyEditProvider } from "@/features/properties/components/PropertyEditProvider";
import { ReviewPropertyFields } from "@/features/review/components/ReviewPropertyFields";
import { ReviewAuctionFields } from "@/features/review/components/ReviewAuctionFields";
import { PropertyDirectEditFooter } from "@/features/properties/components/PropertyDirectEditFooter";
import { CatalogueBackNav } from "@/features/catalogue/components/CatalogueBackNav";
import { recordHeaderTitle } from "@/features/catalogue/lib/property-detail-header";
import { RecordScreenHeader } from "@/components/layout/RecordScreenHeader";
import { RecordScreenLayout } from "@/components/layout/RecordScreenLayout";
import { resolveReturnTo } from "@/lib/navigation/return-to";

export const metadata: Metadata = {
  title: "Edit Property",
};

type PropertyEditPageProps = {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<{ returnTo?: string }>;
};

export default async function PropertyEditPage({
  params,
  searchParams,
}: PropertyEditPageProps) {
  const { publicId } = await params;
  const { returnTo } = await searchParams;
  const exitHref = resolveReturnTo(returnTo, `/admin/properties/${publicId}`);
  const session = await getSessionProfile();
  const permissions = session?.permissions ?? [];
  const canPublish = canPublishProperties(permissions);

  if (!canPublish) {
    return <CatalogueUnauthorized />;
  }

  const [result, draftResult, referenceResult] = await Promise.all([
    loadResult(
      () => getCatalogueProperty(publicId),
      "Unable to load this property.",
    ),
    loadResult(
      () => getPropertyDraft(publicId),
      "Unable to load the property draft.",
    ),
    loadResult(
      () => getOperationsReferenceData(),
      "Unable to load reference data.",
    ),
  ]);

  if (!result.ok) return failedPage(result, { notFoundOn404: true });
  
  if (result.data.publishingStatus === "PUBLISHED" || result.data.publishingStatus === "ARCHIVED") {
    return failedPage({ message: "Only unpublished properties can be edited directly." });
  }

  if (!draftResult.ok) return failedPage(draftResult);
  
  if (referenceResult && !referenceResult.ok) return failedPage(referenceResult);

  return (
    <PropertyEditProvider
      property={result.data}
      draftRecord={draftResult.data}
      referenceData={referenceResult!.data}
      exitHref={exitHref}
    >
      <RecordScreenLayout
        header={
          <RecordScreenHeader
            leading={
              <CatalogueBackNav
                href={exitHref}
                label="Property"
                current={`${result.data.reference} · Edit`}
              />
            }
          >
            <h1 className={recordHeaderTitle}>Edit property</h1>
            <p className="mt-1.5 text-sm text-ink-500">
              {result.data.title} · {result.data.reference}
            </p>
          </RecordScreenHeader>
        }
        footer={<PropertyDirectEditFooter exitHref={exitHref} />}
      >
        <div className="max-w-4xl px-4 py-6 md:px-6">
          <div className="flex flex-col gap-8">
            <ReviewPropertyFields />
            <ReviewAuctionFields />
          </div>
        </div>
      </RecordScreenLayout>
    </PropertyEditProvider>
  );
}
