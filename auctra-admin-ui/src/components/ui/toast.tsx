"use client";

import { X } from "lucide-react";
import { useToastStore } from "@/stores/toast-store";

const VARIANT_STYLES = {
  success: "border-success-200 bg-success-50 text-success-700",
  error: "border-error-200 bg-danger-surface text-error-700",
  info: "border-ink-300 bg-white text-ink-700",
} as const;

/** Fixed toast stack for action feedback. */
export function ToastViewport() {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);

  if (toasts.length === 0) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed top-[max(1rem,env(safe-area-inset-top))] right-4 left-4 z-[100] flex flex-col gap-2 sm:left-auto sm:w-96 sm:max-w-[calc(100vw-2rem)]"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`pointer-events-auto flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm shadow-lg ${VARIANT_STYLES[toast.variant]}`}
        >
          <p className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{toast.message}</p>
          <button
            type="button"
            onClick={() => dismiss(toast.id)}
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
            aria-label="Dismiss notification"
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
