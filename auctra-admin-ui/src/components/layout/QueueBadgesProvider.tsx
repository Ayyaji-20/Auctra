"use client";

import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import useSWR from "swr";
import type { AdminQueueBadges } from "@/config/navigation";
import type { QueueBadgesResult } from "@/config/navigation";

export type QueueBadgesContextValue = {
  badges: AdminQueueBadges;
  refreshBadges: () => Promise<void>;
  isRefreshing: boolean;
};

export const QueueBadgesContext = createContext<QueueBadgesContextValue | null>(
  null,
);

const QUEUE_COUNTS_ENDPOINT = "/api/admin/queue-counts";

const ALL_BADGE_KEYS: Array<keyof AdminQueueBadges> = [
  "review",
  "properties",
  "auctions",
  "intervention",
  "unassignedLeads",
];

async function queueCountsFetcher(url: string): Promise<QueueBadgesResult> {
  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
  });

  if (res.status === 401) {
    const error = new Error("Authentication required");
    (error as { status?: number }).status = 401;
    throw error;
  }

  if (!res.ok) {
    const error = new Error(`Failed to load queue counts: ${res.status}`);
    (error as { status?: number }).status = res.status;
    throw error;
  }

  return (await res.json()) as QueueBadgesResult;
}

export function mergeBadges(
  prevBadges: AdminQueueBadges,
  result: QueueBadgesResult,
): AdminQueueBadges {
  const next: AdminQueueBadges = {};
  const unavailableSet = new Set(result.unavailable ?? []);

  for (const key of ALL_BADGE_KEYS) {
    const freshVal = result.badges?.[key];
    const isUnavailable = unavailableSet.has(key);

    if (
      typeof freshVal === "number" &&
      Number.isInteger(freshVal) &&
      freshVal >= 0
    ) {
      // Successful count replaces previous value, including zero
      next[key] = freshVal;
    } else if (isUnavailable) {
      // Temporarily unavailable count keeps its previous valid value if it existed
      if (typeof prevBadges[key] === "number" && prevBadges[key]! >= 0) {
        next[key] = prevBadges[key];
      }
    }
    // Omitted from badges and unavailable means not applicable -> removed
  }

  return next;
}

type QueueBadgesProviderProps = {
  children: ReactNode;
  initialResult: QueueBadgesResult;
};

export function QueueBadgesProvider({
  children,
  initialResult,
}: QueueBadgesProviderProps) {
  const [badges, setBadges] = useState<AdminQueueBadges>(() => {
    return mergeBadges({}, initialResult);
  });

  useEffect(() => {
    setBadges(mergeBadges({}, initialResult));
  }, [initialResult]);

  const { mutate, isValidating } = useSWR<QueueBadgesResult>(
    null,
    queueCountsFetcher,
    {
      fallbackData: initialResult,
      revalidateOnMount: false,
      revalidateIfStale: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      refreshInterval: 0,
    },
  );

  const refreshBadges = useCallback(async () => {
    try {
      await mutate();
    } catch (error) {
      // Self-contained: failures do not produce unhandled rejections or block callers
      console.warn("Failed to refresh badges:", error);
    }
  }, [mutate]);

  const value = useMemo<QueueBadgesContextValue>(
    () => ({
      badges,
      refreshBadges,
      isRefreshing: isValidating,
    }),
    [badges, refreshBadges, isValidating],
  );

  return (
    <QueueBadgesContext.Provider value={value}>
      {children}
    </QueueBadgesContext.Provider>
  );
}
