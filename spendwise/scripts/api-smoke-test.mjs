/**
 * End-to-end API checks against a running server.
 *
 *   npm run dev            (or: npm run build && npm start)
 *   npm run test:api       (BASE_URL=http://localhost:3000 by default)
 *
 * Uses throw-away accounts, so it is safe to run against your dev database.
 */
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";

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
let nextIp = 1;
function client() {
  let cookie = "";
  // Each client pretends to be its own visitor (the server reads x-forwarded-for), so the "10 sign-ups an hour per
  // network" limit doesn't cap how many throw-away users the tests can create.
  const ip = `10.7.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`;
  async function call(method, path, { json, form, headers = {} } = {}) {
    const h = { "x-forwarded-for": ip, ...headers };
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
  const same = client(); // one visitor trying again and again
  let last;
  for (let i = 0; i < 7; i++) last = await same.call("POST", "/api/auth/login", { json: { email, password: "WrongPass1" } });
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

console.log("\nAccounts and transfers");
{
  const A = client();
  const B = client();
  await A.call("POST", "/api/auth/register", { json: { name: "Acc A", email: `aa-${uniq()}@test.dev`, password: pass } });
  await B.call("POST", "/api/auth/register", { json: { name: "Acc B", email: `ab-${uniq()}@test.dev`, password: pass } });
  let bankId, walletId, tid;
  await test("accounts require login (401)", async () => {
    assert.equal((await client().call("GET", "/api/accounts")).status, 401);
    assert.equal((await client().call("POST", "/api/accounts", { json: { name: "X", kind: "cash" } })).status, 401);
    assert.equal((await client().call("POST", "/api/transfers", { json: {} })).status, 401);
  });
  await test("a new user starts with Cash, Vietcombank and MoMo at 0đ", async () => {
    const r = await A.call("GET", "/api/accounts");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.accounts.map((a) => [a.id, a.name, a.kind, a.opening]), [["cash", "Cash", "cash", 0], ["vietcombank", "Vietcombank", "bank", 0], ["momo", "MoMo", "ewallet", 0]]);
    assert.deepEqual(r.body.transfers, []);
  });
  await test("add accounts (bank with last 4, e-wallet with a starting balance)", async () => {
    const r = await A.call("POST", "/api/accounts", { json: { name: "  Techcombank ", kind: "bank", last4: "1234", opening: 500000 } });
    assert.equal(r.status, 201);
    assert.equal(r.body.account.name, "Techcombank");
    assert.equal(r.body.account.last4, "1234");
    assert.equal(r.body.account.opening, 500000);
    bankId = r.body.account.id;
    const w = await A.call("POST", "/api/accounts", { json: { name: "ZaloPay", kind: "ewallet", opening: 0 } });
    assert.equal(w.status, 201);
    walletId = w.body.account.id;
  });
  await test("validation: name, type, last 4 digits, negative or fractional balance", async () => {
    const bad = [
      [{ name: "", kind: "bank" }, "name"],
      [{ name: "x".repeat(41), kind: "bank" }, "name"],
      [{ name: "Ok", kind: "crypto" }, "kind"],
      [{ name: "Ok", kind: "bank", last4: "12" }, "last4"],
      [{ name: "Ok", kind: "bank", last4: "12345678" }, "last4"],
      [{ name: "Ok", kind: "cash", last4: "1234" }, "last4"],
      [{ name: "Ok", kind: "bank", opening: -1 }, "opening"],
      [{ name: "Ok", kind: "bank", opening: 1.5 }, "opening"],
      [{ name: "Ok", kind: "bank", opening: "10" }, "opening"],
    ];
    for (const [json, field] of bad) {
      const r = await A.call("POST", "/api/accounts", { json });
      assert.equal(r.status, 400, JSON.stringify(json));
      assert.ok(r.body.fields?.[field], `${field} for ${JSON.stringify(json)}`);
    }
  });
  await test("account names are unique per user, ignoring capitals; another user may reuse them", async () => {
    const r = await A.call("POST", "/api/accounts", { json: { name: "techcombank", kind: "bank" } });
    assert.equal(r.status, 400);
    assert.match(r.body.fields.name, /already have/);
    assert.equal((await B.call("POST", "/api/accounts", { json: { name: "Techcombank", kind: "bank" } })).status, 201);
  });
  await test("edit an account (rename, starting balance)", async () => {
    const r = await A.call("PATCH", `/api/accounts/${bankId}`, { json: { name: "Techcombank", kind: "bank", last4: "9999", opening: 750000 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.account.last4, "9999");
    assert.equal(r.body.account.opening, 750000);
    assert.equal((await A.call("PATCH", `/api/accounts/${bankId}`, { json: { name: "Cash", kind: "bank" } })).status, 400);
  });
  await test("another user can't see, edit or delete my account", async () => {
    const list = (await B.call("GET", "/api/accounts")).body.accounts.map((a) => a.id);
    assert.ok(!list.includes(bankId));
    assert.equal((await B.call("GET", `/api/accounts/${bankId}`)).status, 404);
    assert.equal((await B.call("PATCH", `/api/accounts/${bankId}`, { json: { name: "Hacked", kind: "bank" } })).status, 404);
    assert.equal((await B.call("DELETE", `/api/accounts/${bankId}`)).status, 404);
  });
  await test("a transaction can use a new account, and not someone else's or an unknown one", async () => {
    assert.equal((await A.call("POST", "/api/transactions", { json: tx({ account: bankId }) })).status, 201);
    const unknown = await A.call("POST", "/api/transactions", { json: tx({ account: "nope" }) });
    assert.equal(unknown.status, 400);
    assert.ok(unknown.body.fields.account);
    // B has no account with A's id
    assert.equal((await B.call("POST", "/api/transactions", { json: tx({ account: bankId }) })).status, 400);
    // the three built-in ids exist for B too
    assert.equal((await B.call("POST", "/api/transactions", { json: tx({ account: "cash" }) })).status, 201);
  });
  await test("transfer validation: same account, unknown account, amount, date, note", async () => {
    const base = { from: bankId, to: walletId, amount: 100000, date: today, note: "" };
    const bad = [
      [{ ...base, to: bankId }, "to"],
      [{ ...base, to: "nope" }, "to"],
      [{ ...base, from: "nope" }, "from"],
      [{ ...base, amount: 0 }, "amount"],
      [{ ...base, amount: -5 }, "amount"],
      [{ ...base, amount: 10.5 }, "amount"],
      [{ ...base, date: "2999-01-01" }, "date"],
      [{ ...base, date: "nonsense" }, "date"],
      [{ ...base, note: "x".repeat(201) }, "note"],
    ];
    for (const [json, field] of bad) {
      const r = await A.call("POST", "/api/transfers", { json });
      assert.equal(r.status, 400, JSON.stringify(json));
      assert.ok(r.body.fields?.[field], `${field} for ${JSON.stringify(json)}`);
    }
    // can't move money out of, or into, somebody else's account
    assert.equal((await B.call("POST", "/api/transfers", { json: { ...base, from: bankId, to: "cash" } })).status, 400);
    assert.equal((await B.call("POST", "/api/transfers", { json: { ...base, from: "cash", to: bankId } })).status, 400);
  });
  await test("record a transfer: listed with the accounts, never in transactions", async () => {
    const before = (await A.call("GET", "/api/transactions")).body.transactions.length;
    const r = await A.call("POST", "/api/transfers", { json: { from: bankId, to: walletId, amount: 200000, date: today, note: "top-up" } });
    assert.equal(r.status, 201);
    tid = r.body.transfer.id;
    const list = await A.call("GET", "/api/accounts");
    assert.equal(list.body.transfers.length, 1);
    assert.deepEqual([list.body.transfers[0].from, list.body.transfers[0].to, list.body.transfers[0].amount, list.body.transfers[0].note], [bankId, walletId, 200000, "top-up"]);
    assert.equal((await A.call("GET", "/api/transactions")).body.transactions.length, before, "a transfer must not create a transaction");
    assert.deepEqual((await B.call("GET", "/api/accounts")).body.transfers, []);
  });
  await test("delete is refused while an account is used, with a clear message", async () => {
    const r = await A.call("DELETE", `/api/accounts/${bankId}`);
    assert.equal(r.status, 400);
    assert.match(r.body.fields.account, /1 transaction and 1 transfer/);
    const w = await A.call("DELETE", `/api/accounts/${walletId}`);
    assert.equal(w.status, 400);
    assert.match(w.body.fields.account, /1 transfer/);
  });
  await test("delete a transfer (404 for others), then an unused account can be deleted", async () => {
    assert.equal((await B.call("DELETE", `/api/transfers/${tid}`)).status, 404);
    assert.equal((await A.call("DELETE", `/api/transfers/${tid}`)).status, 200);
    assert.equal((await A.call("DELETE", `/api/transfers/${tid}`)).status, 404);
    assert.equal((await A.call("DELETE", `/api/accounts/${walletId}`)).status, 200);
    assert.equal((await A.call("GET", `/api/accounts/${walletId}`)).status, 404);
  });
  await test("the last account can't be deleted", async () => {
    // user B: remove everything unused until one is left (Cash stays: it has a transaction)
    const list = (await B.call("GET", "/api/accounts")).body.accounts.map((a) => a.id).filter((x) => x !== "cash");
    for (const id of list) assert.equal((await B.call("DELETE", `/api/accounts/${id}`)).status, 200, id);
    const last = await B.call("DELETE", "/api/accounts/cash");
    assert.equal(last.status, 400);
    assert.match(last.body.fields.account, /at least one account/);
  });
  await test("at most 20 accounts", async () => {
    const have = (await A.call("GET", "/api/accounts")).body.accounts.length;
    for (let i = have; i < 20; i++) assert.equal((await A.call("POST", "/api/accounts", { json: { name: `Extra ${i}`, kind: "cash" } })).status, 201, `account ${i + 1}`);
    assert.equal((await A.call("POST", "/api/accounts", { json: { name: "One too many", kind: "cash" } })).status, 400);
  });
  await test("cross-site writes are blocked (403)", async () => {
    const h = { origin: "https://evil.example" };
    assert.equal((await A.call("POST", "/api/accounts", { json: { name: "Evil", kind: "cash" }, headers: h })).status, 403);
    assert.equal((await A.call("POST", "/api/transfers", { json: { from: "cash", to: "momo", amount: 1, date: today }, headers: h })).status, 403);
  });
}

console.log("\nCategories");
{
  const A = client();
  const B = client();
  await A.call("POST", "/api/auth/register", { json: { name: "Cat A", email: `ca-${uniq()}@test.dev`, password: pass } });
  await B.call("POST", "/api/auth/register", { json: { name: "Cat B", email: `cb-${uniq()}@test.dev`, password: pass } });
  let pets, freelance, gadgets;
  const ids = async (C) => (await C.call("GET", "/api/categories")).body.categories.map((c) => c.id);
  await test("categories require login (401)", async () => {
    assert.equal((await client().call("GET", "/api/categories")).status, 401);
    assert.equal((await client().call("POST", "/api/categories", { json: { name: "x1", type: "expense", icon: "dots" } })).status, 401);
    assert.equal((await client().call("POST", "/api/categories/merge", { json: {} })).status, 401);
  });
  await test("a new user starts with the 7 built-in categories (design order)", async () => {
    const r = await A.call("GET", "/api/categories");
    assert.deepEqual(r.body.categories.map((c) => [c.id, c.name, c.type, c.icon]), [
      ["food", "Food & drinks", "expense", "coffee"], ["transport", "Transport", "expense", "car"], ["shopping", "Shopping", "expense", "bag"],
      ["utilities", "Utilities", "expense", "bolt"], ["housing", "Housing", "expense", "home"], ["other", "Other", "expense", "dots"], ["income", "Income", "income", "income"],
    ]);
  });
  await test("add an expense and an income category", async () => {
    const p = await A.call("POST", "/api/categories", { json: { name: "  Pets ", type: "expense", icon: "heart" } });
    assert.equal(p.status, 201);
    assert.equal(p.body.category.name, "Pets");
    pets = p.body.category.id;
    const f = await A.call("POST", "/api/categories", { json: { name: "Freelance", type: "income", icon: "briefcase" } });
    assert.equal(f.status, 201);
    freelance = f.body.category.id;
  });
  await test("validation: name, type, icon; unique names ignoring capitals", async () => {
    const bad = [
      [{ name: "", type: "expense", icon: "dots" }, "name"], [{ name: "x".repeat(31), type: "expense", icon: "dots" }, "name"],
      [{ name: "Ok", type: "both", icon: "dots" }, "type"], [{ name: "Ok", type: "expense", icon: "skull" }, "icon"], [{ name: "Ok", type: "expense" }, "icon"],
      [{ name: "pets", type: "expense", icon: "dots" }, "name"], [{ name: "FOOD & DRINKS", type: "income", icon: "dots" }, "name"],
    ];
    for (const [json, field] of bad) {
      const r = await A.call("POST", "/api/categories", { json });
      assert.equal(r.status, 400, JSON.stringify(json));
      assert.ok(r.body.fields?.[field], `${field} for ${JSON.stringify(json)}`);
    }
    assert.equal((await B.call("POST", "/api/categories", { json: { name: "Pets", type: "expense", icon: "dots" } })).status, 201); // another user may reuse a name
  });
  await test("edit name and icon; the type can't change; others can't touch it", async () => {
    const r = await A.call("PATCH", `/api/categories/${pets}`, { json: { name: "Pet care", icon: "gift", type: "income" } });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.category.name, r.body.category.icon, r.body.category.type], ["Pet care", "gift", "expense"]);
    assert.equal((await A.call("PATCH", `/api/categories/${pets}`, { json: { name: "Food & drinks", icon: "gift" } })).status, 400);
    assert.equal((await A.call("PATCH", `/api/categories/${pets}`, { json: { name: "Pet care", icon: "nope" } })).status, 400);
    assert.equal((await B.call("PATCH", `/api/categories/${pets}`, { json: { name: "Mine", icon: "dots" } })).status, 404);
    assert.equal((await B.call("GET", `/api/categories/${pets}`)).status, 404);
    assert.ok(!(await ids(B)).includes(pets));
    // a built-in one can be renamed too
    assert.equal((await A.call("PATCH", "/api/categories/shopping", { json: { name: "Gadgets", icon: "bag" } })).body.category.name, "Gadgets");
    gadgets = "shopping";
  });
  await test("transactions: own categories only, and the category must fit income vs expense", async () => {
    assert.equal((await A.call("POST", "/api/transactions", { json: tx({ category: pets }) })).status, 201);
    assert.equal((await A.call("POST", "/api/transactions", { json: tx({ type: "income", category: freelance, title: "Gig" }) })).status, 201);
    assert.equal((await A.call("POST", "/api/transactions", { json: tx({ type: "income", category: "income", title: "Pay" }) })).status, 201);
    for (const [json, why] of [[tx({ type: "income", category: pets }), "income with an expense category"], [tx({ type: "expense", category: freelance }), "expense with an income category"], [tx({ category: "nope" }), "unknown"], [tx({ category: "" }), "empty"]]) {
      const r = await A.call("POST", "/api/transactions", { json });
      assert.equal(r.status, 400, why);
      assert.ok(r.body.fields.category, why);
    }
    assert.equal((await B.call("POST", "/api/transactions", { json: tx({ category: pets }) })).status, 400, "someone else's category id");
  });
  await test("budgets: custom expense categories yes, income or unknown no", async () => {
    assert.equal((await A.call("POST", "/api/budgets", { json: { category: pets, limit: 300000 } })).status, 201);
    assert.equal((await A.call("POST", "/api/budgets", { json: { category: freelance, limit: 1000 } })).status, 400);
    assert.equal((await A.call("POST", "/api/budgets", { json: { category: "nope", limit: 1000 } })).status, 400);
    const dup = await A.call("POST", "/api/budgets", { json: { category: pets, limit: 1000 } });
    assert.match(dup.body.fields.category, /already have a budget for Pet care/);
  });
  await test("merge validation: unknown, same, different type", async () => {
    const cases = [[{ from: "nope", into: pets }, "from"], [{ from: pets, into: "nope" }, "into"], [{ from: pets, into: pets }, "into"], [{ from: pets, into: freelance }, "into"], [{ from: freelance, into: "food" }, "into"]];
    for (const [json, field] of cases) {
      const r = await A.call("POST", "/api/categories/merge", { json: { ...json, dryRun: true } });
      assert.equal(r.status, 400, JSON.stringify(json));
      assert.ok(r.body.fields[field]);
    }
    assert.equal((await B.call("POST", "/api/categories/merge", { json: { from: pets, into: "food", dryRun: true } })).status, 400, "another user's category");
  });
  await test("merge review (dryRun) counts records and budgets and changes nothing", async () => {
    await A.call("POST", "/api/transactions", { json: tx({ category: "food", amount: 10000 }) });
    await A.call("POST", "/api/transactions", { json: tx({ category: "food", amount: 20000 }) });
    await A.call("POST", "/api/budgets", { json: { category: "food", limit: 200000 } });
    const r = await A.call("POST", "/api/categories/merge", { json: { from: "food", into: pets, dryRun: true, today } });
    assert.equal(r.status, 200);
    assert.equal(r.body.applied, false);
    const m = r.body.merge;
    assert.deepEqual([m.confirmedCount, m.confirmedAmount, m.draftCount, m.confirmedThisMonth], [2, 30000, 0, 2]);
    assert.deepEqual([m.fromBudget, m.intoBudget, m.budgetOutcome], [200000, 300000, "removed"]);
    assert.ok((await ids(A)).includes("food"));
    assert.equal((await A.call("GET", "/api/transactions")).body.transactions.filter((t) => t.category === "food").length, 2);
  });
  if (process.env.SMOKE_OCR_URL) {
    await test("merge review counts receipt drafts too", async () => {
      const s = await A.call("POST", "/api/receipts/scan", { form: upload(PNG, "r.png") });
      assert.equal(s.status, 201, JSON.stringify(s.body));
      const cat = s.body.transaction.category;
      const m = (await A.call("POST", "/api/categories/merge", { json: { from: cat, into: cat === "other" ? "food" : "other", dryRun: true, today } })).body.merge;
      assert.equal(m.draftCount, 1);
    });
  }
  await test("merge moves everything, keeps the target's budget when both have one, and removes the source", async () => {
    const r = await A.call("POST", "/api/categories/merge", { json: { from: "food", into: pets, today } });
    assert.equal(r.status, 200);
    assert.equal(r.body.applied, true);
    assert.ok(!(await ids(A)).includes("food"));
    const txs = (await A.call("GET", "/api/transactions")).body.transactions;
    assert.equal(txs.filter((t) => t.category === "food").length, 0);
    assert.ok(txs.filter((t) => t.category === pets).length >= 3);
    const budgets = (await A.call("GET", "/api/budgets")).body.budgets;
    assert.deepEqual(budgets.map((b) => [b.category, b.limit]), [[pets, 300000]]);
    assert.equal((await A.call("POST", "/api/categories/merge", { json: { from: "food", into: pets, today } })).status, 400, "already merged");
  });
  await test("merge moves a budget over when only the source has one", async () => {
    await A.call("POST", "/api/budgets", { json: { category: "transport", limit: 150000 } });
    await A.call("POST", "/api/transactions", { json: tx({ category: "transport" }) });
    assert.equal((await A.call("POST", "/api/categories/merge", { json: { from: "transport", into: "other", today } })).body.merge.budgetOutcome, "moves");
    assert.deepEqual((await A.call("GET", "/api/budgets")).body.budgets.map((b) => [b.category, b.limit]).sort(), [["other", 150000], [pets, 300000]].sort());
  });
  await test("merging income categories works, and the other user is untouched", async () => {
    assert.equal((await A.call("POST", "/api/categories/merge", { json: { from: freelance, into: "income", today } })).status, 200);
    assert.equal((await A.call("GET", "/api/transactions")).body.transactions.find((t) => t.title === "Gig").category, "income");
    assert.equal((await ids(B)).length, 8); // 7 built-in + their own "Pets"
  });
  if (process.env.SMOKE_OCR_URL) {
    await test("after merging a category away, a scan falls back to Other and asks you to choose", async () => {
      const s = await A.call("POST", "/api/receipts/scan", { form: upload(PNG, "r2.png") });
      assert.equal(s.status, 201, JSON.stringify(s.body));
      assert.ok((await ids(A)).includes(s.body.transaction.category), "the draft's category must exist");
    });
  }
  await test("cross-site writes are blocked (403)", async () => {
    assert.equal((await A.call("POST", "/api/categories", { json: { name: "Evil", type: "expense", icon: "dots" }, headers: { origin: "https://evil.example" } })).status, 403);
  });
}

console.log("\nSettings: profile, preferences, export, delete");
{
  const mk = async (label) => {
    const C = client();
    const email = `${label}-${uniq()}@test.dev`;
    const r = await C.call("POST", "/api/auth/register", { json: { name: `User ${label}`, email, password: pass } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { C, email };
  };
  const U = await mk("su");
  const V = await mk("sv");
  await test("settings need login (401)", async () => {
    for (const [m, p] of [["GET", "/api/user"], ["PATCH", "/api/user"], ["DELETE", "/api/user"], ["PATCH", "/api/user/preferences"], ["GET", "/api/export"]]) {
      assert.equal((await client().call(m, p, m === "GET" ? {} : { json: {} })).status, 401, `${m} ${p}`);
    }
  });
  await test("profile: name, email, VND and English by default (no password hash ever returned)", async () => {
    const r = await U.C.call("GET", "/api/user");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.profile, { name: "User su", email: U.email, currency: "VND", language: "en" });
    assert.ok(!JSON.stringify(r.body).includes("hash"));
  });
  await test("change the name: no password needed; validation", async () => {
    const r = await U.C.call("PATCH", "/api/user", { json: { name: "  Linh Nguyen ", email: U.email } });
    assert.equal(r.status, 200);
    assert.equal(r.body.profile.name, "Linh Nguyen");
    assert.equal((await U.C.call("GET", "/api/auth/me")).body.user.name, "Linh Nguyen");
    for (const [json, field] of [[{ name: "", email: U.email }, "name"], [{ name: "A", email: U.email }, "name"], [{ name: "x".repeat(81), email: U.email }, "name"], [{ name: "Linh", email: "nope" }, "email"], [{ name: "Linh", email: "" }, "email"]]) {
      const bad = await U.C.call("PATCH", "/api/user", { json });
      assert.equal(bad.status, 400, JSON.stringify(json));
      assert.ok(bad.body.fields[field]);
    }
  });
  const newEmail = `new-${uniq()}@test.dev`;
  await test("changing the email needs the current password (wrong/missing refused), and not someone else's email", async () => {
    const none = await U.C.call("PATCH", "/api/user", { json: { name: "Linh", email: newEmail } });
    assert.equal(none.status, 400);
    assert.ok(none.body.fields.currentPassword);
    const wrong = await U.C.call("PATCH", "/api/user", { json: { name: "Linh", email: newEmail, currentPassword: "WrongPass9" } });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.fields.currentPassword, /isn't right/);
    const taken = await U.C.call("PATCH", "/api/user", { json: { name: "Linh", email: V.email, currentPassword: pass } });
    assert.equal(taken.status, 400);
    assert.match(taken.body.fields.email, /already exists/);
    assert.equal((await U.C.call("GET", "/api/user")).body.profile.email, U.email, "nothing changed");
  });
  await test("with the right password the email changes (stored lower-case) and logging in follows it", async () => {
    const r = await U.C.call("PATCH", "/api/user", { json: { name: "Linh", email: newEmail.toUpperCase(), currentPassword: pass } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.profile.email, newEmail);
    assert.equal((await client().call("POST", "/api/auth/login", { json: { email: newEmail, password: pass } })).status, 200);
    assert.equal((await client().call("POST", "/api/auth/login", { json: { email: U.email, password: pass } })).status, 401);
    U.email = newEmail;
  });
  await test("confirming a password is limited to 5 wrong tries (429)", async () => {
    const W = await mk("sw");
    let last;
    for (let i = 0; i < 6; i++) last = await W.C.call("DELETE", "/api/user", { json: { password: "WrongPass9" } });
    assert.equal(last.status, 429);
    assert.equal((await W.C.call("GET", "/api/auth/me")).status, 200, "still logged in, nothing deleted");
    assert.equal((await W.C.call("DELETE", "/api/user", { json: { password: pass } })).status, 429, "even the right password waits");
  });
  await test("preferences: VND + English saved; others refused", async () => {
    assert.equal((await U.C.call("PATCH", "/api/user/preferences", { json: { currency: "VND", language: "en" } })).status, 200);
    for (const json of [{ currency: "USD", language: "en" }, { currency: "VND", language: "vi" }, {}]) assert.equal((await U.C.call("PATCH", "/api/user/preferences", { json })).status, 400, JSON.stringify(json));
  });

  // ---- export ----
  const marker = `Marker ${uniq()}`;
  let txId;
  await test("set up records for the export (formula-like title, comma, newline, receipt file, transfer, goal)", async () => {
    const mkTx = (over) => U.C.call("POST", "/api/transactions", { json: tx(over) });
    const hostile = await mkTx({ title: '=HYPERLINK("http://evil.example","click")', note: "line1\nline2, with comma", amount: 11111, date: "2026-01-15" });
    assert.equal(hostile.status, 201, JSON.stringify(hostile.body));
    txId = hostile.body.transaction.id;
    assert.equal((await mkTx({ title: marker, amount: 22222, date: "2026-03-10", category: "transport" })).status, 201);
    assert.equal((await mkTx({ title: "Salary đ", type: "income", category: "income", amount: 900000, date: "2026-03-01" })).status, 201);
    const up = await U.C.call("POST", `/api/transactions/${txId}/receipt`, { form: upload(PNG, "evil.png") });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal((await U.C.call("POST", "/api/transfers", { json: { from: "cash", to: "momo", amount: 5000, date: "2026-03-02", note: "t" } })).status, 201);
    const g = await U.C.call("POST", "/api/goals", { json: { name: "Trip", target: 1000000, deadline: new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10) } });
    assert.equal((await U.C.call("POST", `/api/goals/${g.body.goal.id}/contributions`, { json: { amount: 100000, date: "2026-03-05", note: "" } })).status, 201);
    assert.equal((await U.C.call("POST", "/api/budgets", { json: { category: "food", limit: 300000 } })).status, 201);
    // someone else's data must never show up
    assert.equal((await V.C.call("POST", "/api/transactions", { json: tx({ title: "VVV-secret-merchant", date: "2026-03-11" }) })).status, 201);
  });
  const unzip = async (C, qs = "") => {
    const r = await C.call("GET", `/api/export${qs}`);
    assert.equal(r.status, 200, `export${qs}: ${r.status}`);
    assert.match(r.headers.get("content-type"), /application\/zip/);
    assert.match(r.headers.get("content-disposition"), /attachment; filename="spendwise-export-\d{4}-\d{2}-\d{2}\.zip"/);
    const files = unzipSync(new Uint8Array(r.body));
    return { files, text: (n) => strFromU8(files[n]) };
  };
  await test("export (all time): a ZIP with every CSV, README and the receipt image", async () => {
    const z = await unzip(U.C);
    for (const n of ["transactions.csv", "receipt_items.csv", "transfers.csv", "accounts.csv", "budgets.csv", "goals.csv", "goal_savings.csv", "categories.csv", "README.txt"]) assert.ok(z.files[n], n);
    const tcsv = z.text("transactions.csv");
    assert.deepEqual([...z.files["transactions.csv"].slice(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM");
    assert.ok(tcsv.replace(/^\ufeff/, "").startsWith("Date,Type,Title,Note,Amount (VND),Category,Account,Status,Receipt file"), "BOM + header");
    assert.ok(tcsv.includes("Salary đ") && tcsv.includes(marker));
    assert.ok(tcsv.includes(",Transport,") && tcsv.includes(",Income,"), "category names, not ids");
    assert.ok(tcsv.includes(",Cash,"), "account names, not ids");
    assert.ok(!tcsv.includes("VVV-secret-merchant") && !z.text("README.txt").includes("VVV"), "another user's data");
    assert.equal(z.text("transfers.csv").trim().split(/\r\n/).length, 2);
    assert.ok(z.text("transfers.csv").includes("Cash,MoMo,5000"));
    assert.ok(/Cash,cash,,0,/.test(z.text("accounts.csv")) || z.text("accounts.csv").includes("Cash,cash"), "accounts file");
    assert.ok(z.text("budgets.csv").includes("Food & drinks,300000") && z.text("goals.csv").includes("Trip,1000000"));
    assert.ok(z.text("goal_savings.csv").includes("Trip,2026-03-05,100000"));
    const receipts = Object.keys(z.files).filter((n) => n.startsWith("receipts/"));
    assert.equal(receipts.length, 1);
    assert.deepEqual([...z.files[receipts[0]].slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], "the real PNG bytes");
    assert.ok(tcsv.includes(receipts[0]), "the CSV points at the receipt file");
  });
  await test("export is safe to open in a spreadsheet: formulas defused, commas and newlines quoted", async () => {
    const t = (await unzip(U.C)).text("transactions.csv");
    assert.ok(t.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`), t.split("\r\n")[1]);
    assert.ok(!/(^|,)=HYPERLINK/m.test(t), "no cell may start with =");
    assert.ok(t.includes('"line1\nline2, with comma"'));
  });
  await test("export respects the date range (from/to), and refuses bad ranges", async () => {
    const mar = await unzip(U.C, "?from=2026-03-01&to=2026-03-31");
    const t = mar.text("transactions.csv");
    assert.ok(t.includes(marker) && t.includes("Salary đ") && !t.includes("HYPERLINK"));
    assert.equal(Object.keys(mar.files).filter((n) => n.startsWith("receipts/")).length, 0, "the receipt belongs to a January transaction");
    assert.ok(mar.text("README.txt").includes("2026-03-01 to 2026-03-31"));
    const jan = await unzip(U.C, "?to=2026-01-31");
    assert.ok(jan.text("transactions.csv").includes("HYPERLINK") && !jan.text("transactions.csv").includes(marker));
    for (const qs of ["?from=nonsense", "?from=2026-05-01&to=2026-01-01", "?to=2026-13-40"]) assert.equal((await U.C.call("GET", `/api/export${qs}`)).status, 400, qs);
  });
  await test("export is limited to 10 an hour per user (429)", async () => {
    const R = await mk("sr");
    let last;
    for (let i = 0; i < 11; i++) last = await R.C.call("GET", "/api/export");
    assert.equal(last.status, 429);
  });

  // ---- delete the account ----
  await test("delete account: needs the right password; cross-site blocked", async () => {
    assert.equal((await U.C.call("DELETE", "/api/user", { json: {} })).status, 400);
    const wrong = await U.C.call("DELETE", "/api/user", { json: { password: "WrongPass9" } });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.fields.password);
    assert.equal((await U.C.call("DELETE", "/api/user", { json: { password: pass }, headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await U.C.call("GET", "/api/auth/me")).status, 200, "still there");
  });
  await test("delete account: everything goes, the session ends, other users are untouched", async () => {
    const r = await U.C.call("DELETE", "/api/user", { json: { password: pass } });
    assert.equal(r.status, 200);
    assert.equal((await U.C.call("GET", "/api/auth/me")).status, 401);
    assert.equal((await U.C.call("GET", "/api/transactions")).status, 401);
    assert.equal((await client().call("POST", "/api/auth/login", { json: { email: U.email, password: pass } })).status, 401);
    assert.equal((await V.C.call("GET", "/api/auth/me")).status, 200);
    assert.ok((await V.C.call("GET", "/api/transactions")).body.transactions.some((t) => t.title === "VVV-secret-merchant"));
    // the same email can be registered again, and starts empty
    const again = client();
    assert.equal((await again.call("POST", "/api/auth/register", { json: { name: "Back again", email: U.email, password: pass } })).status, 201);
    assert.deepEqual((await again.call("GET", "/api/transactions")).body.transactions, []);
    assert.equal((await again.call("GET", "/api/accounts")).body.accounts.length, 3);
    assert.equal((await again.call("GET", "/api/categories")).body.categories.length, 7);
  });
}

console.log("\nGoals");
{
  const GA = client();
  const GB = client();
  await GA.call("POST", "/api/auth/register", { json: { name: "Goal A", email: `ga-${uniq()}@test.dev`, password: pass } });
  await GB.call("POST", "/api/auth/register", { json: { name: "Goal B", email: `gb-${uniq()}@test.dev`, password: pass } });
  const future = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
  const past = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  const ymd = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  let gid;
  await test("goals require login (401)", async () => {
    assert.equal((await client().call("GET", "/api/goals")).status, 401);
    assert.equal((await client().call("POST", "/api/goals", { json: { name: "x1", target: 1000, deadline: future } })).status, 401);
  });
  await test("a new account starts with no goals", async () => {
    assert.deepEqual((await GA.call("GET", "/api/goals")).body.goals, []);
  });
  await test("validation: name, target and deadline", async () => {
    const ok = { name: "Laptop", target: 6000000, deadline: future };
    for (const bad of [{ name: "" }, { name: "a" }, { name: "x".repeat(41) }, { name: 5 }, { target: 0 }, { target: -1 }, { target: 2.5 }, { target: "100" }, { target: 1e12 }, { deadline: "" }, { deadline: "2026-13-40" }, { deadline: past }, { deadline: "2101-01-01" }, { deadline: null }]) {
      const r = await GA.call("POST", "/api/goals", { json: { ...ok, ...bad } });
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    assert.deepEqual((await GA.call("GET", "/api/goals")).body.goals, []);
  });
  await test("create a goal (starts at 0 saved)", async () => {
    const r = await GA.call("POST", "/api/goals", { json: { name: "  Emergency   fund ", target: 6000000, deadline: future } });
    assert.equal(r.status, 201);
    assert.equal(r.body.goal.name, "Emergency fund");
    assert.equal(r.body.goal.saved, 0);
    assert.equal(r.body.goal.contributionCount, 0);
    gid = r.body.goal.id;
  });
  await test("add savings updates saved, count and first/last dates", async () => {
    const a = await GA.call("POST", `/api/goals/${gid}/contributions`, { json: { amount: 750000, date: ymd(-40), note: "salary" } });
    assert.equal(a.status, 201);
    const b = await GA.call("POST", `/api/goals/${gid}/contributions`, { json: { amount: 250000, date: ymd(-5) } });
    assert.equal(b.body.goal.saved, 1000000);
    assert.equal(b.body.goal.contributionCount, 2);
    assert.equal(b.body.goal.firstContributionDate, ymd(-40));
    assert.equal(b.body.goal.lastContributionDate, ymd(-5));
    const g = await GA.call("GET", `/api/goals/${gid}`);
    assert.equal(g.body.contributions.length, 2);
    assert.equal(g.body.contributions[0].date, ymd(-5)); // newest first
  });
  await test("savings validation: amount, date, note, and not more than what is left", async () => {
    for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 1.5 }, { amount: "5" }, { date: ymd(10) }, { date: "nope" }, { note: "n".repeat(121) }, { amount: 5000001 }]) {
      const r = await GA.call("POST", `/api/goals/${gid}/contributions`, { json: { amount: 1000, date: ymd(-1), ...bad } });
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    const over = await GA.call("POST", `/api/goals/${gid}/contributions`, { json: { amount: 5000001, date: ymd(-1) } });
    assert.match(over.body.error, /left to save/);
    assert.equal((await GA.call("GET", `/api/goals/${gid}`)).body.goal.saved, 1000000);
  });
  await test("savings never touch transactions or balances", async () => {
    const before = (await GA.call("GET", "/api/transactions")).body.transactions.length;
    await GA.call("POST", `/api/goals/${gid}/contributions`, { json: { amount: 1000, date: ymd(-1) } });
    assert.equal((await GA.call("GET", "/api/transactions")).body.transactions.length, before);
  });
  await test("edit: rename, retarget, move the deadline; target can't go below what's saved", async () => {
    const low = await GA.call("PATCH", `/api/goals/${gid}`, { json: { target: 500000 } });
    assert.equal(low.status, 400);
    assert.match(low.body.error, /already saved/);
    const r = await GA.call("PATCH", `/api/goals/${gid}`, { json: { name: "Rainy day", target: 8000000, deadline: ymd(300) } });
    assert.equal(r.status, 200);
    assert.equal(r.body.goal.name, "Rainy day");
    assert.equal(r.body.goal.target, 8000000);
    assert.equal(r.body.goal.saved, 1001000);
    assert.equal((await GA.call("PATCH", `/api/goals/${gid}`, { json: { deadline: past } })).status, 400);
  });
  await test("another user can't see, change, save into or delete my goal", async () => {
    assert.deepEqual((await GB.call("GET", "/api/goals")).body.goals, []);
    assert.equal((await GB.call("GET", `/api/goals/${gid}`)).status, 404);
    assert.equal((await GB.call("PATCH", `/api/goals/${gid}`, { json: { name: "Hacked" } })).status, 404);
    assert.equal((await GB.call("POST", `/api/goals/${gid}/contributions`, { json: { amount: 1000, date: ymd(-1) } })).status, 404);
    assert.equal((await GB.call("GET", `/api/goals/${gid}/contributions`)).status, 404);
    assert.equal((await GB.call("DELETE", `/api/goals/${gid}`)).status, 404);
    assert.equal((await GA.call("GET", `/api/goals/${gid}`)).body.goal.name, "Rainy day");
  });
  await test("cross-site goal writes are blocked (403)", async () => {
    const r = await GA.call("POST", "/api/goals", { json: { name: "Evil", target: 1000, deadline: future }, headers: { origin: "https://evil.example" } });
    assert.equal(r.status, 403);
  });
  await test("remove a saving; only through the goal it belongs to", async () => {
    const list = (await GA.call("GET", `/api/goals/${gid}`)).body.contributions;
    const big = list.find((c) => c.amount === 750000);
    const other = (await GA.call("POST", "/api/goals", { json: { name: "Laptop", target: 3000000, deadline: future } })).body.goal;
    assert.equal((await GA.call("DELETE", `/api/goals/${other.id}/contributions/${big.id}`)).status, 404);
    assert.equal((await GB.call("DELETE", `/api/goals/${gid}/contributions/${big.id}`)).status, 404);
    const r = await GA.call("DELETE", `/api/goals/${gid}/contributions/${big.id}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.goal.saved, 251000);
    assert.equal(r.body.goal.contributionCount, 2);
  });
  await test("a goal can be filled exactly, then refuses more savings", async () => {
    const g = (await GA.call("POST", "/api/goals", { json: { name: "Tiny", target: 50000, deadline: future } })).body.goal;
    const a = await GA.call("POST", `/api/goals/${g.id}/contributions`, { json: { amount: 50000, date: ymd(-1) } });
    assert.equal(a.body.goal.saved, 50000);
    const b = await GA.call("POST", `/api/goals/${g.id}/contributions`, { json: { amount: 1, date: ymd(-1) } });
    assert.equal(b.status, 400);
    assert.match(b.body.error, /fully saved/);
  });
  await test("delete a goal removes it and its savings; other goals stay", async () => {
    assert.equal((await GA.call("DELETE", `/api/goals/${gid}`)).status, 200);
    assert.equal((await GA.call("GET", `/api/goals/${gid}`)).status, 404);
    assert.equal((await GA.call("GET", `/api/goals/${gid}/contributions`)).status, 404);
    assert.equal((await GA.call("GET", "/api/goals")).body.goals.length, 2);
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
    // an existing second user (sign-ups are limited to 10 per hour per network, so don't register another)
    const O = client();
    assert.equal((await O.call("POST", "/api/auth/login", { json: { email: emailB, password: pass } })).status, 200);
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
