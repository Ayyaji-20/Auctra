"use server";
import { listCatalogueWorkflow } from "@/lib/api/resources/catalogue-workflow";
import { workflowQuery } from "@/features/catalogue/lib/workflow";
import {
  parsePropertyCatalogueParams,
  parseAuctionCatalogueParams,
} from "@/features/catalogue/lib/params";
export async function getPropertiesCount(formData: FormData): Promise<number> {
  const params = parsePropertyCatalogueParams(
    Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)])),
  );
  return (
    (
      await listCatalogueWorkflow("properties", {
        ...workflowQuery(params),
        cursor: undefined,
        limit: "0",
      })
    ).total ?? 0
  );
}
export async function getAuctionsCount(formData: FormData): Promise<number> {
  const params = parseAuctionCatalogueParams(
    Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)])),
  );
  return (
    (
      await listCatalogueWorkflow("auctions", {
        ...workflowQuery(params),
        cursor: undefined,
        limit: "0",
      })
    ).total ?? 0
  );
}
