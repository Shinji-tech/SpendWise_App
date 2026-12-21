"use client";

import type { InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "inputMode"> & {
  /** Whole đồng, or null when empty. */
  value: number | null;
  onChange: (value: number | null) => void;
  /** Amber highlight: "the reader wasn't sure about this". */
  warn?: boolean;
  invalid?: boolean;
};

/** Digits only, shown with thousand separators ("1,250,000"), returned as a whole number. */
export default function MoneyInput({ value, onChange, warn, invalid, className = "", ...rest }: Props) {
  const border = invalid ? "border-red-400 bg-red-50/40" : warn ? "border-amber-400 bg-amber-50" : "border-ink-200 bg-white";
  return (
    <div className="relative">
      <input
        {...rest}
        inputMode="numeric"
        autoComplete="off"
        maxLength={15}
        value={value === null ? "" : value.toLocaleString("en-US")}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "");
          onChange(digits === "" ? null : Number(digits));
        }}
        aria-invalid={invalid || undefined}
        className={`h-10 w-full rounded-xl border px-3 pr-7 text-right text-sm tabular-nums text-ink-900 outline-none transition placeholder:text-ink-400 hover:border-ink-400 focus:border-accent-500 focus:ring-4 focus:ring-accent-100 disabled:bg-ink-100 disabled:text-ink-500 ${border} ${className}`}
      />
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-ink-500">đ</span>
    </div>
  );
}
