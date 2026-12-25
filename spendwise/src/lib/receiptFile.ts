/**
 * Receipt files, browser side. Phone photos are often 4-10 MB, but the host (Vercel) only accepts request bodies of
 * about 4.5 MB, so photos are shrunk here first: longest side 2200 px, JPEG. That's still far sharper than the receipt
 * reader needs, and typically leaves 300 KB - 1 MB. PDFs can't be shrunk in the browser and are checked against the limit.
 */
export const MAX_RECEIPT_MB = Number(process.env.NEXT_PUBLIC_MAX_RECEIPT_MB ?? 4);
export const MAX_RECEIPT_BYTES = MAX_RECEIPT_MB * 1024 * 1024;

const MAX_SIDE = 2200;
const SHRINK_ABOVE = 1_200_000; // photos smaller than this are sent as they are

export const isPdfFile = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
export const isImageFile = (f: File) => /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

/** The same file, or a smaller JPEG copy of a big photo. Never throws: on any problem the original is returned. */
export async function shrinkReceiptImage(file: File): Promise<File> {
  try {
    if (!isImageFile(file) || file.size <= SHRINK_ABOVE) return file;
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#fff"; // PNG transparency would turn black in a JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    let blob: Blob | null = null;
    for (const q of [0.85, 0.75, 0.65]) {
      blob = await toBlob(canvas, q);
      if (blob && blob.size <= MAX_RECEIPT_BYTES * 0.9) break;
    }
    if (!blob || blob.size >= file.size) return file; // not better: keep the original
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  }
}

export const tooBigMessage = (file: File) =>
  isPdfFile(file)
    ? `That PDF is larger than ${MAX_RECEIPT_MB} MB. Make it smaller first, or take a photo of the receipt instead.`
    : `That file is larger than ${MAX_RECEIPT_MB} MB even after shrinking. Try a smaller photo.`;
