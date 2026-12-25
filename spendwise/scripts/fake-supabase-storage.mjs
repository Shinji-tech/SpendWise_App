// A tiny stand-in for Supabase Storage (only the endpoints SpendWise uses), so the receipt code can be tested
// without a Supabase project:  node scripts/fake-supabase-storage.mjs   ->  http://localhost:54321
// Start the app with SUPABASE_URL=http://localhost:54321 SUPABASE_SERVICE_ROLE_KEY=test-key to try it.
import http from "node:http";

const KEY = process.env.FAKE_STORAGE_KEY ?? "test-key";
const buckets = new Map(); // bucket -> Map(path -> {data, type})
const log = [];

const send = (res, status, body, type = "application/json") => {
  res.writeHead(status, { "Content-Type": type });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  if (p === "/") return send(res, 200, { ok: true }); // sign of life for start-up checks
  if (req.headers.apikey !== KEY) return send(res, 401, { message: "Invalid API key" });
  const body = await readBody(req);
  log.push(`${req.method} ${p}`);

  if (p === "/__log") return send(res, 200, log);
  if (p === "/storage/v1/bucket" && req.method === "POST") {
    const { id } = JSON.parse(body.toString());
    if (buckets.has(id)) return send(res, 409, { error: "Duplicate", message: "The resource already exists" });
    buckets.set(id, new Map());
    return send(res, 200, { name: id });
  }
  let m = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(p);
  if (m && req.method === "POST") {
    const b = buckets.get(m[1]);
    if (!b) return send(res, 404, { message: "Bucket not found" });
    const { prefix = "", limit = 100, offset = 0 } = JSON.parse(body.toString());
    const names = [...b.keys()].filter((k) => k.startsWith(prefix + "/")).map((k) => k.slice(prefix.length + 1)).sort();
    return send(res, 200, names.slice(offset, offset + limit).map((name) => ({ name })));
  }
  m = /^\/storage\/v1\/object\/([^/]+)$/.exec(p);
  if (m && req.method === "DELETE") {
    const b = buckets.get(m[1]);
    if (!b) return send(res, 404, { message: "Bucket not found" });
    for (const k of JSON.parse(body.toString()).prefixes) b.delete(k);
    return send(res, 200, []);
  }
  m = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(p);
  if (m) {
    const b = buckets.get(m[1]);
    if (!b) return send(res, 404, { statusCode: "404", error: "Bucket not found", message: "Bucket not found" });
    if (req.method === "POST") {
      if (b.has(m[2]) && req.headers["x-upsert"] !== "true") return send(res, 409, { message: "The resource already exists" });
      b.set(m[2], { data: body, type: req.headers["content-type"] });
      return send(res, 200, { Key: `${m[1]}/${m[2]}` });
    }
    if (req.method === "GET") {
      const o = b.get(m[2]);
      return o ? send(res, 200, o.data, o.type) : send(res, 400, { statusCode: "404", error: "not_found", message: "Object not found" });
    }
  }
  send(res, 404, { message: "no route " + req.method + " " + p });
}).listen(Number(process.env.PORT ?? 54321), () => console.log("fake Supabase Storage on :" + (process.env.PORT ?? 54321)));
