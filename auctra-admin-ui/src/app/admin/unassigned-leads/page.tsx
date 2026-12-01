import type { Metadata } from "next";
import { BlankAdminPage } from "@/components/shared/BlankAdminPage";
import { requireAdminPermission } from "@/components/shared/requireAdminPermission";
import { canReadLeads } from "@/lib/auth/permissions";

export const metadata: Metadata = {
  title: "Unassigned leads",
};

/** Unassigned leads canvas is blank for this issue. */
export default async function UnassignedLeadsPage() {
  const blocked = await requireAdminPermission(canReadLeads);
  if (blocked) {
    return blocked;
  }
  return <BlankAdminPage />;
}
