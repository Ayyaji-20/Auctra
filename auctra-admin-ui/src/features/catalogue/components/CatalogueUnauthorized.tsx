/** Shown when the session lacks explicit catalogue:read (SUPER_ADMIN always allowed). */
export function CatalogueUnauthorized() {
  return (
    <div className="py-16 text-center">
      <h2 className="text-lg font-semibold text-ink-800">Not authorized</h2>
      <p className="mt-2 text-sm text-ink-500">
        You need catalogue:read to view properties and auctions. Approve and
        publish permissions do not include catalogue access.
      </p>
    </div>
  );
}
