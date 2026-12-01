import { describe, expect, it } from "vitest";
import {
  normalizeReviewCaseDetail,
} from "@/lib/api/resources/review-cases";
import { groupSubjectDocuments } from "@/lib/documents";
import type {
  ReviewCaseDetail,
  ApprovalDocumentPreview,
} from "@/lib/api/types/review";

describe("normalizeReviewCaseDetail", () => {
  it("preserves document scopes so property and auction PDFs stay separate", () => {
    const documents: ApprovalDocumentPreview[] = [
      {
        originalFilename: "Gunvanti Patel.pdf",
        checksumSha256: "property-pdf",
        mimeType: "application/pdf",
        sourceReferences: [
          {
            subjectScope: "PROPERTY",
            sourceDocumentId: "property-doc",
            sourceUrl: "https://example.com/property.pdf",
          },
        ],
      },
      ...[
        "30 days gujarati.pdf",
        "30 days english.pdf",
        "SALE NOTICE gunwanti.pdf",
      ].map((name, index): ApprovalDocumentPreview => ({
        originalFilename: name,
        checksumSha256: "auction-pdf-" + index,
        mimeType: "application/pdf",
        sourceReferences: [
          {
            subjectScope: "AUCTION",
            sourceAuctionId: "378403",
            sourceDocumentId: "auction-doc-" + index,
            sourceUrl: "https://example.com/auction-" + index + ".pdf",
          },
        ],
      })),
    ];
    const detail = normalizeReviewCaseDetail({
      reviewCase: {
        id: "case-documents",
        reviewSubjectKey: "property:300710",
        caseType: "CREATE",
        status: "OPEN",
        catalogueActionIntent: "CREATE",
        canonicalPropertyId: null,
        version: 1,
        openedAt: "2026-10-26T00:00:00Z",
        closedAt: null,
      },
      mergedDraft: {},
      documents,
      validationErrors: [],
      possibleMatches: [],
    });
    expect(detail.documents?.map((doc) => doc.sourceReferences)).toEqual(
      documents.map((doc) => doc.sourceReferences),
    );
    const grouped = groupSubjectDocuments(detail.documents ?? [], "378403");
    expect(grouped.property.map((doc) => doc.originalFilename)).toEqual([
      "Gunvanti Patel.pdf",
    ]);
    expect(grouped.auction.map((doc) => doc.originalFilename)).toEqual([
      "30 days gujarati.pdf",
      "30 days english.pdf",
      "SALE NOTICE gunwanti.pdf",
    ]);
  });

  it("preserves rejected-case data from the resolved contribution", () => {
    const raw: ReviewCaseDetail = {
      reviewCase: {
        id: "case-rejected",
        reviewSubjectKey: "source:baanknet:sr:298789",
        caseType: "CREATE",
        status: "REJECTED",
        catalogueActionIntent: "CREATE",
        canonicalPropertyId: null,
        version: 2,
        openedAt: "2026-09-20T02:10:00.000Z",
        closedAt: "2026-09-21T02:10:00.000Z",
      },
      mergedDraft: {},
      contributions: [
        {
          candidateId: "candidate-1",
          version: 2,
          status: "REJECTED",
          queueDisposition: "RESOLVED",
          effective: {
            property: {
              title: "House in Kothrud",
              propertyType: "RESIDENTIAL",
              address: { line1: "12 Example Road", city: "Pune" },
            },
            auction: {
              bankName: "Example Bank",
              reservePrice: { amount: "2500000", currency: "INR" },
            },
          },
        },
      ],
      validationErrors: [],
      possibleMatches: [],
    };

    const detail = normalizeReviewCaseDetail(raw);

    expect(detail.mergedDraft.property).toMatchObject({
      title: "House in Kothrud",
      propertyType: "RESIDENTIAL",
      address: { line1: "12 Example Road", city: "Pune" },
    });
    expect(detail.mergedDraft.auction).toMatchObject({
      bankName: "Example Bank",
      reservePrice: { amount: "2500000", currency: "INR" },
    });
  });

  it("dates the source from the newest crawl, not the first one", () => {
    const raw = {
      reviewCase: {
        id: "case-1",
        reviewSubjectKey: "source:baanknet:sr:1",
        caseType: "CREATE",
        status: "OPEN",
        catalogueActionIntent: "CREATE",
        canonicalPropertyId: null,
        version: 2,
        openedAt: "2026-10-13T11:54:00.000Z",
        closedAt: null,
      },
      mergedDraft: {},
      contributions: [
        {
          candidateId: "older",
          version: 1,
          status: "DRAFT",
          queueDisposition: "QUEUE",
          sourceCode: "BAANKNET",
          observedAt: "2026-10-12T21:41:29.782Z",
        },
        {
          candidateId: "newer",
          version: 1,
          status: "DRAFT",
          queueDisposition: "QUEUE",
          sourceCode: "BAANKNET",
          observedAt: "2026-10-14T12:16:17.666Z",
        },
      ],
    } as unknown as ReviewCaseDetail;

    expect(normalizeReviewCaseDetail(raw).source?.observedAt).toBe(
      "2026-10-14T12:16:17.666Z",
    );
  });
});
