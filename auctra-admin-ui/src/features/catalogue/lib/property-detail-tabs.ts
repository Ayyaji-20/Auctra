export type PropertyDetailTab = "overview" | "auctions" | "media" | "activity";

export type PropertyDetailTabCounts = {
  auctions: number;
  media: number;
};

export const PROPERTY_DETAIL_TABS: Array<{
  id: PropertyDetailTab;
  label: string;
  countKey?: keyof PropertyDetailTabCounts;
}> = [
  { id: "overview", label: "Overview" },
  { id: "auctions", label: "Auctions", countKey: "auctions" },
  { id: "media", label: "Images & documents", countKey: "media" },
];
