import { formatCatalogueDate } from "@/features/catalogue/lib/format";

export function approvalTone(status: string) {
  const upper = status.toUpperCase();
  if (upper === "APPROVED" || upper === "INHERITED") {
    return "approved";
  }
  if (upper === "REJECTED") {
    return "rejected";
  }
  if (upper === "CANCELLED") {
    return "changes_requested";
  }
  return "pending";
}

export function approvalStatusLabel(name: string, status: string) {
  const upper = status.toUpperCase();
  if (upper === "APPROVED" && name.toLowerCase().includes("property")) {
    return "Inherited";
  }
  if (upper === "APPROVED") {
    return "Approved";
  }
  if (upper === "REJECTED") {
    return "Rejected";
  }
  if (upper === "INHERITED") {
    return "Inherited";
  }
  if (upper === "CANCELLED") {
    return "Changes requested";
  }
  return "Pending";
}

export function approvalHint(
  name: string,
  status: string,
  decidedAt: string | null,
  propertyReference: string | null,
) {
  const label = approvalStatusLabel(name, status);
  if (label === "Inherited") {
    const granted = decidedAt ? formatCatalogueDate(decidedAt) : null;
    const from = propertyReference
      ? `From ${propertyReference}`
      : "From property";
    return granted ? `${from} · granted ${granted}` : from;
  }
  if (name.toLowerCase().includes("auction")) {
    return "Reserve, EMD and dates";
  }
  return undefined;
}
