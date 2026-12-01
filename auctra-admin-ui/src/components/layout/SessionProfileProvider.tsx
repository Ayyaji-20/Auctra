"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { SessionProfile } from "@/lib/api/types/session";

const SessionProfileContext = createContext<SessionProfile | null>(null);

/** The signed-in operator as loaded by the admin layout on this request. */
export function SessionProfileProvider({
  profile,
  children,
}: {
  profile: SessionProfile;
  children: ReactNode;
}) {
  return (
    <SessionProfileContext.Provider value={profile}>
      {children}
    </SessionProfileContext.Provider>
  );
}

export function useSessionProfile(): SessionProfile | null {
  return useContext(SessionProfileContext);
}
