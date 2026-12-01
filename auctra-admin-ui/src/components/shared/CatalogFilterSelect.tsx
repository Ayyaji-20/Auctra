"use client";

import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Label } from "@/components/ui/label";
import { ChevronDown, Check } from "lucide-react";

type CatalogFilterSelectProps = {
  id: string;
  name: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  className?: string;
  autoSubmit?: boolean;
  onChange?: (value: string) => void;
};

/** Labelled dropdown for catalogue list filters. */
export function CatalogFilterSelect({
  id,
  name,
  label,
  value: initialValue,
  options,
  className,
  autoSubmit = true,
  onChange,
}: CatalogFilterSelectProps) {
  const [value, setValue] = useState(initialValue);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [bounds, setBounds] = useState({ 
    top: 0, 
    bottom: 0, 
    left: 0, 
    right: 0,
    width: 0, 
    flip: false, 
    alignRight: false,
    maxHeight: 240 
  });

  useEffect(() => {
    setValue(initialValue);
  }, [initialValue]);

  useEffect(() => {
    // Removed dynamic layout calculations from post-render effect

    function onClick(event: MouseEvent) {
      if (
        !containerRef.current?.contains(event.target as Node) &&
        !(event.target instanceof Element && event.target.closest("#catalog-dropdown-portal"))
      ) {
        setOpen(false);
      }
    }
    
    function onScroll(event: Event) {
      if (event.target instanceof Element && event.target.closest("#catalog-dropdown-portal")) return;
      setOpen(false);
    }
    
    if (open) {
      document.addEventListener("mousedown", onClick);
      window.addEventListener("scroll", onScroll, { capture: true, passive: true });
      window.addEventListener("resize", onScroll, { passive: true });
    }
    
    return () => {
      document.removeEventListener("mousedown", onClick);
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  function handleSelect(newValue: string) {
    if (newValue === value) {
      setOpen(false);
      return;
    }
    setValue(newValue);
    setOpen(false);
    
    // Defer form operations until React has updated the hidden input value
    setTimeout(() => {
      if (onChange) {
        onChange(newValue);
      }
      if (autoSubmit && inputRef.current?.form) {
        inputRef.current.form.requestSubmit();
      }
    }, 0);
  }

  function handleToggle() {
    if (!open && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      
      const flip = spaceBelow < 250 && spaceAbove > spaceBelow;
      const alignRight = rect.left > window.innerWidth / 2;

      setBounds({
        bottom: flip ? window.innerHeight - rect.top : 0,
        top: flip ? 0 : rect.bottom,
        left: rect.left,
        right: window.innerWidth - rect.right,
        width: rect.width,
        flip,
        alignRight,
        maxHeight: flip ? Math.max(100, rect.top - 16) : Math.max(100, spaceBelow - 16)
      });
    }
    setOpen((v) => !v);
  }

  const selectedLabel = options.find((o) => o.value === value)?.label || "Select...";

  return (
    <div className={className} ref={containerRef}>
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <div className="relative">
        <input ref={inputRef} type="hidden" name={name} value={value} />
        <button
          id={id}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={handleToggle}
          className={`flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-ink-300 bg-white px-3 text-left text-sm text-ink-700 shadow-sm focus:border-brand focus:outline-none`}
        >
          <span className="truncate">{selectedLabel}</span>
          <ChevronDown className={`size-4 shrink-0 text-ink-500 transition-transform duration-200 ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
        
        {open && typeof document !== "undefined"
          ? createPortal(
              <div 
                id="catalog-dropdown-portal"
                style={{ 
                  position: "fixed", 
                  bottom: bounds.flip ? bounds.bottom + 4 : undefined,
                  top: bounds.flip ? undefined : bounds.top + 4,
                  left: bounds.alignRight ? undefined : Math.max(8, bounds.left), 
                  right: bounds.alignRight ? Math.max(8, bounds.right) : undefined,
                  minWidth: bounds.width,
                  width: "max-content",
                  maxWidth: "min(24rem, calc(100vw - 24px))",
                  maxHeight: bounds.maxHeight
                }} 
                className={`z-[9999] overflow-y-auto rounded-xl border border-ink-200 bg-white p-1 shadow-[0_10px_25px_rgba(0,0,0,0.1)] outline-none pointer-events-auto animate-in fade-in zoom-in-95 duration-100 ${bounds.flip ? "origin-bottom" : "origin-top"}`}
              >
                <ul role="listbox" className="flex flex-col">
                  {options.map((option) => {
                    const selected = option.value === value;
                    return (
                      <li key={option.value || "any"}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => handleSelect(option.value)}
                          className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm text-left transition-colors ${
                            selected 
                              ? "bg-brand/5 text-brand font-semibold" 
                              : "text-ink-700 hover:bg-brand/10 hover:text-brand"
                          }`}
                        >
                          <span className="whitespace-nowrap pr-4">{option.label}</span>
                          {selected ? <Check className="size-4 shrink-0 text-brand" /> : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>,
              document.getElementById("catalog-mobile-portal-root") || document.body,
            )
          : null}
      </div>
    </div>
  );
}
