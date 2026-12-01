import type { ReviewCaseApprovalWorkspace } from "@/lib/api/types/approval";
import { isPhotoAsset } from "@/lib/documents";

export function eligibleGroupId(
  workspace: ReviewCaseApprovalWorkspace,
  groupIds: string[],
  superAdmin: boolean,
) {
  const ids = new Set(groupIds);
  const eligible = workspace.workspace.signoffs.eligibleGroupIds;
  const mine = eligible.filter((id) => ids.has(id));
  // Super admin is not a member of Finance, Bank, or Legal. Naming one group
  // lets the request through; the API still applies it to every remaining group.
  return mine[0] ?? (superAdmin ? eligible[0] : undefined);
}

export function isPhotoDocument(doc: {
  mimeType?: string;
  originalFilename?: string;
  fileName?: string;
  documentType?: string;
  kind?: string;
}) {
  return isPhotoAsset(doc);
}

export function propertyPhotos(workspace: ReviewCaseApprovalWorkspace) {
  const seen = new Set<string>();
  const photos: Array<{
    fileName: string;
    label?: string;
    url?: string | null;
    checksumSha256?: string;
  }> = [];

  // 1. Direct workspace images
  for (const img of workspace.images ?? []) {
    const key = img.checksumSha256 || img.url || img.fileName;
    if (key && !seen.has(key)) {
      seen.add(key);
      photos.push(img);
    }
  }

  // Include only property and unassigned photos from the reviewed document groups.
  const allDocs = [
    ...(workspace.workspace?.documents?.property ?? []),
    ...(workspace.workspace?.documents?.unassigned ?? []),
  ];

  for (const doc of allDocs) {
    if (isPhotoDocument(doc)) {
      const name = doc.originalFilename;
      const key = doc.checksumSha256 || doc.url || name;
      if (key && !seen.has(key)) {
        seen.add(key);
        photos.push({
          fileName: name,
          label: doc.sourceLabel ?? "Property photo",
          url: doc.url,
          checksumSha256: doc.checksumSha256,
        });
      }
    }
  }

  return photos;
}
