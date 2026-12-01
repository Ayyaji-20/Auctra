import type { Metadata } from "next";
import { BlankAdminPage } from "@/components/shared/BlankAdminPage";
import { requireAdminPermission } from "@/components/shared/requireAdminPermission";
import { canManageAccess } from "@/lib/auth/permissions";

export const metadata: Metadata = {
  title: "Bank operators",
};

/** Bank operators canvas is blank for this issue. */
export default async function BankOperatorsPage() {
  const blocked = await requireAdminPermission(canManageAccess);
  if (blocked) {
    return blocked;
  }
  return <BlankAdminPage />;
}
