import type { WebsiteState } from "@/lib/api/types/catalogue";
import type {
  AuctionStatus,
  CatalogueApprovalProgress,
} from "@/lib/api/types/review";

export function formatReserve(amount: string | null | undefined, currency?: string | null) {
  if (!amount) {
    return "—";
  }
  const value = Number.parseFloat(amount);
  if (!Number.isFinite(value)) {
    return amount;
  }
  const lakhs = value / 100000;
  if (lakhs >= 100) {
    return `₹${(lakhs / 100).toFixed(2)} Cr`;
  }
  if (lakhs >= 1) {
    return `₹${lakhs.toFixed(1)} L`;
  }
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: currency || "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatCatalogueDate(iso: string | null | undefined) {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatCatalogueTime(iso: string | null | undefined) {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatCatalogueDateTime(iso: string | null | undefined) {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  const day = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
  }).format(date);
  const time = formatCatalogueTime(iso);
  return time ? `${day}, ${time}` : day;
}

export function formatIndianRupees(
  amount: string | null | undefined,
  currency?: string | null,
) {
  if (!amount) {
    return "—";
  }
  const value = Number.parseFloat(amount);
  if (!Number.isFinite(value)) {
    return amount;
  }
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: currency || "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatRelativeAuction(iso: string | null | undefined, now = Date.now()) {
  if (!iso) {
    return "No upcoming";
  }
  const starts = Date.parse(iso);
  if (Number.isNaN(starts)) {
    return "—";
  }
  const days = Math.round((starts - now) / 86400000);
  if (days < 0) {
    return `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ago`;
  }
  if (days === 0) {
    return "Today";
  }
  return `in ${days} day${days === 1 ? "" : "s"}`;
}

export function formatUpdatedAt(iso: string, now = Date.now()) {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return "—";
  }
  const days = Math.floor((now - then) / 86400000);
  if (days <= 0) {
    return "Today";
  }
  if (days === 1) {
    return "Yesterday";
  }
  return formatCatalogueDate(iso);
}

export function websiteStateLabel(state: WebsiteState) {
  if (state === "PUBLISHED") {
    return "Published";
  }
  if (state === "REMOVED") {
    return "Unpublished";
  }
  return "Not published";
}

export function auctionStatusLabel(status: AuctionStatus) {
  if (status === "SCHEDULED") {
    return "Scheduled";
  }
  if (status === "OPEN") {
    return "Open";
  }
  if (status === "CLOSED") {
    return "Closed";
  }
  if (status === "CANCELLED") {
    return "Withdrawn";
  }
  return "Draft";
}

export function approvalLabel(progress: CatalogueApprovalProgress) {
  if (progress.total <= 0) {
    return "—";
  }
  return `${progress.completed} of ${progress.total}`;
}

export function displayOrDash(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "—";
}

export function formatArea(area: { value: string | null; unit: string | null } | null) {
  if (!area?.value) {
    return "—";
  }
  const unit =
    area.unit === "SQ_FT"
      ? "sq ft"
      : area.unit === "SQ_M"
        ? "sq m"
        : area.unit?.toLowerCase() ?? "";
  return `${Number(area.value).toLocaleString("en-IN")} ${unit}`.trim();
}
