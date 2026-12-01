import type { ReviewDraftValues } from "@/features/review/lib/draft";

type DraftKey = keyof ReviewDraftValues;

export function changedDraftKeys(
  from: ReviewDraftValues,
  to: ReviewDraftValues,
): DraftKey[] {
  return (Object.keys(to) as DraftKey[]).filter((key) => from[key] !== to[key]);
}

export type DraftRebase =
  | { kind: "adopt"; values: ReviewDraftValues }
  | { kind: "keep" }
  | { kind: "conflict"; mine: DraftKey[]; overlap: DraftKey[] };

/**
 * Decides what to do when the server draft moves from `base` to `next`
 * while the operator holds `values` edited on top of `base`.
 */
export function rebaseDraft(
  base: ReviewDraftValues,
  values: ReviewDraftValues,
  next: ReviewDraftValues,
): DraftRebase {
  const theirs = changedDraftKeys(base, next);
  if (!theirs.length) return { kind: "keep" };
  const mine = changedDraftKeys(base, values);
  if (!mine.length) return { kind: "adopt", values: next };
  return {
    kind: "conflict",
    mine,
    overlap: mine.filter(
      (key) => theirs.includes(key) && values[key] !== next[key],
    ),
  };
}

/** The newer server draft with only the operator's own edits laid on top. */
export function keepMyEdits(
  base: ReviewDraftValues,
  values: ReviewDraftValues,
  next: ReviewDraftValues,
): ReviewDraftValues {
  const result = { ...next };
  for (const key of changedDraftKeys(base, values)) result[key] = values[key];
  return result;
}
