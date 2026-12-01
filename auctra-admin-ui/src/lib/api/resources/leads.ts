import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { Paginated } from "@/lib/api/types/common";

export type LeadSummary = {
  id: string;
};

/** Lists operations leads (stub returns empty today). */
export async function listLeads(): Promise<Paginated<LeadSummary>> {
  return apiRequestAuthed("/api/v1/operations/leads");
}
