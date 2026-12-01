export type ReviewActivityItem = {
  id: string;
  action: string;
  scope: "PROPERTY" | "AUCTION" | "CASE";
  cycle: number | null;
  createdAt: string;
  actorName: string | null;
  groupName: string | null;
  reasonNote: string | null;
  changes: Array<{ path: string; before: unknown; after: unknown }>;
  documents: { added: number; removed: number } | null;
};

export type ReviewActivityPage = {
  items: ReviewActivityItem[];
  total: number;
  nextCursor: string | null;
};
