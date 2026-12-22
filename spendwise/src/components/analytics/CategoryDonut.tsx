"use client";

import { useCategories } from "@/lib/categories-store";
import { useState } from "react";
import type { CategorySlice } from "@/lib/analytics";
import { formatVnd } from "@/lib/format";

// Green ramp, darkest = largest. The legend repeats every share as text, so colour is never the only cue.
const SHADES = ["#047857", "#10b981", "#34d399", "#6ee7b7", "#a7f3d0", "#d1fae5"];

const R = 52;
const C = 2 * Math.PI * R;

export default function CategoryDonut({ slices, total }: { slices: CategorySlice[]; total: number }) {
  const { nameOf } = useCategories();
  const [active, setActive] = useState<string | null>(null);

  let offset = 0;
  const arcs = slices.map((s, i) => {
    const len = total > 0 ? (s.amount / total) * C : 0;
    const arc = { ...s, color: SHADES[Math.min(i, SHADES.length - 1)], len, offset };
    offset += len;
    return arc;
  });
  const hovered = arcs.find((a) => a.category === active);

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
      <div className="relative h-44 w-44 shrink-0">
        <svg viewBox="0 0 128 128" className="h-full w-full -rotate-90" role="img" aria-label={`Spending by category, ${formatVnd(total)} in total`}>
          <circle cx="64" cy="64" r={R} fill="none" stroke="#e2e8f0" strokeWidth="16" />
          {arcs.map((a) => (
            <circle
              key={a.category}
              cx="64"
              cy="64"
              r={R}
              fill="none"
              stroke={a.color}
              strokeWidth={active === a.category ? 19 : 16}
              strokeDasharray={`${Math.max(0, a.len - (arcs.length > 1 ? 1.2 : 0))} ${C}`}
              strokeDashoffset={-a.offset}
              className="transition-all duration-200"
              onMouseEnter={() => setActive(a.category)}
              onMouseLeave={() => setActive(null)}
            />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          <span className="text-lg font-semibold leading-tight tabular-nums text-ink-900">{formatVnd(hovered ? hovered.amount : total)}</span>
          <span className="mt-0.5 text-[11px] text-ink-500">{hovered ? `${nameOf(hovered.category)} · ${hovered.share}%` : "Total expenses"}</span>
        </div>
      </div>

      <ul className="w-full min-w-0 space-y-1.5 text-[13px]">
        {arcs.map((a) => (
          <li
            key={a.category}
            tabIndex={0}
            onMouseEnter={() => setActive(a.category)}
            onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(a.category)}
            onBlur={() => setActive(null)}
            className={`flex items-center gap-2 rounded-md px-1.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-accent-200 ${active === a.category ? "bg-ink-100" : ""}`}
          >
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: a.color }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-ink-900">{nameOf(a.category)}</span>
            <span className="shrink-0 tabular-nums text-ink-700">{a.share}%</span>
            <span className="hidden w-24 shrink-0 text-right tabular-nums text-ink-500 sm:block">{formatVnd(a.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
