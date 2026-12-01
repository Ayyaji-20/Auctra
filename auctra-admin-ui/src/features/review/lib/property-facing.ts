export const PROPERTY_FACING_OPTIONS = [
  { code: "N", label: "North" },
  { code: "NE", label: "North-East" },
  { code: "E", label: "East" },
  { code: "SE", label: "South-East" },
  { code: "S", label: "South" },
  { code: "SW", label: "South-West" },
  { code: "W", label: "West" },
  { code: "NW", label: "North-West" },
] as const;

const FACING_CODES = new Set(
  PROPERTY_FACING_OPTIONS.map((option) => option.code),
);

const FACING_LABEL_TO_CODE = new Map(
  PROPERTY_FACING_OPTIONS.map(({ code, label }) => [
    label.toUpperCase().replace(/[_\s]+/g, "-"),
    code,
  ]),
);

/** Converts stored legacy labels to the enum code used by the API. */
export function normalizePropertyFacing(value: string) {
  const normalized = value
    .trim()
    .toUpperCase()
    .replace(/[_\s]+/g, "-");
  if (
    FACING_CODES.has(
      normalized as (typeof PROPERTY_FACING_OPTIONS)[number]["code"],
    )
  ) {
    return normalized;
  }
  return FACING_LABEL_TO_CODE.get(normalized) ?? "";
}

/** Full direction name used in read-only property details. */
export function propertyFacingLabel(value: string | null | undefined) {
  const raw = value?.trim();
  if (!raw) {
    return null;
  }
  const code = normalizePropertyFacing(raw);
  const match = PROPERTY_FACING_OPTIONS.find((option) => option.code === code);
  return match?.label ?? raw;
}
