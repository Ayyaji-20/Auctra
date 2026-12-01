import type { Metadata } from "next";
import { AuctionsListPage } from "@/features/auctions/components/AuctionsListPage";
export const metadata: Metadata = { title: "Auctions" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <AuctionsListPage raw={await searchParams} />;
}
