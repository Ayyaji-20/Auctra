import type { Metadata } from "next";
import { BlankAdminPage } from "@/components/shared/BlankAdminPage";
import { requireAdminPermission } from "@/components/shared/requireAdminPermission";
import { canReadLeads } from "@/lib/auth/permissions";

export const metadata: Metadata = {
  title: "Leads",
};

/** Leads canvas is blank for this issue. */
export default async function LeadsPage() {
  const blocked = await requireAdminPermission(canReadLeads);
  if (blocked) {
    return blocked;
  }
  return <BlankAdminPage />;
}
