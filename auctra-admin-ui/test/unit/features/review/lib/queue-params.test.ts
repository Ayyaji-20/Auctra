import { describe, expect, it } from "vitest";
import {
  defaultReviewStatus,
  nextQueuePageHref,
  parseQueueParams,
  previousQueuePageHref,
  queueFilterQuery,
  queuePageStart,
  toListQuery,
  toQueueSearch,
} from "@/features/review/lib/queue-params";

const emptyParams = {
  sourceId: "",
  caseType: "",
  status: "OPEN" as const,
  inbox: "" as const,
  view: "" as const,
  q: "",
  bankName: "",
  city: "",
  checks: "" as const,
  auctionWithinDays: "",
  sort: "" as const,
  cursor: "",
  cursorTrail: [] as string[],
};

describe("parseQueueParams", () => {
  it("defaults status to OPEN when omitted", () => {
    const params = parseQueueParams({});
    expect(params.status).toBe(defaultReviewStatus());
    expect(params.inbox).toBe("");
    expect(params.view).toBe("");
    expect(params.q).toBe("");
    expect(params.bankName).toBe("");
    expect(params.city).toBe("");
    expect(params.checks).toBe("");
    expect(params.auctionWithinDays).toBe("");
    expect(params.sort).toBe("");
    expect(params.cursorTrail).toEqual([]);
  });

  it("reads sourceId, caseType, cursor, q, and a valid status", () => {
    const params = parseQueueParams({
      sourceId: "11111111-1111-4111-8111-111111111111",
      caseType: "UPDATE",
      status: "REJECTED",
      cursor: "abc",
      cursorTrail: "c0,c1",
      q: "pune",
      bankName: "SBI",
      city: "Pune",
      checks: "duplicate",
      auctionWithinDays: "30",
    });
    expect(params).toEqual({
      sourceId: "11111111-1111-4111-8111-111111111111",
      caseType: "UPDATE",
      status: "REJECTED",
      inbox: "",
      view: "",
      q: "pune",
      bankName: "SBI",
      city: "Pune",
      checks: "duplicate",
      auctionWithinDays: "30",
      sort: "",
      cursor: "abc",
      cursorTrail: ["c0", "c1"],
    });
  });

  it("reads view=needs-correction", () => {
    expect(parseQueueParams({ view: "needs-correction" }).view).toBe(
      "needs-correction",
    );
  });

  it("reads view=my-drafts and forces OPEN status for the list API", () => {
    const params = parseQueueParams({ view: "my-drafts", status: "REJECTED" });
    expect(params.view).toBe("my-drafts");
    expect(params.status).toBe("OPEN");
  });

  it("falls back to OPEN for unknown status", () => {
    expect(parseQueueParams({ status: "PENDING_REVIEW" }).status).toBe("OPEN");
  });
});

describe("queue pagination hrefs", () => {
  it("pushes the current cursor onto the trail when going next", () => {
    expect(
      nextQueuePageHref(
        { ...emptyParams, cursor: "c1", cursorTrail: ["c0"] },
        "c2",
      ),
    ).toBe("/admin/review?cursor=c2&cursorTrail=c0%2Cc1");
  });

  it("pops the trail when going previous", () => {
    expect(
      previousQueuePageHref({
        ...emptyParams,
        cursor: "c2",
        cursorTrail: ["c0", "c1"],
      }),
    ).toBe("/admin/review?cursor=c1&cursorTrail=c0");
    expect(
      previousQueuePageHref({ ...emptyParams, cursor: "c1", cursorTrail: [] }),
    ).toBe("/admin/review");
  });

  it("computes page start from the trail", () => {
    expect(queuePageStart(emptyParams, 10)).toBe(0);
    expect(queuePageStart({ ...emptyParams, cursor: "c1" }, 10)).toBe(10);
    expect(
      queuePageStart({ ...emptyParams, cursor: "c2", cursorTrail: ["c1"] }, 10),
    ).toBe(20);
  });
});

describe("toQueueSearch", () => {
  it("omits the default OPEN status from the URL", () => {
    expect(toQueueSearch({ status: "OPEN" })).toBe("/admin/review");
  });

  it("includes non-default status", () => {
    expect(toQueueSearch({ status: "APPROVED" })).toBe(
      "/admin/review?status=APPROVED",
    );
  });

  it("includes view, search, and filter params", () => {
    expect(
      toQueueSearch({
        view: "my-drafts",
        q: "sbi",
        sourceId: "abc",
        bankName: "SBI",
        city: "Pune",
        checks: "blocking",
        auctionWithinDays: "30",
      }),
    ).toBe(
      "/admin/review?sourceId=abc&q=sbi&bankName=SBI&city=Pune&checks=blocking&auctionWithinDays=30&view=my-drafts",
    );
  });

  it("includes needs-correction view", () => {
    expect(toQueueSearch({ view: "needs-correction" })).toBe(
      "/admin/review?view=needs-correction",
    );
  });
});

describe("toListQuery", () => {
  it("maps To review to DRAFT without requested changes", () => {
    const query = toListQuery({
      ...emptyParams,
      sourceId: "11111111-1111-4111-8111-111111111111",
      caseType: "CREATE",
    });
    expect(query.sourceId).toBe("11111111-1111-4111-8111-111111111111");
    expect(query.caseType).toBe("CREATE");
    expect(query.status).toBeUndefined();
    expect(query.primaryCandidateStatus).toBe("DRAFT");
    expect(query.hasRequestedChanges).toBe(false);
    expect(query.inbox).toBeUndefined();
  });

  it("maps needs-correction view", () => {
    const query = toListQuery({
      ...emptyParams,
      view: "needs-correction",
    });
    expect(query.primaryCandidateStatus).toBe("DRAFT");
    expect(query.hasRequestedChanges).toBe(true);
  });

  it("maps Rejected to steward rejects only", () => {
    const query = toListQuery({
      ...emptyParams,
      status: "REJECTED",
    });
    expect(query.status).toBe("REJECTED");
    expect(query.hasApprovalSteps).toBe(false);
  });

  it("passes my-drafts and elasticsearch filters to the API", () => {
    const query = toListQuery({
      ...emptyParams,
      view: "my-drafts",
      q: "kothrud",
      bankName: "SBI",
      city: "Pune",
      checks: "duplicate",
      auctionWithinDays: "30",
      sort: "auctionStartsAt",
    });
    expect(query.sort).toBe("auctionStartsAt");
    expect(query.view).toBe("my-drafts");
    expect(query.q).toBe("kothrud");
    expect(query.bankName).toBe("SBI");
    expect(query.city).toBe("Pune");
    expect(query.hasPossibleDuplicate).toBe(true);
    expect(query.auctionWithinDays).toBe(30);
    expect(query.status).toBeUndefined();
    expect(query.primaryCandidateStatus).toBe("DRAFT");
    expect(query.hasRequestedChanges).toBeUndefined();
  });

  it("maps Approved tab to submitted-for-approval view", () => {
    const query = toListQuery({
      ...emptyParams,
      status: "APPROVED",
    });
    expect(query.status).toBeUndefined();
    expect(query.view).toBe("submitted-for-approval");
  });
});

describe("queueFilterQuery", () => {
  it("carries every filter the list uses, so tab counts match the list", () => {
    const params = {
      ...emptyParams,
      sourceId: "source-1",
      caseType: "CREATE",
      city: "Pune",
      checks: "duplicate" as const,
      auctionWithinDays: "7",
      sort: "auctionStartsAt" as const,
      cursor: "abc",
    };
    const filters = queueFilterQuery(params);
    const list = toListQuery(params);

    expect(filters).toMatchObject({
      sourceId: "source-1",
      caseType: "CREATE",
      city: "Pune",
      hasPossibleDuplicate: true,
      auctionWithinDays: 7,
    });
    expect(filters).not.toHaveProperty("cursor");
    for (const [key, value] of Object.entries(filters)) {
      expect(list[key as keyof typeof list]).toEqual(value);
    }
  });

  it("maps clean checks to no blocking, warnings or duplicates", () => {
    expect(
      queueFilterQuery({ ...emptyParams, checks: "clean" as const }),
    ).toMatchObject({
      hasBlockingIssues: false,
      hasWarnings: false,
      hasPossibleDuplicate: false,
    });
  });

  it("maps the Updates only and New only checks to the case type", () => {
    expect(
      queueFilterQuery({ ...emptyParams, checks: "update" as const }).caseType,
    ).toBe("UPDATE");
    expect(
      queueFilterQuery({ ...emptyParams, checks: "new" as const }).caseType,
    ).toBe("CREATE");
  });
});
