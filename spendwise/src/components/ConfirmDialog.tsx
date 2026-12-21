"use client";

import { useEffect, useRef } from "react";

/**
 * Small centred confirmation. Cancel is focused first (the safe choice), Escape cancels,
 * Tab stays inside the dialog.
 */
export default function ConfirmDialog({
  title,
  body,
  confirmLabel,
  busy = false,
  busyLabel = "Deleting…",
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  busy?: boolean;
  busyLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (!busy) onCancel();
        return;
      }
      if (e.key !== "Tab" || !boxRef.current) return;
      const items = [...boxRef.current.querySelectorAll<HTMLElement>("button:not(:disabled)")];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true); // capture: runs before a parent drawer's Escape handler
    return () => document.removeEventListener("keydown", onKey, true);
  }, [busy, onCancel]);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-ink-900/40 px-4" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div
        ref={boxRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-body"
        className="w-full max-w-md animate-fade-up rounded-2xl border border-ink-200 bg-white p-5 shadow-xl"
      >
        <h2 id="confirm-title" className="text-base font-semibold text-ink-900">
          {title}
        </h2>
        <p id="confirm-body" className="mt-1.5 text-sm text-ink-500">
          {body}
        </p>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="h-10 rounded-xl border border-ink-200 bg-white text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="h-10 rounded-xl bg-red-600 text-sm font-semibold text-white transition hover:bg-red-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-200 disabled:bg-red-400"
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
