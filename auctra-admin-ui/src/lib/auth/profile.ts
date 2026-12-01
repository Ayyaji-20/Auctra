import type { SessionProfile } from "@/lib/api/types/session";

const GROUP_ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: "Super admin",
  PROPERTY_OPERATIONS: "Property operations",
  REVIEWER: "Reviewer",
  PUBLISHER: "Publisher",
  BANK: "Bank approver",
  LEGAL: "Legal approver",
  FINANCE: "Finance approver",
  HOD: "Approver",
};

const ROLE_PRIORITY = [
  "SUPER_ADMIN",
  "PROPERTY_OPERATIONS",
  "REVIEWER",
  "BANK",
  "LEGAL",
  "FINANCE",
  "HOD",
  "PUBLISHER",
] as const;

/** Builds two-letter initials from a display name. */
export function deriveInitials(displayName: string) {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "??";
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

function formatGroupCode(code: string) {
  return GROUP_ROLE_LABELS[code] ?? code.replaceAll("_", " ").toLowerCase();
}

/** Maps group memberships to a short role label for the sidebar. */
export function deriveRoleLabel(groupCodes: string[]) {
  if (groupCodes.length === 0) {
    return "Operator";
  }
  for (const code of ROLE_PRIORITY) {
    if (groupCodes.includes(code)) {
      return formatGroupCode(code);
    }
  }
  return formatGroupCode(groupCodes[0] ?? "");
}

/** Sidebar/greeting profile built from the live `/auth/me` response. */
export function toSessionProfile(input: {
  email: string;
  displayName: string;
  groupCodes: string[];
  permissions: string[];
}): SessionProfile {
  return {
    email: input.email,
    displayName: input.displayName,
    roleLabel: deriveRoleLabel(input.groupCodes),
    initials: deriveInitials(input.displayName),
    permissions: input.permissions,
    groupCodes: input.groupCodes,
  };
}
