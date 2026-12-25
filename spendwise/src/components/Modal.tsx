"use client";

import { useEffect, useId, useRef, type FormEvent, type ReactNode } from "react";
import { CloseIcon } from "./app-icons";

type Props = {
  title: string;
  description?: string;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  /** True while a saving request runs: the backdrop no longer closes the dialog. */
  busy?: boolean;
  /** True while another dialog sits on top (e.g. a delete confirmation): Escape/Tab belong to that one. */
  suspended?: boolean;
  /** Selector for the field that gets focus on open. Defaults to the first input/select. */
  initialFocus?: string;
  /** Override the panel classes when preserving a dialog's existing layout. */
  className?: string;
  children: ReactNode;
};

/**
 * A centred form dialog (bottom sheet on phones): focus moves in on open and back to the opener on close,
 * Escape closes, Tab stays inside.
 */
export default function Modal({ title, description, onClose, onSubmit, busy, suspended, initialFocus, className, children }: Props) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const suspendedRef = useRef(false);
  suspendedRef.current = !!suspended;
  // What had focus when the dialog opened (the button that opened it), read during the first render.
  const openerRef = useRef<HTMLElement | null | undefined>(undefined);
  if (openerRef.current === undefined) openerRef.current = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);

  useEffect(() => {
    const opener = openerRef.current;
    const el = formRef.current;
    (el?.querySelector<HTMLElement>(initialFocus ?? "input:not([disabled]), select:not([disabled])") ?? el?.querySelector<HTMLElement>("button"))?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (suspendedRef.current) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === "Tab" && formRef.current) {
        const els = [...formRef.current.querySelectorAll<HTMLElement>("button, input, select, textarea, [href]")].filter((n) => !n.hasAttribute("disabled"));
        if (!els.length) return;
        const first = els[0];
        const last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center">
      <div className="absolute inset-0 bg-ink-900/40" onClick={() => !busy && onClose()} aria-hidden="true" />
      <form
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-title`}
        noValidate
        onSubmit={onSubmit}
        className={className ?? "relative max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-6 shadow-xl sm:rounded-2xl"}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id={`${uid}-title`} className="text-lg font-semibold text-ink-900">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-sm text-ink-500">{description}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-ink-500 hover:bg-ink-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400">
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>
        {children}
      </form>
    </div>
  );
}
