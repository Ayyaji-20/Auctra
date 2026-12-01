import { describe, expect, it } from "vitest";
import {
  canAccessCatalogue,
  canApproveCandidates,
  canManageAccess,
  canManageSources,
  canPublishProperties,
  canReadLeads,
  canReviewCandidates,
  isPublishOnly,
} from "@/lib/auth/permissions";

describe("review permissions", () => {
  it("treats admin as both steward and approver", () => {
    expect(canReviewCandidates(["admin"])).toBe(true);
    expect(canApproveCandidates(["admin"])).toBe(true);
  });

  it("splits steward and approver roles", () => {
    expect(canReviewCandidates(["candidate:review"])).toBe(true);
    expect(canApproveCandidates(["candidate:review"])).toBe(false);
    expect(canReviewCandidates(["candidate:approve"])).toBe(false);
    expect(canApproveCandidates(["candidate:approve"])).toBe(true);
  });

  it("calls leads and sources only when those permissions are present", () => {
    expect(canReadLeads(["candidate:review"])).toBe(false);
    expect(canReadLeads(["lead:read"])).toBe(true);
    expect(canReadLeads(["lead:update"])).toBe(false);
    expect(canManageSources(["candidate:review"])).toBe(false);
    expect(canManageSources(["source:manage"])).toBe(true);
    expect(canReadLeads(["admin"])).toBe(true);
    expect(canManageSources(["*"])).toBe(true);
    expect(canManageAccess(["candidate:review"])).toBe(false);
    expect(canManageAccess(["access:manage"])).toBe(true);
    expect(canPublishProperties(["candidate:review"])).toBe(false);
  });
});

describe("catalogue access", () => {
  it("grants SUPER_ADMIN without requiring catalogue:read in the list", () => {
    expect(canAccessCatalogue(["SUPER_ADMIN"], [])).toBe(true);
    expect(canAccessCatalogue(["SUPER_ADMIN"], ["catalogue:read"])).toBe(true);
  });

  it("requires explicit catalogue:read and does not imply it from approve or publish", () => {
    expect(canAccessCatalogue(["BANK"], ["candidate:approve"])).toBe(false);
    expect(canAccessCatalogue(["PUBLISHER"], ["property:publish"])).toBe(false);
    expect(canAccessCatalogue(["REVIEWER"], ["candidate:review"])).toBe(false);
    expect(canAccessCatalogue(["BANK"], ["catalogue:read"])).toBe(true);
    expect(canAccessCatalogue([], ["admin"])).toBe(true);
  });

  it("requires property:publish for publication actions", () => {
    expect(canPublishProperties(["catalogue:read"])).toBe(false);
    expect(canPublishProperties(["property:publish"])).toBe(true);
    expect(canPublishProperties(["admin"])).toBe(true);
  });
});

describe("isPublishOnly", () => {
  it("is true for publishers who neither review nor approve, with or without catalogue access", () => {
    expect(isPublishOnly(["property:publish"])).toBe(true);
    expect(isPublishOnly(["property:publish", "catalogue:read"])).toBe(true);
  });

  it("is false for stewards, approvers and admins", () => {
    expect(isPublishOnly(["property:publish", "candidate:review"])).toBe(false);
    expect(isPublishOnly(["property:publish", "candidate:approve"])).toBe(false);
    expect(isPublishOnly(["admin"])).toBe(false);
    expect(isPublishOnly(["catalogue:read"])).toBe(false);
  });
});
