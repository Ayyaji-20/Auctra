import type { Metadata } from "next";
import { BlankAdminPage } from "@/components/shared/BlankAdminPage";
import { requireAdminPermission } from "@/components/shared/requireAdminPermission";
import { canManageAccess } from "@/lib/auth/permissions";

export const metadata: Metadata = {
  title: "Ground staff",
};

/** Ground staff canvas is blank for this issue. */
export default async function GroundStaffPage() {
  const blocked = await requireAdminPermission(canManageAccess);
  if (blocked) {
    return blocked;
  }
  return <BlankAdminPage />;
}
