import { describe, expect, it } from "vitest";
import {
  isAllowedFileDownloadUrl,
  sanitizeDownloadFilename,
} from "@/lib/files/download-proxy";

describe("isAllowedFileDownloadUrl", () => {
  it("allows localhost and S3-style hosts", () => {
    expect(
      isAllowedFileDownloadUrl(
        "http://localhost:4566/auctra-storage/doc.pdf?X-Amz-Signature=abc",
      ),
    ).toBe(true);
    expect(
      isAllowedFileDownloadUrl(
        "https://auctra-storage.s3.ap-south-1.amazonaws.com/doc.pdf",
      ),
    ).toBe(true);
  });

  it("allows path-style and legacy regional S3 endpoints", () => {
    for (const host of [
      "s3.amazonaws.com",
      "s3.ap-south-1.amazonaws.com",
      "s3-ap-south-1.amazonaws.com",
      "auctra-storage.s3.amazonaws.com",
    ]) {
      expect(isAllowedFileDownloadUrl(`https://${host}/bucket/doc.pdf`)).toBe(
        true,
      );
    }
  });

  it("rejects AWS services other than S3", () => {
    for (const host of [
      "abc123.execute-api.ap-south-1.amazonaws.com",
      "abc.lambda-url.ap-south-1.on.aws",
      "ec2.ap-south-1.amazonaws.com",
      "d111111abcdef8.cloudfront.net",
      "s3.amazonaws.com.evil.example",
    ]) {
      expect(isAllowedFileDownloadUrl(`https://${host}/doc.pdf`)).toBe(false);
    }
  });

  it("rejects unknown external hosts", () => {
    expect(isAllowedFileDownloadUrl("https://evil.example/doc.pdf")).toBe(false);
    expect(isAllowedFileDownloadUrl("file:///etc/passwd")).toBe(false);
  });
});

describe("sanitizeDownloadFilename", () => {
  it("strips path segments and unsafe characters", () => {
    expect(sanitizeDownloadFilename("../notice.pdf")).toBe("notice.pdf");
    expect(sanitizeDownloadFilename('sale "notice".pdf')).toBe(
      'sale _notice_.pdf',
    );
  });
});
