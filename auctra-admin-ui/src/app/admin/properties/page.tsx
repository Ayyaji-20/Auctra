import type { Metadata } from "next";
import { PropertiesListPage } from "@/features/properties/components/PropertiesListPage";
export const metadata: Metadata = { title: "Properties" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <PropertiesListPage raw={await searchParams} />
  );
}
