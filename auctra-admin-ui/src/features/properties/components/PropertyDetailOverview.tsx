import Link from "next/link";
import { Pencil } from "lucide-react";
import { CatalogueBackNav } from "@/features/catalogue/components/CatalogueBackNav";
import { withReturnTo } from "@/lib/navigation/return-to";
import { PropertyCatalogTabbedContent } from "@/features/properties/components/PropertyCatalogTabbedContent";
import { PropertyPublicationMenu } from "@/features/properties/components/PropertyPublicationMenu";
import {
  propertyDetailHeaderActions,
  recordHeaderTitle,
} from "@/features/catalogue/lib/property-detail-header";
import { RecordScreenHeader } from "@/components/layout/RecordScreenHeader";

import { PublishingStatusBadge } from "@/features/catalogue/components/PublishingStatusBadge";
import { WebsiteStateBadge } from "@/features/catalogue/components/WebsiteStateBadge";
import { UpdateReadyBadge } from "@/features/catalogue/components/UpdateReadyBadge";
import { ChangesCard } from "@/features/review/components/ReviewChangesSummary";
import { changesBetween } from "@/features/review/lib/changes";

import type { CataloguePropertyDetail } from "@/lib/api/types/catalogue";

import { formatUpdatedAt } from "@/features/catalogue/lib/format";
import type { ReferenceOption } from "@/lib/reference-data";

import { RecordNavigation } from "@/components/shared/RecordNavigation";
import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";
import { RecordScreenLayout } from "@/components/layout/RecordScreenLayout";

type PropertyDetailOverviewProps = {
  property: CataloguePropertyDetail;
  canPublish?: boolean;
  backHref?: string;
  backLabel?: string;
  queueNav?: Navigation | null;
  unpublishReasonCodes?: ReferenceOption[];
};

/** Approved catalogue property — mock 15 header + tabbed body. */

export function PropertyDetailOverview({
  property,
  canPublish = false,
  backHref = "/admin/properties",
  backLabel = "Properties",
  queueNav,
  unpublishReasonCodes = [],
}: PropertyDetailOverviewProps) {
  const linkedAuction = property.linkedAuctions[0];

  return (
    <RecordScreenLayout
      bodyClassName="px-4 py-5 md:px-6"
      header={
        <RecordScreenHeader
          leading={
            <CatalogueBackNav
              href={backHref}
              label={backLabel}
              current={property.reference}
            />
          }
          trailing={
            queueNav ? <RecordNavigation navigation={queueNav} /> : null
          }
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h1 className={recordHeaderTitle}>{property.title}</h1>

              <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-sm">
                {property.overallApproval.total > 0 &&
                property.overallApproval.completed >=
                  property.overallApproval.total ? (
                  <span className="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-medium text-success-700">
                    Approved
                  </span>
                ) : (
                  <span className="rounded-full bg-warning-50 px-2.5 py-0.5 text-xs font-medium text-warning-700">
                    Awaiting approval
                  </span>
                )}

                {property.publishingStatus ? (
                  <PublishingStatusBadge status={property.publishingStatus} />
                ) : (
                  <WebsiteStateBadge state={property.websiteState} />
                )}
                {property.updateReady ? <UpdateReadyBadge /> : null}
              </div>

              <p className="mt-2 text-sm text-ink-500">
                {property.reference} · {property.city}
                {property.state ? `, ${property.state}` : ""} · Updated{" "}
                {formatUpdatedAt(property.updatedAt)}
                {linkedAuction ? (
                  <>
                    {" · "}
                    <Link
                      href={`/admin/auctions/${linkedAuction.publicId}`}
                      className="font-medium text-brand underline-offset-2 hover:underline"
                    >
                      Auction {linkedAuction.reference}
                    </Link>
                  </>
                ) : null}
              </p>
            </div>

            <div className={propertyDetailHeaderActions}>
              {canPublish &&
              property.publishingStatus !== "PUBLISHED" &&
              property.publishingStatus !== "ARCHIVED" ? (
                <Link
                  href={withReturnTo(
                    `/admin/properties/${property.publicId}/edit`,
                    withReturnTo(
                      `/admin/properties/${property.publicId}`,
                      backHref,
                    ),
                  )}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-ink-300 bg-white px-4 text-sm font-medium text-ink-700 shadow-sm hover:bg-ink-50 hover:text-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                >
                  <Pencil className="size-4" />
                  Edit
                </Link>
              ) : null}

              {canPublish ? (
                <PropertyPublicationMenu
                  summary={
                    property.publicationAuction
                      ? {
                          propertyTitle: property.title,
                          propertyReference: property.reference,
                          auction: property.publicationAuction,
                        }
                      : null
                  }
                  propertyId={property.propertyId}
                  publicId={property.publicId}
                  version={property.version}
                  reviewCase={property.publicationReviewCase}
                  websiteState={property.websiteState}
                  publishingStatus={property.publishingStatus ?? undefined}
                  unpublishReasonCodes={unpublishReasonCodes}
                  isFullyApproved={
                    property.overallApproval.total > 0 &&
                    property.overallApproval.completed >=
                      property.overallApproval.total
                  }
                  updateReady={property.updateReady}
                />
              ) : null}
            </div>
          </div>
        </RecordScreenHeader>
      }
    >
      {property.pendingUpdate ? (
        <div className="mb-4">
          <ChangesCard
            title="Update ready to publish"
            changes={changesBetween(property.pendingUpdate.fields)}
          />
        </div>
      ) : null}
      <PropertyCatalogTabbedContent property={property} />
    </RecordScreenLayout>
  );
}
