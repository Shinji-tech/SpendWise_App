import fs from "node:fs";
import path from "node:path";
import { MAX_RECEIPT_BYTES, RECEIPTS_DIR } from "./config";
import { ApiError } from "./http";
import { newId } from "./security";

type Sniffed = { ext: "jpg" | "png" | "webp" | "pdf"; mime: string; kind: "image" | "pdf" };

/** Identify the file by its first bytes, never by the name or Content-Type the browser claims. */
export function sniff(buf: Buffer): Sniffed | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg", kind: "image" };
  }
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: "png", mime: "image/png", kind: "image" };
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return { ext: "webp", mime: "image/webp", kind: "image" };
  }
  if (buf.length >= 5 && buf.toString("ascii", 0, 5) === "%PDF-") {
    return { ext: "pdf", mime: "application/pdf", kind: "pdf" };
  }
  return null;
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf",
};

const STORED_NAME = /^[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

function userDir(userId: string) {
  // user ids are server-generated UUIDs, but never trust a path segment blindly
  if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error("Bad user id");
  return path.join(RECEIPTS_DIR, userId);
}

function cleanDisplayName(name: string): string {
  // keep only the base name, strip control characters, cap the length
  const base = name.split(/[\\/]/).pop() ?? "receipt";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
  return cleaned || "receipt";
}

export type SavedReceipt = { name: string; size: number; kind: "image" | "pdf"; file: string };

export async function saveReceipt(userId: string, file: File): Promise<SavedReceipt> {
  if (file.size === 0) throw new ApiError(400, "That file is empty.");
  if (file.size > MAX_RECEIPT_BYTES) throw new ApiError(413, "Receipts can be at most 10 MB.");
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniff(buf);
  if (!type) throw new ApiError(400, "Upload a JPG, PNG, WEBP or PDF file.");

  const dir = userDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  const stored = `${newId()}.${type.ext}`;
  fs.writeFileSync(path.join(dir, stored), buf, { mode: 0o600 });
  return { name: cleanDisplayName(file.name), size: buf.length, kind: type.kind, file: stored };
}

function resolveStored(userId: string, stored: string): string | null {
  if (!STORED_NAME.test(stored)) return null;
  const dir = userDir(userId);
  const full = path.resolve(dir, stored);
  if (!full.startsWith(dir + path.sep)) return null;
  return full;
}

export function readReceipt(userId: string, stored: string): { data: Buffer; mime: string } | null {
  const full = resolveStored(userId, stored);
  if (!full || !fs.existsSync(full)) return null;
  const ext = stored.split(".").pop() as string;
  return { data: fs.readFileSync(full), mime: MIME_BY_EXT[ext] };
}

export function receiptExists(userId: string, stored: string | null): boolean {
  if (!stored) return false;
  const full = resolveStored(userId, stored);
  return !!full && fs.existsSync(full);
}

export function deleteReceiptFile(userId: string, stored: string | null) {
  if (!stored) return;
  const full = resolveStored(userId, stored);
  if (full && fs.existsSync(full)) fs.rmSync(full, { force: true });
}

/** Deletes every stored receipt file of one user (used when the account is deleted). */
export function deleteAllReceipts(userId: string) {
  fs.rmSync(userDir(userId), { recursive: true, force: true });
}
