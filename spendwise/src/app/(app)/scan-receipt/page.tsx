"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useShell } from "@/components/AppShell";
import Alert from "@/components/Alert";
import { ScanIcon } from "@/components/app-icons";
import { SpinnerIcon } from "@/components/icons";
import { ApiClientError } from "@/lib/api";
import { CATEGORY_LABEL, ACCOUNT_LABEL } from "@/lib/data";
import { formatBytes, formatDate, formatVnd } from "@/lib/format";
import { readerStatus, scanReceipt, type ReaderStatus, type ReceiptSuggestion } from "@/lib/ocr";

const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";

const STATUS_TEXT: Record<ReaderStatus | "checking", { label: string; dot: string }> = {
  checking: { label: "Checking the receipt reader…", dot: "bg-ink-400" },
  ready: { label: "Receipt reader ready", dot: "bg-emerald-500" },
  loading: { label: "Receipt reader is starting (first start can take a few minutes)", dot: "bg-amber-500" },
  error: { label: "Receipt reader has a problem", dot: "bg-red-500" },
  offline: { label: "Receipt reader is offline", dot: "bg-red-500" },
};

function Row({ label, value, missing }: { label: string; value: string | null; missing?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-ink-100 py-2 last:border-0">
      <dt className="text-sm text-ink-500">{label}</dt>
      <dd className={`text-right text-sm font-semibold ${value ? "text-ink-900" : "text-amber-600"}`}>{value ?? missing ?? "Not found"}</dd>
    </div>
  );
}

export default function ScanReceiptPage() {
  const { openScanned } = useShell();
  const inputRef = useRef<HTMLInputElement>(null);
  const [reader, setReader] = useState<ReaderStatus | "checking">("checking");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReceiptSuggestion | null>(null);
  const [dragging, setDragging] = useState(false);

  const checkReader = useCallback(async () => setReader(await readerStatus()), []);
  useEffect(() => {
    void checkReader();
  }, [checkReader]);

  // Poll while the models are still loading.
  useEffect(() => {
    if (reader !== "loading") return;
    const id = setInterval(() => void checkReader(), 4000);
    return () => clearInterval(id);
  }, [reader, checkReader]);

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const choose = useCallback((f: File | undefined | null) => {
    if (!f) return;
    setResult(null);
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) && !/\.(jpe?g|png|webp)$/i.test(f.name)) {
      setFile(null);
      return setError("Use a JPG, PNG or WEBP photo of the receipt.");
    }
    if (f.size > MAX_BYTES) {
      setFile(null);
      return setError("That photo is larger than 10 MB.");
    }
    setError(null);
    setFile(f);
  }, []);

  // Pasting a screenshot or copied image also works.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const img = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (img) choose(img);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [choose]);

  async function read() {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await scanReceipt(file));
      void checkReader();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't read the receipt. Please try again.");
      void checkReader();
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setFile(null);
    setResult(null);
    setError(null);
  }

  const status = STATUS_TEXT[reader];

  return (
    <div className="mx-auto max-w-3xl py-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Scan receipt</h1>
          <p className="mt-1 text-sm text-ink-500">Take or upload a photo and SpendWise fills in the transaction for you to check.</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-ink-200 bg-white px-3 py-1 text-xs text-ink-700" role="status">
          <span className={`h-2 w-2 rounded-full ${status.dot}`} aria-hidden="true" />
          {status.label}
        </span>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {/* Photo */}
        <div className="rounded-2xl border border-ink-200 bg-white p-4">
          <input ref={inputRef} type="file" accept={ACCEPT} className="hidden" aria-label="Receipt photo" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
          {preview && file ? (
            <div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={preview} alt="Receipt preview" className="mx-auto max-h-80 w-auto rounded-lg border border-ink-200 object-contain" />
              <p className="mt-2 truncate text-center text-xs text-ink-500">
                {file.name} · {formatBytes(file.size)}
              </p>
              <div className="mt-3 grid grid-cols-[1fr_auto] gap-2">
                <button
                  type="button"
                  onClick={() => void read()}
                  disabled={busy}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:bg-accent-400"
                >
                  {busy && <SpinnerIcon />}
                  {busy ? "Reading receipt…" : result ? "Read again" : "Read receipt"}
                </button>
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                  className="h-10 rounded-xl border border-ink-200 bg-white px-3 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:opacity-60"
                >
                  Change
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                choose(e.dataTransfer.files?.[0]);
              }}
              className={`flex h-72 w-full flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 text-center transition focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 ${
                dragging ? "border-accent-500 bg-accent-50" : "border-ink-200 hover:border-accent-400 hover:bg-accent-50/50"
              }`}
            >
              <ScanIcon className="h-9 w-9 text-accent-600" />
              <span className="mt-3 text-sm font-semibold text-ink-900">Choose a receipt photo</span>
              <span className="mt-1 text-xs text-ink-500">Drop it here, paste it, or click · JPG, PNG or WEBP · up to 10 MB</span>
            </button>
          )}
          <p className="mt-3 text-xs text-ink-500">Tip: lay the receipt flat, in good light, with the whole paper in the photo.</p>
        </div>

        {/* Result */}
        <div className="rounded-2xl border border-ink-200 bg-white p-4">
          <h2 className="text-sm font-semibold text-ink-900">What the reader found</h2>
          {error && (
            <div className="mt-3">
              <Alert tone="error">{error}</Alert>
            </div>
          )}
          {busy && (
            <p className="mt-4 text-sm text-ink-500" role="status">
              Reading your receipt… this can take up to a minute, longer the very first time while the models load.
            </p>
          )}
          {!busy && !result && !error && <p className="mt-4 text-sm text-ink-500">Pick a photo and press “Read receipt”. Nothing is saved until you confirm.</p>}

          {result && !busy && (
            <div className="mt-2">
              <dl>
                <Row label="Merchant" value={result.title} />
                <Row label="Total" value={result.amount ? formatVnd(result.amount) : null} />
                <Row label="Date" value={result.date ? formatDate(result.date) : null} />
                <Row label="Category" value={result.category ? CATEGORY_LABEL[result.category] : null} missing="Choose it next" />
                <Row label="Account" value={result.account ? ACCOUNT_LABEL[result.account] : null} missing="Choose it next" />
                <Row label="Items read" value={String(result.itemCount)} />
              </dl>
              {result.flags.length > 0 && (
                <div className="mt-3">
                  <Alert tone="info">
                    <p className="font-medium">Please double-check:</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {result.flags.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  </Alert>
                </div>
              )}
              <div className="mt-4 grid grid-cols-[1fr_auto] gap-2">
                <button
                  type="button"
                  onClick={() => file && openScanned({ suggestion: result, file })}
                  className="h-10 rounded-xl bg-accent-600 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
                >
                  Review &amp; save
                </button>
                <button
                  type="button"
                  onClick={reset}
                  className="h-10 rounded-xl border border-ink-200 bg-white px-3 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200"
                >
                  Scan another
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
