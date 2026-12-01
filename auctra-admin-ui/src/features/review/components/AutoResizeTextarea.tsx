"use client";

import { useEffect, useRef } from "react";

type AutoResizeTextareaProps = {
  value: string;
  disabled?: boolean;
  className?: string;
  "aria-invalid"?: boolean;
  onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => void;
  minRows?: number;
};

/** Grows with content — used for description and address on the review form. */
export function AutoResizeTextarea({
  value,
  disabled,
  className,
  onChange,
  minRows = 2,
  ...rest
}: AutoResizeTextareaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      rows={minRows}
      value={value}
      disabled={disabled}
      className={className}
      onChange={onChange}
      {...rest}
    />
  );
}
