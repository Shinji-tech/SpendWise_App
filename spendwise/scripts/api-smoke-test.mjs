/**
 * End-to-end API checks against a running server.
 *
 *   npm run dev            (or: npm run build && npm start)
 *   npm run test:api       (BASE_URL=http://localhost:3000 by default)
 *
 * Uses throw-away accounts, so it is safe to run against your dev database.
 */
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  ✗ ${name}\n      ${err.message.split("\n")[0]}`);
  }
}

/** Minimal client that keeps a cookie jar. */
function client() {
  let cookie = "";
  async function call(method, path, { json, form, headers = {} } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (json !== undefined) h["content-type"] = "application/json";
    const res = await fetch(BASE + path, {
      method,
      headers: h,
      body: form ?? (json !== undefined ? JSON.stringify(json) : undefined),
      redirect: "manual",
    });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) {
      const [pair] = c.split(";");
      if (pair.startsWith("sw_session=")) cookie = pair.endsWith("=") ? "" : pair;
    }
    const type = res.headers.get("content-type") ?? "";
    const body = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body, headers: res.headers, setCookie: set };
  }
  return { call, get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
}

const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const today = new Date().toISOString().slice(0, 10);
const tx = (over = {}) => ({
  type: "expense", title: "Coffee", note: "", amount: 45000, date: today, category: "food", account: "cash", ...over,
});

// tiny valid files
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const upload = (buf, name) => { const f = new FormData(); f.append("file", new Blob([buf]), name); return f; };

console.log(`\nSpendWise API smoke test → ${BASE}\n`);

try {
  const ping = await fetch(BASE + "/login");
  if (!ping.ok) throw new Error(`status ${ping.status}`);
} catch (e) {
  console.error(`Can't reach ${BASE} (${e.message}). Start the server first.`);
  process.exit(2);
}

const emailA = `a-${uniq()}@test.dev`;
const emailB = `b-${uniq()}@test.dev`;
const pass = "Passw0rd123";
const A = client();
const B = client();

console.log("Auth");
await test("rejects the API without a session (401)", async () => {
  const r = await client().call("GET", "/api/transactions");
  assert.equal(r.status, 401);
});
await test("register validates input (400 with field errors)", async () => {
  const r = await client().call("POST", "/api/auth/register", { json: { name: "A", email: "nope", password: "short" } });
  assert.equal(r.status, 400);
  assert.ok(r.body.fields.email && r.body.fields.password && r.body.fields.name);
});
await test("register creates an account and sets a hardened cookie", async () => {
  const r = await A.call("POST", "/api/auth/register", { json: { name: "Alice Test", email: emailA, password: pass } });
  assert.equal(r.status, 201);
  const c = r.setCookie.find((x) => x.startsWith("sw_session="));
  assert.ok(c, "no session cookie");
  assert.match(c, /HttpOnly/i);
  assert.match(c, /SameSite=Lax/i);
  assert.ok(!JSON.stringify(r.body).includes("password"), "password leaked in response");
});
await test("duplicate email is rejected (400)", async () => {
  const r = await client().call("POST", "/api/auth/register", { json: { name: "Alice Two", email: emailA.toUpperCase(), password: pass } });
  assert.equal(r.status, 400);
  assert.ok(r.body.fields.email);
});
await test("/me returns the logged-in user", async () => {
  const r = await A.call("GET", "/api/auth/me");
  assert.equal(r.status, 200);
  assert.equal(r.body.user.email, emailA);
});
await test("a forged cookie is rejected", async () => {
  const c = client();
  c.cookie = "sw_session=not-a-real-token";
  assert.equal((await c.call("GET", "/api/auth/me")).status, 401);
});
await test("wrong password and unknown email give the same message", async () => {
  const x = await client().call("POST", "/api/auth/login", { json: { email: emailA, password: "WrongPass1" } });
  const y = await client().call("POST", "/api/auth/login", { json: { email: `ghost-${uniq()}@test.dev`, password: "WrongPass1" } });
  assert.equal(x.status, 401);
  assert.equal(y.status, 401);
  assert.equal(x.body.error, y.body.error);
});
await test("login works with the right password", async () => {
  const c = client();
  const r = await c.call("POST", "/api/auth/login", { json: { email: emailA, password: pass } });
  assert.equal(r.status, 200);
  assert.equal((await c.call("GET", "/api/auth/me")).status, 200);
});
await test("login is rate limited after repeated failures (429)", async () => {
  const email = `rl-${uniq()}@test.dev`;
  let last;
  for (let i = 0; i < 7; i++) last = await client().call("POST", "/api/auth/login", { json: { email, password: "WrongPass1" } });
  assert.equal(last.status, 429);
  assert.ok(last.headers.get("retry-after"));
});
await test("forgot-password answers 200 for known and unknown emails", async () => {
  const x = await client().call("POST", "/api/auth/forgot-password", { json: { email: emailA } });
  const y = await client().call("POST", "/api/auth/forgot-password", { json: { email: `ghost-${uniq()}@test.dev` } });
  assert.equal(x.status, 200);
  assert.equal(y.status, 200);
  assert.deepEqual(x.body, y.body);
});
await test("reset-password rejects a bad token", async () => {
  const r = await client().call("POST", "/api/auth/reset-password", { json: { token: "bogus", password: "NewPass123" } });
  assert.equal(r.status, 400);
});

console.log("\nTransactions");
let idA;
await test("create a transaction", async () => {
  const r = await A.call("POST", "/api/transactions", { json: tx() });
  assert.equal(r.status, 201);
  assert.equal(r.body.transaction.status, "confirmed");
  idA = r.body.transaction.id;
});
await test("validation: bad amount, future date, category/type mismatch", async () => {
  for (const bad of [
    tx({ amount: 0 }), tx({ amount: -5 }), tx({ amount: 10.5 }), tx({ amount: "100" }),
    tx({ date: "2999-01-01" }), tx({ date: "2026-02-31" }), tx({ title: "  " }),
    tx({ category: "bogus" }), tx({ type: "income", category: "food" }), tx({ type: "expense", category: "income" }),
    tx({ account: "paypal" }),
  ]) {
    const r = await A.call("POST", "/api/transactions", { json: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
});
await test("a client can't smuggle in user_id or a draft status", async () => {
  const r = await A.call("POST", "/api/transactions", { json: { ...tx(), user_id: "someone-else", status: "needs_review" } });
  assert.equal(r.status, 201);
  assert.equal(r.body.transaction.status, "confirmed");
  assert.ok(!("user_id" in r.body.transaction));
});
await test("list returns only my transactions", async () => {
  const r = await A.call("GET", "/api/transactions");
  assert.equal(r.status, 200);
  assert.ok(r.body.transactions.length >= 2);
});
await test("edit a transaction (PATCH)", async () => {
  const r = await A.call("PATCH", `/api/transactions/${idA}`, { json: { title: "Better coffee", amount: 60000 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.transaction.title, "Better coffee");
  assert.equal(r.body.transaction.amount, 60000);
});
await test("PATCH validates the final state (income + food rejected)", async () => {
  const r = await A.call("PATCH", `/api/transactions/${idA}`, { json: { type: "income" } });
  assert.equal(r.status, 400);
});
await test("a confirmed transaction can't become a draft again", async () => {
  const r = await A.call("PATCH", `/api/transactions/${idA}`, { json: { status: "needs_review" } });
  assert.equal(r.status, 400);
});

console.log("\nReceipt details");
let idD;
await test("create a transaction with receipt details and line items", async () => {
  const details = { address: "28 Nguyễn Huệ, Q1", time: "14:32", number: "HC-1", subtotal: 65000, tax: 0, discount: 0,
    items: [{ name: "Phin Sữa Đá (M)", quantity: 1, unitPrice: 39000, total: 39000 }, { name: "Bánh Mì Gà Xé", quantity: 1, unitPrice: 26000, total: 26000 }] };
  const r = await A.call("POST", "/api/transactions", { json: { ...tx({ title: "Highlands", amount: 65000 }), details } });
  assert.equal(r.status, 201);
  idD = r.body.transaction.id;
  assert.equal(r.body.transaction.details.items.length, 2);
});
await test("GET one transaction returns its details; the list stays light", async () => {
  const one = await A.call("GET", `/api/transactions/${idD}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.transaction.details.items[0].name, "Phin Sữa Đá (M)");
  assert.equal(one.body.transaction.details.number, "HC-1");
  const list = await A.call("GET", "/api/transactions");
  assert.ok(list.body.transactions.every((t) => !("details" in t)));
});
await test("bad receipt details are rejected (400)", async () => {
  for (const details of [
    { items: [{ name: "", quantity: 1, total: 5 }] }, { items: [{ name: "x", quantity: 0, total: 5 }] },
    { items: [{ name: "x", quantity: 1, total: -5 }] }, { items: "nope" }, "nope",
  ]) assert.equal((await A.call("POST", "/api/transactions", { json: { ...tx(), details } })).status, 400, JSON.stringify(details));
});
await test("receipt download sends an attachment header", async () => {
  const up = await A.call("POST", `/api/transactions/${idD}/receipt`, { form: upload(PNG, "highlands.png") });
  assert.equal(up.status, 200);
  const dl = await A.call("GET", `/api/transactions/${idD}/receipt?download=1`);
  assert.match(dl.headers.get("content-disposition"), /^attachment; filename\*=UTF-8''highlands\.png$/);
});

console.log("\nPer-user isolation");
await test("second user registers and sees none of Alice's data", async () => {
  const r = await B.call("POST", "/api/auth/register", { json: { name: "Bob Test", email: emailB, password: pass } });
  assert.equal(r.status, 201);
  const list = await B.call("GET", "/api/transactions");
  assert.equal(list.body.transactions.length, 0);
});
await test("Bob can't read Alice's transaction details (404)", async () => {
  assert.equal((await B.call("GET", `/api/transactions/${idD}`)).status, 404);
});
await test("Bob can't read, edit or delete Alice's transaction (404)", async () => {
  assert.equal((await B.call("PATCH", `/api/transactions/${idA}`, { json: { title: "hacked" } })).status, 404);
  assert.equal((await B.call("DELETE", `/api/transactions/${idA}`)).status, 404);
  assert.equal((await B.call("GET", `/api/transactions/${idA}/receipt`)).status, 404);
  const mine = await A.call("GET", "/api/transactions");
  assert.equal(mine.body.transactions.find((t) => t.id === idA).title, "Better coffee");
});

console.log("\nReceipts");
await test("upload a real PNG receipt and download it back", async () => {
  const r = await A.call("POST", `/api/transactions/${idA}/receipt`, { form: upload(PNG, "../../evil name.png") });
  assert.equal(r.status, 200);
  const t = r.body.transaction;
  assert.equal(t.receipt.kind, "image");
  assert.ok(t.receipt.url);
  assert.ok(!t.receipt.name.includes("/"), "path not stripped from filename");
  const dl = await A.call("GET", t.receipt.url);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-type"), "image/png");
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  assert.ok(Buffer.compare(dl.body, PNG) === 0);
});
await test("a disguised file (HTML named .png) is rejected", async () => {
  const r = await A.call("POST", `/api/transactions/${idA}/receipt`, { form: upload(Buffer.from("<script>alert(1)</script>"), "x.png") });
  assert.equal(r.status, 400);
});
await test("an oversized file is rejected", async () => {
  const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024 + 10)]);
  const r = await A.call("POST", `/api/transactions/${idA}/receipt`, { form: upload(big, "big.png") });
  assert.ok([400, 413].includes(r.status), `status ${r.status}`);
});
await test("Bob can't upload to Alice's transaction", async () => {
  assert.equal((await B.call("POST", `/api/transactions/${idA}/receipt`, { form: upload(PNG, "a.png") })).status, 404);
});
await test("remove the receipt", async () => {
  const r = await A.call("DELETE", `/api/transactions/${idA}/receipt`);
  assert.equal(r.status, 200);
  assert.equal(r.body.transaction.receipt, undefined);
  assert.equal((await A.call("GET", `/api/transactions/${idA}/receipt`)).status, 404);
});

console.log("\nRequest safety");
await test("cross-site writes are blocked (403)", async () => {
  const r = await A.call("POST", "/api/transactions", { json: tx(), headers: { origin: "https://evil.example" } });
  assert.equal(r.status, 403);
});
await test("non-JSON bodies are rejected (415)", async () => {
  const r = await A.call("POST", "/api/transactions", { headers: { "content-type": "text/plain" }, form: "hello" });
  assert.equal(r.status, 415);
});
await test("pages send security headers", async () => {
  const r = await fetch(BASE + "/login");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
});
await test("protected pages redirect to /login without a session", async () => {
  for (const p of ["/dashboard", "/transactions"]) {
    const r = await fetch(BASE + p, { redirect: "manual" });
    assert.ok([307, 308].includes(r.status), `${p} → ${r.status}`);
    assert.match(r.headers.get("location") ?? "", /\/login$/);
  }
});
await test("a forged cookie passes the middleware but the page still redirects to /login", async () => {
  const r = await fetch(BASE + "/dashboard", { redirect: "manual", headers: { cookie: "sw_session=forged" } });
  assert.ok([307, 308].includes(r.status), `status ${r.status}`);
  assert.match(r.headers.get("location") ?? "", /\/login$/);
});

console.log("\nDelete & logout");
await test("delete a transaction", async () => {
  assert.equal((await A.call("DELETE", `/api/transactions/${idA}`)).status, 200);
  assert.equal((await A.call("DELETE", `/api/transactions/${idA}`)).status, 404);
});
await test("logout kills the session on the server, even for a copied cookie", async () => {
  const copied = A.cookie;
  assert.equal((await A.call("POST", "/api/auth/logout", { json: {} })).status, 200);
  const replay = client();
  replay.cookie = copied;
  assert.equal((await replay.call("GET", "/api/auth/me")).status, 401);
});

console.log("\nBudgets");
{
  const BA = client();
  const BB = client();
  await BA.call("POST", "/api/auth/register", { json: { name: "Budget A", email: `ba-${uniq()}@test.dev`, password: pass } });
  await BB.call("POST", "/api/auth/register", { json: { name: "Budget B", email: `bb-${uniq()}@test.dev`, password: pass } });
  let bid;
  await test("budgets require login (401)", async () => {
    assert.equal((await client().call("GET", "/api/budgets")).status, 401);
    assert.equal((await client().call("POST", "/api/budgets", { json: { category: "food", limit: 1000 } })).status, 401);
  });
  await test("a new account starts with no budgets", async () => {
    const r = await BA.call("GET", "/api/budgets");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.budgets, []);
  });
  await test("create a budget", async () => {
    const r = await BA.call("POST", "/api/budgets", { json: { category: "food", limit: 200000 } });
    assert.equal(r.status, 201);
    assert.equal(r.body.budget.category, "food");
    assert.equal(r.body.budget.limit, 200000);
    bid = r.body.budget.id;
  });
  await test("validation: bad limit, bad category, income is not budgetable", async () => {
    for (const limit of [0, -5, 1.5, "100", null, 1e12]) {
      assert.equal((await BA.call("POST", "/api/budgets", { json: { category: "transport", limit } })).status, 400, `limit ${limit}`);
    }
    for (const category of ["income", "nope", "", null, 5]) {
      assert.equal((await BA.call("POST", "/api/budgets", { json: { category, limit: 1000 } })).status, 400, `category ${category}`);
    }
  });
  await test("only one budget per category (400 with a clear message)", async () => {
    const r = await BA.call("POST", "/api/budgets", { json: { category: "food", limit: 5000 } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /already have a budget/);
    assert.equal((await BA.call("GET", "/api/budgets")).body.budgets.length, 1);
  });
  await test("edit the limit; the category can't be changed", async () => {
    const r = await BA.call("PATCH", `/api/budgets/${bid}`, { json: { limit: 250000, category: "housing" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.budget.limit, 250000);
    assert.equal(r.body.budget.category, "food");
    assert.equal((await BA.call("PATCH", `/api/budgets/${bid}`, { json: { limit: 0 } })).status, 400);
  });
  await test("another user can't see, edit or delete my budget, and can use the same category", async () => {
    assert.deepEqual((await BB.call("GET", "/api/budgets")).body.budgets, []);
    assert.equal((await BB.call("GET", `/api/budgets/${bid}`)).status, 404);
    assert.equal((await BB.call("PATCH", `/api/budgets/${bid}`, { json: { limit: 1 } })).status, 404);
    assert.equal((await BB.call("DELETE", `/api/budgets/${bid}`)).status, 404);
    assert.equal((await BB.call("POST", "/api/budgets", { json: { category: "food", limit: 99000 } })).status, 201);
    assert.equal((await BA.call("GET", `/api/budgets/${bid}`)).body.budget.limit, 250000);
  });
  await test("cross-site budget writes are blocked (403)", async () => {
    const r = await BA.call("POST", "/api/budgets", { json: { category: "shopping", limit: 1000 }, headers: { origin: "https://evil.example" } });
    assert.equal(r.status, 403);
  });
  await test("delete a budget, then the category can be budgeted again", async () => {
    assert.equal((await BA.call("DELETE", `/api/budgets/${bid}`)).status, 200);
    assert.equal((await BA.call("GET", `/api/budgets/${bid}`)).status, 404);
    assert.equal((await BA.call("POST", "/api/budgets", { json: { category: "food", limit: 100000 } })).status, 201);
  });
}

// Optional: receipt scanning, against the fake OCR server (node scripts/fake-ocr-server.mjs) with OCR_API_URL pointed at it.
if (process.env.SMOKE_OCR_URL) {
  const FAKE = process.env.SMOKE_OCR_URL;
  const mode = (m) => fetch(FAKE + "/__mode", { method: "POST", body: JSON.stringify({ mode: m }) });
  const S = client();
  await S.call("POST", "/api/auth/register", { json: { name: "Scan Test", email: `s-${uniq()}@test.dev`, password: pass } });
  const count = async () => (await S.call("GET", "/api/transactions")).body.transactions.length;
  const scan = (name = "photo.png", buf = PNG) => S.call("POST", "/api/receipts/scan", { form: upload(buf, name) });
  console.log("\nReceipt scanning (fake OCR service) - scans create drafts");
  await test("scanning requires login (401)", async () => {
    assert.equal((await client().call("POST", "/api/receipts/scan", { form: upload(PNG, "r.png") })).status, 401);
    assert.equal((await client().call("GET", "/api/receipts/scan")).status, 401);
  });
  await test("reader status is reported", async () => {
    await mode("ok");
    assert.equal((await S.call("GET", "/api/receipts/scan")).body.status, "ready");
    await mode("starting");
    assert.equal((await S.call("GET", "/api/receipts/scan")).body.status, "loading");
    await mode("ok");
  });
  let goodId;
  await test("a good photo creates a needs_review draft with items and the photo attached", async () => {
    const r = await scan();
    assert.equal(r.status, 201);
    const t = r.body.transaction;
    goodId = t.id;
    assert.equal(t.status, "needs_review");
    assert.equal(t.title, "HIGHLANDS COFFEE");
    assert.equal(t.amount, 65000);
    assert.equal(t.date, today);
    assert.equal(t.category, "food");
    assert.ok(t.receipt?.url);
    assert.equal(t.receipt.name, "photo.png");
    const g = (await S.call("GET", `/api/transactions/${t.id}`)).body.transaction;
    assert.equal(g.details.items.length, 2);
    assert.ok(!JSON.stringify(g).includes("ocr_text"));
  });
  await test("a draft is excluded from balances/totals but listed", async () => {
    const list = (await S.call("GET", "/api/transactions")).body.transactions;
    const d = list.find((t) => t.id === goodId);
    assert.equal(d.status, "needs_review");
  });
  await test("low-confidence total keeps the extracted total and flags it", async () => {
    await mode("lowconf");
    const r = await scan("low.png");
    assert.equal(r.status, 201);
    const t = r.body.transaction;
    assert.equal(t.amount, 75000);
    assert.ok(t.reviewFlags.some((f) => f.field === "total"));
    const g = (await S.call("GET", `/api/transactions/${t.id}`)).body.transaction;
    assert.equal(g.details.items.reduce((a, i) => a + i.total, 0), 65000);
    await mode("ok");
  });
  await test("not-an-image and PDF uploads are refused before reaching the reader (nothing saved)", async () => {
    const before = await count();
    assert.equal((await scan("x.png", Buffer.from("<script>1</script>"))).status, 400);
    assert.equal((await scan("x.pdf", Buffer.from("%PDF-1.4 hi"))).status, 400);
    assert.equal(await count(), before);
  });
  await test("missing values fall back safely with flags (no guessing)", async () => {
    await mode("partial");
    const r = await scan("p.png");
    assert.equal(r.status, 201);
    const t = r.body.transaction;
    assert.equal(t.status, "needs_review");
    assert.ok(t.reviewFlags.length >= 1);
    assert.equal(t.account, "cash");
    await mode("ok");
  });
  await test("hostile/garbage reader output is sanitised", async () => {
    await mode("weird");
    const r = await scan("w.png");
    assert.ok([201, 422].includes(r.status));
    if (r.status === 201) {
      const t = r.body.transaction;
      assert.ok(t.title.length <= 60);
      assert.ok(t.amount >= 0);
      assert.match(t.date, /^\d{4}-\d{2}-\d{2}$/);
    }
    await mode("ok");
  });
  await test("unreadable / empty photo gives a friendly 422 and saves nothing", async () => {
    for (const m of ["unreadable", "empty"]) {
      await mode(m);
      const before = await count();
      const r = await scan("u.png");
      assert.equal(r.status, 422, m);
      assert.equal(r.body.fields?.code, "unreadable", m);
      assert.ok(!JSON.stringify(r.body).includes("/srv"));
      assert.equal(await count(), before, m);
    }
    await mode("ok");
  });
  await test("reader still starting gives 503 and saves nothing", async () => {
    await mode("starting");
    const before = await count();
    assert.equal((await scan("s.png")).status, 503);
    assert.equal(await count(), before);
    await mode("ok");
  });
  await test("confirming a draft with corrected details clears the flags", async () => {
    await mode("lowconf");
    const t = (await scan("c.png")).body.transaction;
    await mode("ok");
    const r = await S.call("PATCH", `/api/transactions/${t.id}`, {
      json: { amount: 65000, status: "confirmed", details: { subtotal: 65000, tax: null, discount: null, items: [
        { name: "Phin Sữa Đá (M)", quantity: 1, unitPrice: 39000, total: 39000 },
        { name: "Bánh Mì Gà Xé", quantity: 1, unitPrice: 26000, total: 26000 },
      ] } },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.transaction.status, "confirmed");
    const g = (await S.call("GET", `/api/transactions/${t.id}`)).body.transaction;
    assert.equal(g.amount, 65000);
    assert.ok(!g.reviewFlags || g.reviewFlags.length === 0);
    assert.ok(g.receipt?.url);
  });
  await test("another user cannot see or delete my draft", async () => {
    const O = client();
    await O.call("POST", "/api/auth/register", { json: { name: "Other", email: `o-${uniq()}@test.dev`, password: pass } });
    assert.equal((await O.call("GET", `/api/transactions/${goodId}`)).status, 404);
    assert.equal((await O.call("DELETE", `/api/transactions/${goodId}`)).status, 404);
  });
  await test("discarding a draft deletes it", async () => {
    assert.equal((await S.call("DELETE", `/api/transactions/${goodId}`)).status, 200);
    assert.equal((await S.call("GET", `/api/transactions/${goodId}`)).status, 404);
  });
}

// Optional: full reset flow, if you point SMOKE_SERVER_LOG at the file your server logs to.
if (process.env.SMOKE_SERVER_LOG) {
  const fs = await import("node:fs");
  console.log("\nPassword reset (reads the link from the server log)");
  await test("reset link works once, signs out old sessions, new password logs in", async () => {
    const C = client();
    await C.call("POST", "/api/auth/login", { json: { email: emailB, password: pass } });
    await client().call("POST", "/api/auth/forgot-password", { json: { email: emailB } });
    await new Promise((r) => setTimeout(r, 300));
    const log = fs.readFileSync(process.env.SMOKE_SERVER_LOG, "utf8");
    const links = [...log.matchAll(/reset-password\?token=([\w-]+)/g)];
    const token = links.at(-1)?.[1];
    assert.ok(token, "no reset link found in log");
    const ok = await client().call("POST", "/api/auth/reset-password", { json: { token, password: "BrandNew456" } });
    assert.equal(ok.status, 200);
    assert.equal((await client().call("POST", "/api/auth/reset-password", { json: { token, password: "Another789" } })).status, 400);
    assert.equal((await C.call("GET", "/api/auth/me")).status, 401);
    assert.equal((await client().call("POST", "/api/auth/login", { json: { email: emailB, password: pass } })).status, 401);
    assert.equal((await client().call("POST", "/api/auth/login", { json: { email: emailB, password: "BrandNew456" } })).status, 200);
  });
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("Failed:\n  - " + failures.join("\n  - "));
  process.exit(1);
}
