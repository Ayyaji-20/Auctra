import Link from "next/link";
import { ReadOnlyDetailField } from "@/features/record-detail/components/ReadOnlyDetailField";
import type {
  AuctionFactsView,
  AuctionTableRow,
  OwnerFactsView,
  PropertyFactsView,
} from "@/features/record-detail/lib/property-detail-model";
import { ownerHasData } from "@/features/record-detail/lib/property-detail-model";
import { displayOrDash, formatCatalogueDate } from "@/features/catalogue/lib/format";
import { propertyFacingLabel } from "@/features/review/lib/property-facing";

function sourceLink(url: string | null) {
  if (!url) {
    return null;
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="text-xs font-medium text-brand hover:underline"
    >
      Open source listing ↗
    </a>
  );
}

export function PropertyFactsCard({
  facts,
  action,
}: {
  facts: PropertyFactsView;
  action?: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="min-w-0 text-sm font-semibold text-ink-800">
          Property details
        </h2>
        <div className="flex shrink-0 items-center gap-3">
          {action}
          {sourceLink(facts.sourceUrl)}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-4">
        <ReadOnlyDetailField
          label="Type"
          value={displayOrDash(facts.propertyType)}
        />
        {facts.subType ? (
          <ReadOnlyDetailField label="Sub-type" value={facts.subType} />
        ) : null}
        <ReadOnlyDetailField label="Area" value={facts.areaLabel} />
        {facts.builtUpAreaLabel ? (
          <ReadOnlyDetailField
            label="Built-up area"
            value={facts.builtUpAreaLabel}
          />
        ) : null}
        {facts.carpetAreaLabel ? (
          <ReadOnlyDetailField
            label="Carpet area"
            value={facts.carpetAreaLabel}
          />
        ) : null}
        {facts.pricePerSqFeet ? (
          <ReadOnlyDetailField
            label="Price / sq. ft"
            value={facts.pricePerSqFeet}
          />
        ) : null}
        {facts.indicativeMarketValue ? (
          <ReadOnlyDetailField
            label="Indicative market value"
            value={facts.indicativeMarketValue}
          />
        ) : null}
        <div className="col-span-2">
          <ReadOnlyDetailField
            label="Address"
            value={displayOrDash(facts.addressLine)}
          />
        </div>
        {facts.locality ? (
          <ReadOnlyDetailField label="Locality" value={facts.locality} />
        ) : null}
        <ReadOnlyDetailField label="City / state" value={facts.cityState} />
        {facts.district ? (
          <ReadOnlyDetailField label="District" value={facts.district} />
        ) : null}
        {facts.postalCode ? (
          <ReadOnlyDetailField label="Postal code" value={facts.postalCode} />
        ) : null}
        {facts.nearestLandmark ? (
          <ReadOnlyDetailField
            label="Nearest landmark"
            value={facts.nearestLandmark}
          />
        ) : null}
        <ReadOnlyDetailField
          label="Available for loan offer"
          value={
            facts.isLoanAvailable == null
              ? "Not provided"
              : facts.isLoanAvailable
                ? "Yes"
                : "No"
          }
        />
        <ReadOnlyDetailField
          label="Bank"
          value={displayOrDash(facts.bankName)}
        />
        <ReadOnlyDetailField
          label="Occupancy"
          value={displayOrDash(facts.occupancy)}
        />
        {facts.titleDeedType ? (
          <ReadOnlyDetailField
            label="Title deed type"
            value={facts.titleDeedType}
          />
        ) : null}
        {facts.legalAction ? (
          <ReadOnlyDetailField label="Legal action" value={facts.legalAction} />
        ) : null}
        {facts.symbolicPossessionOn ? (
          <ReadOnlyDetailField
            label="Symbolic possession on"
            value={facts.symbolicPossessionOn}
          />
        ) : null}
        {facts.physicalPossessionOn ? (
          <ReadOnlyDetailField
            label="Physical possession on"
            value={facts.physicalPossessionOn}
          />
        ) : null}
        {facts.coordinates ? (
          <ReadOnlyDetailField
            label="Coordinates"
            value={`${facts.coordinates.latitude}, ${facts.coordinates.longitude}`}
            action={
              <a
                href={`https://www.google.com/maps?q=${encodeURIComponent(
                  `${facts.coordinates.latitude},${facts.coordinates.longitude}`,
                )}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-0.5 text-xs font-medium text-brand underline-offset-2 hover:underline"
              >
                Check on map ↗
              </a>
            }
          />
        ) : null}
        {facts.isCorner != null ? (
          <ReadOnlyDetailField
            label="Corner plot"
            value={facts.isCorner ? "Yes" : "No"}
          />
        ) : null}
        {facts.facing ? (
          <ReadOnlyDetailField
            label="Facing"
            value={propertyFacingLabel(facts.facing)}
          />
        ) : null}
        {facts.furnishing ? (
          <ReadOnlyDetailField label="Furnishing" value={facts.furnishing} />
        ) : null}
        {facts.floor ? (
          <ReadOnlyDetailField label="Floor" value={facts.floor} />
        ) : null}
        {facts.totalFloors ? (
          <ReadOnlyDetailField label="Total floors" value={facts.totalFloors} />
        ) : null}
        {facts.unitsOnFloor ? (
          <ReadOnlyDetailField
            label="Units on floor"
            value={facts.unitsOnFloor}
          />
        ) : null}
        {facts.rooms ? (
          <ReadOnlyDetailField label="Rooms" value={facts.rooms} />
        ) : null}
        {facts.bathrooms ? (
          <ReadOnlyDetailField label="Bathrooms" value={facts.bathrooms} />
        ) : null}
        {facts.carParking ? (
          <ReadOnlyDetailField label="Car parking" value={facts.carParking} />
        ) : null}
        {facts.projectName ? (
          <ReadOnlyDetailField label="Project name" value={facts.projectName} />
        ) : null}
        {facts.developerName ? (
          <ReadOnlyDetailField
            label="Developer name"
            value={facts.developerName}
          />
        ) : null}
        {facts.ageOfConstruction ? (
          <ReadOnlyDetailField
            label="Age of construction"
            value={facts.ageOfConstruction}
          />
        ) : null}
        {facts.waterAvailability ? (
          <ReadOnlyDetailField
            label="Water availability"
            value={facts.waterAvailability}
          />
        ) : null}
        {facts.electricityStatus ? (
          <ReadOnlyDetailField
            label="Electricity status"
            value={facts.electricityStatus}
          />
        ) : null}
        <ReadOnlyDetailField label="Source" value={facts.sourceCode} />
        {facts.highlights ? (
          <div className="col-span-2">
            <ReadOnlyDetailField label="Highlights" value={facts.highlights} />
          </div>
        ) : null}
        {facts.amenities ? (
          <div className="col-span-2">
            <ReadOnlyDetailField label="Amenities" value={facts.amenities} />
          </div>
        ) : null}
        {facts.description ? (
          <div className="col-span-2">
            <ReadOnlyDetailField
              label="Description"
              value={facts.description}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function PropertyOwnerFactsCard({ owner }: { owner: OwnerFactsView }) {
  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-ink-800">Owner details</h2>
      {!ownerHasData(owner) ? (
        <p className="mt-3 text-sm text-ink-500">
          No owner details recorded.
        </p>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-4">
          {owner.ownershipType ? (
            <ReadOnlyDetailField
              label="Ownership type"
              value={owner.ownershipType}
            />
          ) : null}
          {owner.ownershipOfProperty ? (
            <ReadOnlyDetailField
              label="Ownership of property"
              value={owner.ownershipOfProperty}
            />
          ) : null}
          {owner.ownerName ? (
            <ReadOnlyDetailField label="Owner name" value={owner.ownerName} />
          ) : null}
          {owner.borrowerName ? (
            <ReadOnlyDetailField
              label="Borrower name"
              value={owner.borrowerName}
            />
          ) : null}
          {owner.borrowerAddress ? (
            <div className="col-span-2">
              <ReadOnlyDetailField
                label="Borrower address"
                value={owner.borrowerAddress}
              />
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function PropertyAuctionFactsCard({
  facts,
}: {
  facts: AuctionFactsView | null;
}) {
  if (!facts) {
    return (
      <section className="rounded-xl border border-ink-200 bg-white p-5">
        <p className="text-sm text-ink-500">
          No auction linked to this property.
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-ink-800">
          Auction details
        </h2>
        {sourceLink(facts.sourceUrl)}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-4">
        <ReadOnlyDetailField
          label="Bank / branch"
          value={facts.bankBranchLine}
        />
        {facts.bankAddress ? (
          <div className="col-span-2">
            <ReadOnlyDetailField
              label="Bank address"
              value={facts.bankAddress}
            />
          </div>
        ) : null}
        {facts.branchIfsc ? (
          <ReadOnlyDetailField label="Branch IFSC" value={facts.branchIfsc} />
        ) : null}
        <ReadOnlyDetailField label="Platform" value={facts.platform} />
        <ReadOnlyDetailField label="Reserve price" value={facts.reserveLabel} />
        <ReadOnlyDetailField label="EMD amount" value={facts.emdLabel} />
        {facts.emdStartsAt ? (
          <ReadOnlyDetailField label="EMD starts" value={facts.emdStartsAt} />
        ) : null}
        {facts.emdDeadlineAt ? (
          <ReadOnlyDetailField
            label="EMD deadline"
            value={facts.emdDeadlineAt}
          />
        ) : null}
        <ReadOnlyDetailField
          label="Auction starts"
          value={facts.auctionStartsAt}
        />
        {facts.auctionEndsAt ? (
          <ReadOnlyDetailField
            label="Auction ends"
            value={facts.auctionEndsAt}
          />
        ) : null}
        {facts.inspectionAt ? (
          <ReadOnlyDetailField
            label="Inspection starts"
            value={facts.inspectionAt}
          />
        ) : null}
        {facts.inspectionEndsAt ? (
          <ReadOnlyDetailField
            label="Inspection ends"
            value={facts.inspectionEndsAt}
          />
        ) : null}
        <ReadOnlyDetailField label="Status" value={facts.statusLabel} />
        {facts.legalAction ? (
          <ReadOnlyDetailField label="Legal action" value={facts.legalAction} />
        ) : null}
        {facts.officerDesignation ? (
          <ReadOnlyDetailField
            label="Auction officer & designation"
            value={facts.officerDesignation}
          />
        ) : null}
        {facts.incrementLabel != null ? (
          <ReadOnlyDetailField
            label="Increment price"
            value={facts.incrementLabel}
          />
        ) : null}
        {facts.incrementExtensionLabel != null ? (
          <ReadOnlyDetailField
            label="Increment price during extension"
            value={facts.incrementExtensionLabel}
          />
        ) : null}
        {facts.extensionTriggerWindowMinutes != null ? (
          <ReadOnlyDetailField
            label="Extension trigger window"
            value={`${facts.extensionTriggerWindowMinutes} minutes`}
          />
        ) : null}
        {facts.extensionDurationMinutes != null ? (
          <ReadOnlyDetailField
            label="Extension duration"
            value={`${facts.extensionDurationMinutes} minutes`}
          />
        ) : null}
        {facts.officerName ? (
          <ReadOnlyDetailField
            label="Inspection contact name"
            value={facts.officerName}
          />
        ) : null}
        {facts.officerPhone ? (
          <ReadOnlyDetailField
            label="Inspection contact phone"
            value={facts.officerPhone}
          />
        ) : null}
      </div>
    </section>
  );
}

export function PropertyAuctionTable({ rows }: { rows: AuctionTableRow[] }) {
  return (
    <section className="rounded-xl border border-ink-200 bg-white p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-ink-800">
          Auctions for this property
        </h2>
      </div>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-ink-500">No linked auctions.</p>
      ) : (
        <>
          <ul className="mt-3 grid gap-3 md:hidden">
            {rows.map((row) => (
              <li
                key={row.key}
                className="rounded-xl border border-ink-200 bg-ink-25 p-4"
              >
                <Link
                  href={row.href}
                  className="block text-sm font-semibold text-brand hover:underline"
                >
                  {row.reference}
                </Link>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div>
                    <dt className="text-ink-500">Date</dt>
                    <dd className="mt-0.5 font-medium text-ink-700">
                      {formatCatalogueDate(row.startsAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-500">Platform</dt>
                    <dd className="mt-0.5 font-medium text-ink-700">
                      {row.platform ?? "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-500">Reserve</dt>
                    <dd className="mt-0.5 font-medium text-ink-700">
                      {row.reserveLabel}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-500">EMD</dt>
                    <dd className="mt-0.5 font-medium text-ink-700">
                      {row.emdLabel}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-ink-500">Status</dt>
                    <dd className="mt-0.5 font-medium text-ink-700">
                      {row.statusLabel ?? "—"}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
          <div className="mt-3 hidden overflow-x-auto md:block">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="text-xs tracking-wide text-ink-500 uppercase">
                <tr>
                  <th className="py-2 font-medium">Auction</th>
                  <th className="py-2 font-medium">Date</th>
                  <th className="py-2 font-medium">Reserve</th>
                  <th className="py-2 font-medium">EMD</th>
                  <th className="py-2 font-medium">Platform</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className="border-t border-ink-200">
                    <td className="py-3">
                      <Link
                        href={row.href}
                        className="font-medium text-brand hover:underline"
                      >
                        {row.reference}
                      </Link>
                    </td>
                    <td className="py-3">
                      {formatCatalogueDate(row.startsAt)}
                    </td>
                    <td className="py-3">{row.reserveLabel}</td>
                    <td className="py-3">{row.emdLabel}</td>
                    <td className="py-3">{row.platform ?? "—"}</td>
                    <td className="py-3">{row.statusLabel ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
