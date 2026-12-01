export type AuctionDetailTab = "overview" | "approvals" | "leads" | "media" | "activity";

export type AuctionDetailTabCounts = {
  approvalCompleted: number;
  approvalTotal: number;
  leads: number;
};

export const AUCTION_DETAIL_TABS: Array<{
  id: AuctionDetailTab;
  label: string;
}> = [
  { id: "overview", label: "Overview" },
  { id: "approvals", label: "Approvals" },
  { id: "leads", label: "Leads" },
];
