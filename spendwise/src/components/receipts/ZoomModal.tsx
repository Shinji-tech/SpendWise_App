"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { CloseIcon } from "../app-icons";

const LEVELS = [1, 1.5, 2, 3];

/** Full-screen look at a receipt with zoom in/out. Escape or the backdrop closes it. */
export default function ZoomModal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const [level, setLevel] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const btn =
    "h-9 min-w-9 rounded-lg border border-ink-200 bg-white px-2.5 text-sm font-semibold text-accent-600 hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:text-ink-400 disabled:hover:bg-white";

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-ink-900/70" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-center justify-between gap-3 bg-white px-4 py-2.5">
        <p className="truncate text-sm font-semibold text-ink-900">{title}</p>
        <div className="flex items-center gap-2">
          <button type="button" className={btn} onClick={() => setLevel((l) => Math.max(0, l - 1))} disabled={level === 0} aria-label="Zoom out">
            −
          </button>
          <span className="w-12 text-center text-xs tabular-nums text-ink-700" aria-live="polite">
            {Math.round(LEVELS[level] * 100)}%
          </span>
          <button type="button" className={btn} onClick={() => setLevel((l) => Math.min(LEVELS.length - 1, l + 1))} disabled={level === LEVELS.length - 1} aria-label="Zoom in">
            +
          </button>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="ml-1 rounded-lg p-1.5 text-ink-500 hover:bg-ink-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400">
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-auto p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="mx-auto w-fit origin-top transition-transform" style={{ transform: `scale(${LEVELS[level]})`, marginBottom: `${(LEVELS[level] - 1) * 60}vh` }}>
          {children}
        </div>
      </div>
    </div>
  );
}
