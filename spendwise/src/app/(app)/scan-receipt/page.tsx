"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Alert from "@/components/Alert";
import Button from "@/components/Button";
import { useShell } from "@/components/AppShell";
import { ACCOUNTS, CATEGORY_LABEL, EXPENSE_CATEGORIES, type AccountId, type CategoryId } from "@/lib/data";
import { useTransactions } from "@/lib/store";

const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
const IMAGE_NAME = /\.(jpe?g|png|webp|bmp)$/i;

type ReviewFlag = { field?: string; reason?: string; detail?: string };
type OcrResult = {
  merchant_name: string | null;
  receipt_date: string | null;
  total_amount: number | null;
  ocr_text: string;
  review_flags: ReviewFlag[];
  status: string;
  error: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readOcrResult(value: unknown): OcrResult | null {
  if (!isRecord(value) || !isRecord(value.meta)) return null;
  const review = isRecord(value.review) ? value.review : {};
  const flags = Array.isArray(review.flags)
    ? review.flags.filter(isRecord).map((flag) => ({
        field: typeof flag.field === "string" ? flag.field : undefined,
        reason: typeof flag.reason === "string" ? flag.reason : undefined,
        detail: typeof flag.detail === "string" ? flag.detail : undefined,
      }))
    : [];
  const merchant = typeof value.merchant_name === "string" ? value.merchant_name : null;
  const date = typeof value.receipt_date === "string" ? value.receipt_date : null;
  const amount = typeof value.total_amount === "number" && Number.isFinite(value.total_amount) ? value.total_amount : null;

  return {
    merchant_name: merchant,
    receipt_date: date,
    total_amount: amount,
    ocr_text: typeof value.ocr_text === "string" ? value.ocr_text : "",
    review_flags: flags,
    status: typeof value.meta.status === "string" ? value.meta.status : "unknown",
    error: typeof value.meta.error === "string" ? value.meta.error : null,
  };
}

function todayISO() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export default function ScanReceiptPage() {
  const router = useRouter();
  const { addTransaction } = useTransactions();
  const { showToast } = useShell();
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [result, setResult] = useState<OcrResult | null>(null);
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [category, setCategory] = useState<CategoryId | "">("");
  const [account, setAccount] = useState<AccountId | "">("");
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  function chooseFile(nextFile: File | undefined) {
    if (!nextFile) return;
    if (!IMAGE_NAME.test(nextFile.name)) {
      setError("Choose a JPG, PNG, WEBP or BMP image.");
      return;
    }
    if (nextFile.size > MAX_RECEIPT_BYTES) {
      setError("That image is larger than 10 MB.");
      return;
    }

    setError(null);
    setFile(nextFile);
    setResult(null);
    setTitle("");
    setAmount("");
    setDate("");
    setCategory("");
    setAccount("");
    setPreviewUrl(URL.createObjectURL(nextFile));
  }

  async function scanReceipt() {
    if (!file || scanning) return;
    setScanning(true);
    setError(null);

    const form = new FormData();
    form.set("file", file);
    try {
      const response = await fetch("/api/receipts/ocr", { method: "POST", body: form });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = isRecord(payload) && typeof payload.detail === "string" ? payload.detail : "The receipt could not be scanned.";
        throw new Error(detail);
      }

      const parsed = readOcrResult(payload);
      if (!parsed) throw new Error("The OCR service returned an unexpected response.");

      setResult(parsed);
      setTitle(parsed.merchant_name ?? "");
      setAmount(parsed.total_amount !== null && parsed.total_amount > 0 ? String(Math.round(parsed.total_amount)) : "");
      setDate(parsed.receipt_date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.receipt_date) ? parsed.receipt_date : "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The receipt could not be scanned.");
    } finally {
      setScanning(false);
    }
  }

  function saveTransaction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = Number(amount);
    if (!file || title.trim().length < 2 || !Number.isFinite(value) || value <= 0 || !date || !category || !account) {
      setError("Enter a merchant, valid amount and date, category, and account before saving.");
      return;
    }
    if (date > todayISO()) {
      setError("Receipt date can't be in the future.");
      return;
    }

    addTransaction({
      type: "expense",
      title: title.trim(),
      note: "",
      amount: value,
      date,
      category,
      account,
      receipt: { name: file.name, size: file.size, kind: "image" },
    });
    showToast("Receipt transaction added");
    router.push("/transactions");
  }

  const canSave = Boolean(
    file && title.trim().length >= 2 && Number(amount) > 0 && date && date <= todayISO() && category && account,
  );

  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-12">
      <header>
        <h1 className="text-xl font-semibold tracking-tight text-ink-900">Scan receipt</h1>
        <p className="mt-1 text-sm text-ink-500">Upload a receipt image, check the extracted details, and confirm the transaction.</p>
      </header>

      {error && <Alert>{error}</Alert>}

      <section className="grid gap-5 rounded-2xl border border-ink-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:grid-cols-[minmax(0,1fr)_minmax(220px,0.8fr)]">
        <div>
          <label htmlFor="receipt-image" className="mb-2 block text-sm font-semibold text-ink-900">
            Receipt image
          </label>
          <input
            id="receipt-image"
            type="file"
            accept=".jpg,.jpeg,.png,.webp,.bmp,image/jpeg,image/png,image/webp,image/bmp"
            onChange={(event) => chooseFile(event.target.files?.[0])}
            className="block w-full text-sm text-ink-700 file:mr-3 file:rounded-lg file:border-0 file:bg-accent-50 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-accent-700 hover:file:bg-accent-100"
          />
          <p className="mt-2 text-xs text-ink-500">JPG, PNG, WEBP or BMP · up to 10 MB. The receipt is sent to the local Python OCR service.</p>
          {file && <p className="mt-2 truncate text-sm font-medium text-ink-700">{file.name}</p>}
          <Button type="button" onClick={scanReceipt} loading={scanning} disabled={!file || scanning} className="mt-4">
            {scanning ? "Reading receipt…" : "Read receipt"}
          </Button>
          {scanning && <p className="mt-2 text-xs text-ink-500">The first scan may take longer while OCR models load.</p>}
        </div>
        <div className="flex min-h-44 items-center justify-center overflow-hidden rounded-xl border border-dashed border-ink-300 bg-ink-100/50 p-2">
          {previewUrl ? (
            // The preview is an object URL created from the selected local image.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={previewUrl} alt="Selected receipt preview" className="max-h-72 max-w-full rounded-lg object-contain" />
          ) : (
            <p className="text-sm text-ink-400">Image preview</p>
          )}
        </div>
      </section>

      {result && (
        <section className="space-y-4 rounded-2xl border border-ink-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div>
            <h2 className="text-base font-semibold text-ink-900">Review extracted details</h2>
            <p className="mt-1 text-sm text-ink-500">OCR can make mistakes. Check every field against the receipt before adding it.</p>
          </div>

          {result.status !== "ok" && (
            <Alert>
              OCR could not read this image{result.error ? `: ${result.error}` : "."} You can still enter the transaction details manually.
            </Alert>
          )}
          {result.review_flags.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <p className="font-semibold">Please review these OCR checks</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {result.review_flags.map((flag, index) => (
                  <li key={`${flag.field ?? "field"}-${index}`}>
                    {[flag.field, flag.detail ?? flag.reason].filter(Boolean).join(": ") || "Check this receipt field"}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form onSubmit={saveTransaction} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium text-ink-700">
                Merchant / description
                <input
                  required
                  minLength={2}
                  maxLength={60}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className="mt-1.5 h-11 w-full rounded-xl border border-ink-200 bg-white px-3.5 text-sm text-ink-900 outline-none focus:border-accent-500 focus:ring-4 focus:ring-accent-100"
                />
              </label>
              <label className="block text-sm font-medium text-ink-700">
                Total amount (VND)
                <input
                  required
                  type="number"
                  min="1"
                  step="1"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  className="mt-1.5 h-11 w-full rounded-xl border border-ink-200 bg-white px-3.5 text-sm text-ink-900 outline-none focus:border-accent-500 focus:ring-4 focus:ring-accent-100"
                />
              </label>
              <label className="block text-sm font-medium text-ink-700">
                Date
                <input
                  required
                  type="date"
                  max={todayISO()}
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                  className="mt-1.5 h-11 w-full rounded-xl border border-ink-200 bg-white px-3.5 text-sm text-ink-900 outline-none focus:border-accent-500 focus:ring-4 focus:ring-accent-100"
                />
              </label>
              <label className="block text-sm font-medium text-ink-700">
                Category
                <select
                  required
                  value={category}
                  onChange={(event) => setCategory(event.target.value as CategoryId | "")}
                  className="mt-1.5 h-11 w-full rounded-xl border border-ink-200 bg-white px-3.5 text-sm text-ink-900 outline-none focus:border-accent-500 focus:ring-4 focus:ring-accent-100"
                >
                  <option value="" disabled>
                    Choose a category
                  </option>
                  {EXPENSE_CATEGORIES.map((item) => (
                    <option key={item} value={item}>
                      {CATEGORY_LABEL[item]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-medium text-ink-700 sm:col-span-2">
                Account
                <select
                  required
                  value={account}
                  onChange={(event) => setAccount(event.target.value as AccountId | "")}
                  className="mt-1.5 h-11 w-full rounded-xl border border-ink-200 bg-white px-3.5 text-sm text-ink-900 outline-none focus:border-accent-500 focus:ring-4 focus:ring-accent-100 sm:max-w-sm"
                >
                  <option value="" disabled>
                    Choose an account
                  </option>
                  {ACCOUNTS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {result.ocr_text && (
              <details className="rounded-xl border border-ink-200 px-4 py-3">
                <summary className="cursor-pointer text-sm font-medium text-ink-700">Show recognized text</summary>
                <pre className="mt-3 whitespace-pre-wrap break-words text-xs text-ink-600">{result.ocr_text}</pre>
              </details>
            )}

            <div className="max-w-xs">
              <Button type="submit" disabled={!canSave}>
                Add reviewed transaction
              </Button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
