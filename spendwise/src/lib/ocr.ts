import { ApiClientError, api } from "./api";
import type { Transaction } from "./data";

export type ReaderStatus = "ready" | "loading" | "error" | "offline";

export async function readerStatus(): Promise<ReaderStatus> {
  try {
    return (await api<{ status: ReaderStatus }>("/api/receipts/scan")).status;
  } catch {
    return "offline";
  }
}

export type ScanHandle = {
  /** Resolves with the new draft transaction. Rejects with ApiClientError (status 422 = couldn't be read). */
  result: Promise<Transaction>;
  cancel: () => void;
};

/**
 * Uploads a receipt photo and waits for the reader. Uses XMLHttpRequest so the upload percentage is real.
 * `onUpload` gets 0-100 while the photo is being sent; after that the reader is working (no percentage exists).
 */
export function scanReceipt(file: File, onUpload: (percent: number) => void): ScanHandle {
  const xhr = new XMLHttpRequest();
  const result = new Promise<Transaction>((resolve, reject) => {
    xhr.open("POST", "/api/receipts/scan");
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && onUpload(Math.round((e.loaded / e.total) * 100));
    xhr.upload.onload = () => onUpload(100); // small files may finish without a final progress event
    xhr.onload = () => {
      const body = (xhr.response ?? {}) as { transaction?: Transaction; error?: string; fields?: Record<string, string> };
      if (xhr.status >= 200 && xhr.status < 300 && body.transaction) return resolve(body.transaction);
      if (xhr.status === 401) window.location.href = "/login";
      reject(new ApiClientError(body.error ?? "Couldn't read the receipt. Please try again.", xhr.status, body.fields));
    };
    xhr.onerror = () => reject(new ApiClientError("Can't reach the server. Check your connection and try again.", 0));
    xhr.onabort = () => reject(new ApiClientError("Scan cancelled.", 499));
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
  return { result, cancel: () => xhr.abort() };
}
