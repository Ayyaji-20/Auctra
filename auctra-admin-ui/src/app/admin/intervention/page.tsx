import { BlankAdminPage } from "@/components/shared/BlankAdminPage";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Needs intervention",
};

/** Temporary empty page until the intervention workflow is implemented. */
export default function InterventionPage() {
 return <BlankAdminPage/>
}
