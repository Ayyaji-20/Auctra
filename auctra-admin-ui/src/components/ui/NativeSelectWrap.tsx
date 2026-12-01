"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "cn";

type MenuOption = { value: string; label: string; disabled: boolean };

type OpenMenu = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  value: string;
  options: MenuOption[];
};

/**
 * Chevron overlay for a native select. The options list matches the review,
 * property, and auction filter menus: the current choice is bottle green.
 * The browser menu is not used, because inside the record frame it opens
 * away from the field and paints the selection grey.
 */
export function NativeSelectWrap({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  useEffect(() => {
    if (!menu) return;
    function close(event: Event) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setMenu(null);
    }
    function onScroll(event: Event) {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      setMenu(null);
    }
    document.addEventListener("mousedown", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [menu]);

  function openMenu() {
    const select = rootRef.current?.querySelector("select");
    if (!select || select.disabled) return;
    const rect = select.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const flip = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.min(
      280,
      Math.max(120, (flip ? spaceAbove : spaceBelow) - 12),
    );
    setMenu({
      top: flip ? Math.max(8, rect.top - maxHeight - 4) : rect.bottom + 4,
      left: Math.max(8, rect.left),
      width: rect.width,
      maxHeight,
      value: select.value,
      options: [...select.options].map((option) => ({
        value: option.value,
        label: option.label,
        disabled: option.disabled,
      })),
    });
  }

  function choose(value: string) {
    const select = rootRef.current?.querySelector("select");
    if (!select) return;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )?.set;
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    setMenu(null);
  }

  return (
    <div
      ref={rootRef}
      className={cn("relative", className)}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={(event) => {
        event.preventDefault();
        if (menu) setMenu(null);
        else openMenu();
      }}
    >
      {children}
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 z-10 size-3.5 -translate-y-1/2 text-ink-500"
      />
      {menu
        ? createPortal(
            <div
              ref={menuRef}
              data-field-select-menu
              style={{
                position: "fixed",
                top: menu.top,
                left: menu.left,
                width: menu.width,
                maxHeight: menu.maxHeight,
              }}
              onMouseDown={(event) => event.stopPropagation()}
              className="z-40 overflow-y-auto rounded-xl border border-ink-200 bg-white p-1 shadow-[0_10px_25px_rgba(0,0,0,0.1)]"
            >
              {menu.options.map((option) => {
                const selected = option.value === menu.value;
                return (
                  <button
                    key={option.value || "empty"}
                    type="button"
                    disabled={option.disabled}
                    onClick={(event) => {
                      event.stopPropagation();
                      choose(option.value);
                    }}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition-colors disabled:opacity-50",
                      selected
                        ? "bg-brand/5 font-semibold text-brand"
                        : "text-ink-700 hover:bg-brand/10 hover:text-brand",
                    )}
                  >
                    <span className="pr-4">{option.label}</span>
                    {selected ? (
                      <Check className="size-4 shrink-0 text-brand" />
                    ) : null}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
