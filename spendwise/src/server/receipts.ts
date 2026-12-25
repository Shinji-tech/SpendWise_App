import fs from "node:fs";
import path from "node:path";
import { MAX_RECEIPT_BYTES, MAX_RECEIPT_MB, RECEIPTS_BUCKET, RECEIPTS_DIR, SUPABASE_SERVICE_KEY, SUPABASE_URL } from "./config";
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
const USER_ID = /^[0-9a-f-]{36}$/;

function cleanDisplayName(name: string): string {
  // keep only the base name, strip control characters, cap the length
  const base = name.split(/[\\/]/).pop() ?? "receipt";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
  return cleaned || "receipt";
}

/* ---------- where the files live ----------
 * Supabase Storage (a private bucket, reached with the server-side secret key) when SUPABASE_URL and the key are set,
 * which is what runs on Vercel. Otherwise a folder on disk, for local development.
 * The browser never talks to storage: every download goes through the app, which checks who owns the file first. */

const remote = !!(SUPABASE_URL && SUPABASE_SERVICE_KEY);
export const usesRemoteStorage = remote;

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { apikey: SUPABASE_SERVICE_KEY, ...extra };
  // Legacy keys are JWTs and go in Authorization as well. The newer "secret" keys (sb_secret_...) go in apikey only.
  if (SUPABASE_SERVICE_KEY.startsWith("eyJ")) h.Authorization = `Bearer ${SUPABASE_SERVICE_KEY}`;
  return h;
}

const objectUrl = (key: string) => `${SUPABASE_URL}/storage/v1/object/${RECEIPTS_BUCKET}/${key.split("/").map(encodeURIComponent).join("/")}`;

let bucketReady: Promise<void> | null = null;
/** Creates the private bucket the first time, so there is nothing to set up by hand. */
function ensureBucket(): Promise<void> {
  bucketReady ??= (async () => {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ id: RECEIPTS_BUCKET, name: RECEIPTS_BUCKET, public: false, file_size_limit: MAX_RECEIPT_BYTES }),
    });
    if (!res.ok && res.status !== 409) {
      const text = await res.text().catch(() => "");
      if (!/already exists|Duplicate/i.test(text)) throw new Error(`Could not create the storage bucket (${res.status}): ${text}`);
    }
  })().catch((e) => {
    bucketReady = null;
    throw e;
  });
  return bucketReady;
}

async function remotePut(key: string, data: Buffer, mime: string) {
  const send = () => fetch(objectUrl(key), { method: "POST", headers: authHeaders({ "Content-Type": mime, "x-upsert": "false" }), body: new Uint8Array(data) });
  let res = await send();
  if (res.status === 404 || res.status === 400) {
    await ensureBucket(); // the bucket may simply not exist yet
    res = await send();
  }
  if (!res.ok) throw new Error(`Storage upload failed (${res.status}): ${await res.text().catch(() => "")}`);
}

async function remoteGet(key: string): Promise<Buffer | null> {
  const res = await fetch(objectUrl(key), { headers: authHeaders(), cache: "no-store" });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`Storage download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

async function remoteDelete(keys: string[]) {
  if (!keys.length) return;
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${RECEIPTS_BUCKET}`, {
    method: "DELETE",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ prefixes: keys }),
  });
  if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed (${res.status})`);
}

async function remoteList(prefix: string): Promise<string[]> {
  const out: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${RECEIPTS_BUCKET}`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ prefix, limit: 100, offset }),
    });
    if (res.status === 404 || res.status === 400) return out;
    if (!res.ok) throw new Error(`Storage list failed (${res.status})`);
    const rows = (await res.json()) as { name: string }[];
    out.push(...rows.map((r) => `${prefix}/${r.name}`));
    if (rows.length < 100) return out;
  }
}

function localPath(userId: string, stored: string): string | null {
  if (!USER_ID.test(userId) || !STORED_NAME.test(stored)) return null;
  const dir = path.join(RECEIPTS_DIR, userId);
  const full = path.resolve(dir, stored);
  return full.startsWith(dir + path.sep) ? full : null;
}

/* ---------- what the rest of the app uses ---------- */

export type SavedReceipt = { name: string; size: number; kind: "image" | "pdf"; file: string };

export async function saveReceipt(userId: string, file: File): Promise<SavedReceipt> {
  if (!USER_ID.test(userId)) throw new Error("Bad user id");
  if (file.size === 0) throw new ApiError(400, "That file is empty.");
  if (file.size > MAX_RECEIPT_BYTES) throw new ApiError(413, `Receipts can be at most ${MAX_RECEIPT_MB} MB. Photos are shrunk automatically; a PDF this big has to be made smaller first.`);
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniff(buf);
  if (!type) throw new ApiError(400, "Upload a JPG, PNG, WEBP or PDF file.");

  const stored = `${newId()}.${type.ext}`;
  if (remote) await remotePut(`${userId}/${stored}`, buf, type.mime);
  else {
    const dir = path.join(RECEIPTS_DIR, userId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, stored), buf, { mode: 0o600 });
  }
  return { name: cleanDisplayName(file.name), size: buf.length, kind: type.kind, file: stored };
}

export async function readReceipt(userId: string, stored: string): Promise<{ data: Buffer; mime: string } | null> {
  if (!USER_ID.test(userId) || !STORED_NAME.test(stored)) return null;
  const ext = stored.split(".").pop() as string;
  if (remote) {
    const data = await remoteGet(`${userId}/${stored}`);
    return data ? { data, mime: MIME_BY_EXT[ext] } : null;
  }
  const full = localPath(userId, stored);
  if (!full || !fs.existsSync(full)) return null;
  return { data: fs.readFileSync(full), mime: MIME_BY_EXT[ext] };
}

export async function deleteReceiptFile(userId: string, stored: string | null): Promise<void> {
  if (!stored || !USER_ID.test(userId) || !STORED_NAME.test(stored)) return;
  if (remote) return remoteDelete([`${userId}/${stored}`]);
  const full = localPath(userId, stored);
  if (full && fs.existsSync(full)) fs.rmSync(full, { force: true });
}

/** Deletes every stored receipt file of one user (used when the account is deleted). */
export async function deleteAllReceipts(userId: string): Promise<void> {
  if (!USER_ID.test(userId)) throw new Error("Bad user id");
  if (remote) return remoteDelete(await remoteList(userId));
  fs.rmSync(path.join(RECEIPTS_DIR, userId), { recursive: true, force: true });
}
