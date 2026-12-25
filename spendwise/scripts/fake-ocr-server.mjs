/**
 * A stand-in for the real Python OCR service, for trying the Scan receipt page and for tests.
 * It does NOT read the photo: it always answers with the same sample receipt, in the same shape
 * as `POST /api/receipts/ocr` of the real service (see the OCR project's README).
 *
 *   node scripts/fake-ocr-server.mjs            # listens on http://localhost:8000
 *   PORT=8001 node scripts/fake-ocr-server.mjs
 *
 * For tests, POST {"mode": "ok" | "lowconf" | "partial" | "weird" | "empty" | "unreadable" | "starting" | "slow"} to /__mode.
 */
import http from "node:http";

const PORT = Number(process.env.PORT ?? 8000);
let mode = "ok";
const today = new Date().toISOString().slice(0, 10);

const sample = () => ({
  merchant_name: "HIGHLANDS COFFEE",
  receipt_date: today,
  receipt_time: "08:41",
  receipt_number: "B001259",
  items: [
    { item_name: "Cà phê sữa đá", quantity: 1, unit_price: 45000, item_total: 45000, confidence: 0.93 },
    { item_name: "Bánh mì que", quantity: 1, unit_price: 20000, item_total: 20000, confidence: 0.9 },
  ],
  subtotal: 65000, discount: null, tax: null, total_amount: 65000,
  payment_method: "Cash", currency: "VND",
  ocr_text: "HIGHLANDS COFFEE\nCà phê sữa đá 45.000\nBánh mì que 20.000\nTổng cộng 65.000",
  confidence: { total_amount: 0.97 },
  review: { needs_review: false, flags: [] },
  validation: { passed: true, issues: [], checks_run: ["subtotal_to_total"] },
  meta: { status: "ok", processing_time_s: 0.9 },
});

const MODES = {
  ok: () => sample(),
  partial: () => ({
    ...sample(), merchant_name: "Cửa hàng không rõ tên", receipt_date: null, total_amount: null, payment_method: null,
    review: { needs_review: true, flags: [{ field: "total_amount", reason: "missing" }, { field: "receipt_date", reason: "missing" }] },
  }),
  // values a buggy or hostile service could send: the app must not trust them
  weird: () => ({
    ...sample(), merchant_name: "  <img src=x onerror=alert(1)>  ".repeat(5), receipt_date: "2999-13-45", total_amount: -5,
    payment_method: { nested: true }, items: "not a list", review: { flags: "nope" },
  }),
  // the "Low confidence" design: the reader found 75,000đ but the items add up to 65,000đ
  lowconf: () => ({
    ...sample(), receipt_number: "HC-1026-0911", total_amount: 75000, subtotal: 65000, tax: 0, discount: 0,
    items: [
      { item_name: "Phin Sữa Đá (M)", quantity: 1, unit_price: 39000, item_total: 39000, confidence: 0.95 },
      { item_name: "Bánh Mì Gà Xé", quantity: 1, unit_price: 26000, item_total: 26000, confidence: 0.93 },
    ],
    review: { needs_review: true, flags: [{ field: "total_amount", reason: "low_confidence" }] },
  }),
  // nothing usable: no total, no items
  empty: () => ({ ...sample(), total_amount: null, items: [], subtotal: null }),
  unreadable: () => ({ ...sample(), meta: { status: "error", error: "cannot decode image /srv/secret/path.jpg" } }),
};

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);

    if (req.method === "GET" && (req.url ?? "").split("?")[0] === "/api/health") {
      return send(res, 200, { state: mode === "starting" ? "loading" : "ready" });
    }
    if (req.method === "POST" && req.url === "/__mode") {
      mode = JSON.parse(body.toString()).mode;
      return send(res, 200, { mode });
    }
    if (req.method === "POST" && req.url === "/api/receipts/ocr") {
      if (!/multipart\/form-data/.test(req.headers["content-type"] ?? "") || body.length < 10) {
        return send(res, 415, { detail: "Unreadable image" });
      }
      if (mode === "starting") return send(res, 503, { detail: "OCR engine is not ready" });
      if (mode === "slow") await new Promise((r) => setTimeout(r, 1500));
      return send(res, 200, (MODES[mode] ?? MODES.ok)());
    }
    send(res, 404, { detail: "Not found" });
  })
  .listen(PORT, () => console.log(`Fake OCR service on http://localhost:${PORT} (always returns a sample receipt)`));
