import type { ReactNode } from "react";
import { cn } from "cn";

type RecordScreenLayoutProps = {
  header: ReactNode;
  footer?: ReactNode;
  bodyClassName?: string;
  children: ReactNode;
};

/**
 * Frame for review, property and auction records. Desktop: fixed header and footer,
 * the body scrolls. Mobile: the whole screen scrolls so a long title does not eat the
 * viewport; only the breadcrumb row and the footer stay pinned.
 */
export function RecordScreenLayout({
  header,
  footer,
  bodyClassName,
  children,
}: RecordScreenLayoutProps) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain md:overflow-hidden md:overscroll-auto">
      {header}
      <div
        className={cn(
          "min-h-0 min-w-0 flex-none overflow-visible overscroll-contain md:flex-1 md:overflow-y-auto",
          bodyClassName,
        )}
      >
        {children}
      </div>
      {footer}
    </div>
  );
}
