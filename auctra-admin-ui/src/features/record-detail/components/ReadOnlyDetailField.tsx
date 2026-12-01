import type { ReactNode } from "react";
import { displayOrDash } from "@/features/catalogue/lib/format";

type ReadOnlyDetailFieldProps = {
  label: string;
  value: string | null | undefined;
  hint?: string;
  action?: ReactNode;
};

/** Label + value pair for catalogue detail screens. */
export function ReadOnlyDetailField({
  label,
  value,
  hint,
  action,
}: ReadOnlyDetailFieldProps) {
  const shown = displayOrDash(value);
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-medium tracking-wide text-ink-500 uppercase">
        {label}
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="min-w-0 text-sm [overflow-wrap:anywhere] text-ink-800">
          {shown === "—" ? <span className="text-ink-400">—</span> : shown}
        </span>
        {action}
      </div>
      {hint ? <p className="mt-0.5 text-xs text-ink-500">{hint}</p> : null}
    </div>
  );
}
