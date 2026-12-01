"use client";

import { useState, useEffect, useRef } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import type { CataloguePropertyDetail } from "@/lib/api/types/catalogue";
import type {
  PossiblePropertyMatch,
  ReviewCaseDetail,
} from "@/lib/api/types/review";
import { getCataloguePropertyAction } from "@/features/review/actions";
import { friendlyNotice } from "@/lib/ui/friendly-notice";
import { Loader2 } from "lucide-react";
import { cn } from "cn";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ComparisonState =
  | { status: "loading" }
  | { status: "success"; property: CataloguePropertyDetail }
  | { status: "error"; message: string };

// ---------------------------------------------------------------------------
// Helpers — value normalisation
// ---------------------------------------------------------------------------

/** Normalise a money draft or scalar reserve value into a display string and a
 * comparison key. The incoming value is a ReviewMoneyDraft object; the existing
 * value is a plain scalar amount string. */
function normaliseReserve(
  incoming: unknown,
  existing: unknown,
): { incomingDisplay: string; existingDisplay: string; equal: boolean } {
  // Incoming is a ReviewMoneyDraft { amount, currency }
  const inAmount =
    incoming != null && typeof incoming === "object" && "amount" in incoming
      ? String((incoming as { amount: unknown }).amount ?? "")
      : String(incoming ?? "");
  const inCurrency =
    incoming != null && typeof incoming === "object" && "currency" in incoming
      ? String((incoming as { currency: unknown }).currency ?? "INR")
      : "INR";

  // Existing is a plain scalar
  const exAmount = String(existing ?? "");
  const exCurrency = "INR"; // existing records default to INR

  const inDisplay = inAmount ? `${inAmount} ${inCurrency}` : "";
  const exDisplay = exAmount ? `${exAmount} ${exCurrency}` : "";

  // Normalise numeric representations (strip trailing zeros) before comparing
  function normaliseNum(s: string) {
    const n = parseFloat(s);
    return Number.isFinite(n) ? String(n) : s.trim();
  }

  const equal =
    inDisplay === "" && exDisplay === ""
      ? true
      : normaliseNum(inAmount) === normaliseNum(exAmount) &&
        inCurrency === exCurrency;

  return { incomingDisplay: inDisplay, existingDisplay: exDisplay, equal };
}

/** Generic normalisation for plain scalar values. */
function normaliseScalar(v: unknown): string {
  return String(v ?? "").trim();
}

/** Normalise ISO date strings to comparable UTC timestamps. */
function normaliseDate(v: unknown): string {
  if (!v) return "";
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v ?? "").trim() : d.toISOString();
}

// ---------------------------------------------------------------------------
// Inner fetch component — mounts only while the panel is open
// ---------------------------------------------------------------------------

type ComparisonContentProps = {
  propertyId: string;
  incoming: ReviewCaseDetail["mergedDraft"];
  onResult: (state: ComparisonState) => void;
  retryCount: number;
};

function ComparisonContent({
  propertyId,
  incoming,
  onResult,
  retryCount,
}: ComparisonContentProps) {
  useEffect(() => {
    let obsolete = false;
    onResult({ status: "loading" });

    getCataloguePropertyAction(propertyId)
      .then((property) => {
        if (!obsolete) {
          if (!property) {
            onResult({
              status: "error",
              message: "We couldn't find this property.",
            });
          } else {
            onResult({ status: "success", property });
          }
        }
      })
      .catch((err: unknown) => {
        if (!obsolete) {
          const message = friendlyNotice(
            err instanceof Error ? err.message : "Couldn't load this property.",
          );
          onResult({ status: "error", message });
        }
      });

    return () => {
      obsolete = true;
    };
    // retryCount is included so the user's Retry click re-runs the effect.
  }, [propertyId, retryCount]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

// ---------------------------------------------------------------------------
// Main dialog
// ---------------------------------------------------------------------------

type ReviewMatchCompareDialogProps = {
  match: PossiblePropertyMatch;
  detail: ReviewCaseDetail;
  children: React.ReactNode;
};

export function ReviewMatchCompareDialog({
  match,
  detail,
  children,
}: ReviewMatchCompareDialogProps) {
  const [open, setOpen] = useState(false);
  const [comparisonState, setComparisonState] = useState<ComparisonState | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const propertyId = match.publicId || match.propertyId;
  const incoming = detail.mergedDraft;

  // Build field comparison rows when data is available
  const property =
    comparisonState?.status === "success" ? comparisonState.property : null;

  const compareFields: Array<{
    label: string;
    incomingDisplay: string;
    existingDisplay: string;
    isDifferent: boolean;
  }> = property
    ? (() => {
        const reserveResult = normaliseReserve(
          incoming.auction?.reservePrice,
          property.linkedAuctions?.[0]?.reserveAmount,
        );

        type FieldDef = {
          label: string;
          inc: string;
          ext: string;
        };

        const fields: FieldDef[] = [
          { label: "Title", inc: normaliseScalar(incoming.property?.title), ext: normaliseScalar(property.title) },
          { label: "Property Type", inc: normaliseScalar(incoming.property?.propertyType), ext: normaliseScalar(property.propertyType) },
          { label: "Address Line 1", inc: normaliseScalar(incoming.property?.address?.line1), ext: normaliseScalar(property.addressLine) },
          { label: "City", inc: normaliseScalar(incoming.property?.address?.city), ext: normaliseScalar(property.city) },
          { label: "State", inc: normaliseScalar(incoming.property?.address?.state), ext: normaliseScalar(property.state) },
          { label: "Bank Name", inc: normaliseScalar(incoming.auction?.bankName), ext: normaliseScalar(property.bankName) },
          { label: "Auction Starts", inc: normaliseDate(incoming.auction?.auctionStartsAt), ext: normaliseDate(property.linkedAuctions?.[0]?.startsAt) },
        ];

        const rows = fields.map(({ label, inc, ext }) => ({
          label,
          incomingDisplay: inc,
          existingDisplay: ext,
          isDifferent: inc !== ext && (inc !== "" || ext !== ""),
        }));

        // Insert reserve price row after bank name (index 5)
        rows.splice(5, 0, {
          label: "Reserve Price",
          incomingDisplay: reserveResult.incomingDisplay,
          existingDisplay: reserveResult.existingDisplay,
          isDifferent: !reserveResult.equal,
        });

        return rows;
      })()
    : [];

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent
        side="right"
        className="flex w-[90vw] max-w-[1000px] flex-col p-0 sm:max-w-[1000px]"
      >
        <SheetHeader className="border-b px-6 py-4">
          <SheetTitle>Compare Potential Duplicate</SheetTitle>
        </SheetHeader>

        <div className="flex-1 overflow-auto bg-slate-50 p-6">
          {/* Fetch lifecycle — only mounted while open */}
          {open && (
            <ComparisonContent
              key={propertyId}
              propertyId={propertyId}
              incoming={incoming}
              onResult={setComparisonState}
              retryCount={retryCount}
            />
          )}

          {comparisonState?.status === "loading" ? (
            <div className="flex h-48 items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
            </div>
          ) : comparisonState?.status === "error" ? (
            <div className="space-y-3 rounded-xl bg-red-50 p-4 text-red-700">
              <p className="font-medium">{comparisonState.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-red-300 text-red-700 hover:bg-red-100"
                onClick={() => setRetryCount((c) => c + 1)}
              >
                Retry
              </Button>
            </div>
          ) : property ? (
            <div className="overflow-hidden rounded-xl border bg-white shadow-sm">
              <table className="w-full text-left text-sm">
                <thead className="border-b bg-slate-50">
                  <tr>
                    <th className="w-48 shrink-0 border-r p-4 font-semibold text-slate-700">
                      Field
                    </th>
                    <th className="min-w-[250px] border-r p-4 font-semibold text-slate-700">
                      <div className="text-blue-700">Incoming Listing</div>
                      <div className="mt-1 text-xs font-normal text-slate-500">
                        Proposed data from the queue
                      </div>
                    </th>
                    <th className="min-w-[250px] p-4 font-semibold text-slate-700">
                      <div className="text-slate-900">Existing Property</div>
                      <div className="mt-1 text-xs font-normal text-slate-500">
                        Currently in catalogue ({property.publicId})
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {compareFields.map((field) => (
                    <tr key={field.label}>
                      <td className="border-r bg-slate-50/50 p-4 font-medium text-slate-700">
                        {field.label}
                      </td>
                      <td
                        className={cn(
                          "border-r p-4",
                          field.isDifferent ? "bg-green-50/50" : "",
                        )}
                      >
                        <div
                          className={cn(
                            "break-words whitespace-pre-wrap font-mono text-xs",
                            field.isDifferent ? "text-green-800" : "text-slate-900",
                          )}
                        >
                          {field.incomingDisplay || (
                            <span className="italic text-slate-400">Empty</span>
                          )}
                        </div>
                      </td>
                      <td className={cn("p-4", field.isDifferent ? "bg-red-50/50" : "")}>
                        <div
                          className={cn(
                            "break-words whitespace-pre-wrap font-mono text-xs",
                            field.isDifferent ? "text-red-800" : "text-slate-900",
                          )}
                        >
                          {field.existingDisplay || (
                            <span className="italic text-slate-400">Empty</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
