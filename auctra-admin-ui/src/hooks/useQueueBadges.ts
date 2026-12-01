"use client";

import { useContext } from "react";
import {
  QueueBadgesContext,
  type QueueBadgesContextValue,
} from "@/components/layout/QueueBadgesProvider";

/**
 * Accesses the live queue badge counts and a function to trigger revalidation.
 */
export function useQueueBadges(): QueueBadgesContextValue {
  const context = useContext(QueueBadgesContext);
  if (!context) {
    throw new Error("useQueueBadges must be used within a QueueBadgesProvider");
  }
  return context;
}
