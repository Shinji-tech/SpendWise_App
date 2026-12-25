"use client";

import { isImageFile, isPdfFile, MAX_RECEIPT_BYTES, MAX_RECEIPT_MB, shrinkReceiptImage, tooBigMessage } from "@/lib/receiptFile";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShell } from "@/components/AppShell";
import { FileIcon, ScanIcon } from "@/components/app-icons";
import { ApiClientError } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { readerStatus, scanReceipt, type ReaderStatus, type ScanHandle } from "@/lib/ocr";
import { useTransactions } from "@/lib/store";

const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf";

const READER: Record<ReaderStatus | "checking", { label: string; dot: string }> = {
  checking: { label: "Checking the receipt reader…", dot: "bg-ink-400" },
  ready: { label: "Receipt reader ready", dot: "bg-emerald-500" },
  loading: { label: "Receipt reader is starting (the first start can take a few minutes)", dot: "bg-amber-500" },
  error: { label: "Receipt reader has a problem", dot: "bg-red-500" },
  offline: { label: "Receipt reader is offline", dot: "bg-red-500" },
};

const STEPS = [
  { title: "Capture or upload", text: "Include the merchant name, date, items and total." },
  { title: "Review extracted details", text: "We highlight uncertain fields for you to check." },
  { title: "Confirm and save", text: "Nothing is posted until you confirm it." },
];

type Phase =
  | { kind: "idle" }
  | { kind: "processing"; file: File; upload: number }
  | { kind: "failed"; file: File; message: string; unreadable: boolean }
  | { kind: "pdf"; file: File };

const card = "rounded-2xl border border-ink-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const primaryBtn =
  "inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-accent-600 px-4 text-sm font-semibold text-white transition hover:bg-accent-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200 disabled:bg-accent-400";
const outlineBtn =
  "inline-flex h-10 items-center justify-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold text-accent-600 transition hover:bg-accent-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-accent-200";

export default function ScanReceiptPage() {
  const router = useRouter();
  const { openScanned } = useShell();
  const { reload } = useTransactions();
  const inputRef = useRef<HTMLInputElement>(null);
  const scanRef = useRef<ScanHandle | null>(null);
  const [reader, setReader] = useState<ReaderStatus | "checking">("checking");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const checkReader = useCallback(async () => setReader(await readerStatus()), []);
  useEffect(() => {
    void checkReader();
  }, [checkReader]);
  useEffect(() => {
    if (reader !== "loading") return;
    const id = setInterval(() => void checkReader(), 4000);
    return () => clearInterval(id);
  }, [reader, checkReader]);

  // Leaving the page cancels a scan in progress, so nothing is created behind the user's back.
  useEffect(() => () => scanRef.current?.cancel(), []);

  const start = useCallback(
    async (file: File) => {
      setPhase({ kind: "processing", file, upload: 0 });
      const handle = scanReceipt(file, (upload) =>
        setPhase((p) => (p.kind === "processing" && p.file === file ? { ...p, upload } : p)),
      );
      scanRef.current = handle;
      try {
        const draft = await handle.result;
        scanRef.current = null;
        await reload(); // so the new draft is in the list
        router.push(`/scan-receipt/${draft.id}`);
      } catch (err) {
        scanRef.current = null;
        if (err instanceof ApiClientError && err.status === 499) return; // the user cancelled
        const unreadable = err instanceof ApiClientError && err.status === 422;
        setPhase({
          kind: "failed",
          file,
          unreadable,
          message: unreadable
            ? "The image is too blurry to extract reliable details. Nothing has been saved."
            : err instanceof ApiClientError
              ? `${err.message} Nothing has been saved.`
              : "Something went wrong. Nothing has been saved.",
        });
        void checkReader();
      }
    },
    [router, checkReader, reload],
  );

  const choose = useCallback(
    async (original: File | undefined | null) => {
      if (!original) return;
      setNotice(null);
      const isPdf = isPdfFile(original);
      if (!isPdf && !isImageFile(original)) return setNotice("Use a JPG, PNG or PDF file.");
      const f = isPdf ? original : await shrinkReceiptImage(original); // big photos are shrunk to fit the upload limit
      if (f.size > MAX_RECEIPT_BYTES) return setNotice(tooBigMessage(f));
      if (isPdf) return setPhase({ kind: "pdf", file: f });
      void start(f);
    },
    [start],
  );

  // Pasting a screenshot or copied image also works.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const img = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (img && phase.kind !== "processing") choose(img);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [choose, phase.kind]);

  const busy = phase.kind === "processing";
  const status = READER[reader];

  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-900">Scan receipt</h1>
          <p className="mt-1 text-sm text-ink-500">Turn your receipts into personal expense records.</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-ink-200 bg-white px-3 py-1 text-xs text-ink-700" role="status">
          <span className={`h-2 w-2 rounded-full ${status.dot}`} aria-hidden="true" />
          {status.label}
        </span>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="hidden"
        aria-label="Receipt file"
        onChange={(e) => {
          choose(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* Upload */}
        <section className={`${card} p-5`} aria-labelledby="upload-heading">
          <h2 id="upload-heading" className="text-[15px] font-semibold text-ink-900">
            Upload a receipt
          </h2>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (!busy) choose(e.dataTransfer.files?.[0]);
            }}
            className={`mt-3 flex flex-col items-center rounded-xl border-2 border-dashed px-4 py-10 text-center transition ${
              dragging ? "border-accent-500 bg-accent-50" : "border-ink-200 bg-ink-100/40"
            }`}
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600">
              <ScanIcon className="h-6 w-6" />
            </span>
            <p className="mt-3 text-sm font-semibold text-ink-900">Drag and drop your receipt here</p>
            <p className="mt-0.5 text-xs text-ink-500">or choose a file from your device</p>
            <button type="button" onClick={() => inputRef.current?.click()} disabled={busy} className={`${primaryBtn} mt-4`}>
              Choose receipt
            </button>
            <p className="mt-3 text-xs text-ink-500">JPG, PNG or PDF · one receipt · up to {MAX_RECEIPT_MB} MB</p>
          </div>
          {notice && (
            <p role="alert" className="mt-2 text-xs text-red-600">
              {notice}
            </p>
          )}
        </section>

        {/* Tips */}
        <section className={`${card} p-5`} aria-labelledby="tips-heading">
          <h2 id="tips-heading" className="text-[15px] font-semibold text-ink-900">
            A clearer receipt, a better result
          </h2>
          <p className="mt-0.5 text-xs text-ink-500">You stay in control of every expense.</p>
          <ol className="mt-4 space-y-3.5">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-50 text-xs font-semibold text-accent-700">{i + 1}</span>
                <div>
                  <p className="text-sm font-semibold text-ink-900">{s.title}</p>
                  <p className="text-xs text-ink-500">{s.text}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Tip: avoid shadows, folds and cropped totals.</p>
        </section>
      </div>

      {/* Current upload */}
      {phase.kind !== "idle" && (
        <section className={`${card} p-5`} aria-labelledby="current-heading" aria-live="polite">
          <h2 id="current-heading" className="text-[15px] font-semibold text-ink-900">
            Current upload
          </h2>

          {phase.kind === "processing" && (
            <div className="mt-3">
              <div className="flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-sm text-ink-700">
                  <ScanIcon className="h-4 w-4 shrink-0 text-accent-600" />
                  <span className="truncate">{phase.file.name}</span>
                </p>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-50 px-2 py-0.5 text-[11px] font-semibold text-accent-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-600" aria-hidden="true" />
                  Processing
                </span>
              </div>
              <p className="mt-3 text-sm font-semibold text-ink-900">Reading your receipt…</p>
              <div
                className="mt-2 h-2 overflow-hidden rounded-full bg-ink-100"
                role="progressbar"
                aria-label="Reading your receipt"
                {...(phase.upload < 100 ? { "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": phase.upload } : {})}
              >
                {phase.upload < 100 ? (
                  <div className="h-full rounded-full bg-accent-600 transition-[width]" style={{ width: `${phase.upload}%` }} />
                ) : (
                  <div className="h-full w-1/3 animate-indeterminate rounded-full bg-accent-600" />
                )}
              </div>
              <p className="mt-1.5 text-xs text-ink-500">
                {phase.upload < 100 ? `${phase.upload}% · Uploading your receipt` : "Extracting merchant, items and totals"}
              </p>
              <p className="mt-3 text-xs text-ink-500">You&apos;ll review the details before anything is saved.</p>
              <button type="button" onClick={() => scanRef.current?.cancel()} className={`${outlineBtn} mt-4 w-full`}>
                Cancel scan
              </button>
            </div>
          )}

          {phase.kind === "failed" && (
            <div className="mt-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-600">
                <ScanIcon className="h-5 w-5" />
              </span>
              <p className="mt-3 text-lg font-semibold text-ink-900">We couldn&apos;t read this receipt</p>
              <p className="mt-1 text-sm text-ink-500">{phase.message}</p>
              <div className="mt-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
                <p className="font-semibold">Try a clearer photo</p>
                <p className="mt-0.5">Use even light and include the merchant, items and total.</p>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => (phase.unreadable ? inputRef.current?.click() : void start(phase.file))}
                  className={primaryBtn}
                >
                  {phase.unreadable ? "Retry upload" : "Try again"}
                </button>
                <button type="button" onClick={() => openScanned({ file: phase.file })} className={outlineBtn}>
                  Enter manually
                </button>
              </div>
            </div>
          )}

          {phase.kind === "pdf" && (
            <div className="mt-3">
              <div className="flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-sm text-ink-700">
                  <FileIcon className="h-4 w-4 shrink-0 text-accent-600" />
                  <span className="truncate">{phase.file.name}</span>
                  <span className="shrink-0 text-xs text-ink-500">{formatBytes(phase.file.size)}</span>
                </p>
              </div>
              <p className="mt-3 text-sm font-semibold text-ink-900">PDF receipts can&apos;t be read automatically yet</p>
              <p className="mt-1 text-sm text-ink-500">Photos (JPG, PNG, WEBP) are scanned. For a PDF, enter the details yourself and the file is attached to the transaction.</p>
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button type="button" onClick={() => openScanned({ file: phase.file })} className={primaryBtn}>
                  Enter manually
                </button>
                <button type="button" onClick={() => setPhase({ kind: "idle" })} className={outlineBtn}>
                  Choose another file
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
