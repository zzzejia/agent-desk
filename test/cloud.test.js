import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import worker from "../cloud/worker.js";
import { derive, door, lock, newKey, unlock } from "../src/crypto.js";
import * as page from "../page/lock.js";
import { link, why } from "../src/send.js";
import { phone, explain } from "../src/cloud.js";
import { run } from "../src/server.js";
import { load } from "../src/store.js";

// A stand-in for D1 on top of node:sqlite.
function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => stmt(sql, a),
    async all() {
      const q = db.prepare(sql);
      return /^\s*select/i.test(sql) ? { results: q.all(...args) } : { results: [], meta: { changes: Number(q.run(...args).changes) } };
    },
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.all())) };
}

const key = newKey();
const { word } = derive(key);
const env = () => ({ DB: d1(), DOOR: door(word), ASSETS: { fetch: async () => new Response("<h1>page</h1>", { headers: { "Content-Type": "text/html" } }) } });
const call = (e, path, { method = "GET", body, auth = word } = {}) =>
  worker.fetch(new Request(`https://x.test${path}`, { method, body, headers: auth ? { Authorization: `Bearer ${auth}` } : {} }), e);
const put = (e, name, at, bodyText = "AAAA") => call(e, `/api/box/${name}`, { method: "PUT", body: JSON.stringify({ at, body: bodyText }) });

test("worker: needs the sign-in word", async () => {
  const e = env();
  assert.equal((await call(e, "/api/all", { auth: null })).status, 401);
  assert.equal((await call(e, "/api/all", { auth: "wrong" })).status, 401);
  assert.equal((await call(e, "/api/all")).status, 200);
  assert.equal((await call({ ...e, DOOR: "" }, "/api/all")).status, 401);
});

test("worker: boxes go in and come out, prefs only when newer", async () => {
  const e = env();
  assert.deepEqual((await (await call(e, "/api/all")).json()).boxes, {});
  assert.equal((await put(e, "live", 5, "bGl2ZQ==")).status, 200);
  assert.equal((await put(e, "live", 4, "b2xk")).status, 200); // live is taken as it comes
  assert.equal((await put(e, "prefs", 10, "bmV3")).status, 200);
  const stale = await put(e, "prefs", 9, "b2xk");
  assert.equal(stale.status, 409); // the sender learns that it was not saved
  const all = await (await call(e, "/api/all")).json();
  assert.equal(all.boxes.live.body, "b2xk");
  assert.deepEqual(all.boxes.prefs, { at: 10, body: "bmV3" });
  assert.ok(Math.abs(all.now - Date.now()) < 5000);
});

test("worker: reading a new database writes nothing, and a used-up day says so", async () => {
  const e = env(),
    ran = [];
  const full = "D1_ERROR: Your account has exceeded D1's free tier daily row write limit.";
  const { DB } = e;
  e.DB = {
    prepare: (sql) => (ran.push(sql), DB.prepare(sql)),
    batch: async () => {
      throw new Error(full);
    },
  };
  assert.deepEqual((await (await call(e, "/api/all")).json()).boxes, {});
  assert.ok(ran.every((sql) => /^select/i.test(sql)));
  assert.equal((await put(e, "live", 1)).status, 429);
  await assert.rejects(link({ address: "x.test", key }, (u, i) => worker.fetch(new Request(u, i), e)).put("live", { at: 1 }), (x) => /midnight UTC/.test(why(x)));
});

test("worker: refuses bad boxes, big boxes, wrong names and methods", async () => {
  const e = env();
  assert.equal((await call(e, "/api/box/live", { method: "PUT", body: "nope" })).status, 400);
  assert.equal((await call(e, "/api/box/live", { method: "PUT", body: JSON.stringify({ at: "x", body: "AA" }) })).status, 400);
  assert.equal((await put(e, "live", 1, "<script>")).status, 400);
  assert.equal((await put(e, "live", 1, "A".repeat(1_500_001))).status, 413);
  assert.equal((await put(e, "other", 1)).status, 404);
  assert.equal((await call(e, "/api/box/live")).status, 405);
  assert.equal((await call(e, "/api/nothing")).status, 404);
});

test("worker: every answer carries the security headers; the API is never cached", async () => {
  const e = env();
  for (const r of [await call(e, "/"), await call(e, "/api/all"), await call(e, "/api/all", { auth: null })]) {
    assert.match(r.headers.get("Content-Security-Policy"), /^default-src 'none'; script-src 'self'/);
    assert.match(r.headers.get("Content-Security-Policy"), /frame-ancestors 'none'$/);
    assert.equal(r.headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(r.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(r.headers.get("X-Robots-Tag"), "noindex");
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
  }
  assert.equal((await call(e, "/api/all")).headers.get("Cache-Control"), "no-store");
  assert.equal(await (await call(e, "/", { auth: null })).text(), "<h1>page</h1>");
});

test("locked boxes: the Worker only ever sees ciphertext", async () => {
  const e = env();
  const fetch = (url, init) => worker.fetch(new Request(url, init), e);
  const tie = link({ address: "x.test", key }, fetch);
  await tie.put("prefs", { v: 1, at: 7, secret: "chat title nobody should read" });
  const stored = (await (await call(e, "/api/all")).json()).boxes.prefs;
  assert.ok(!Buffer.from(stored.body, "base64").toString("latin1").includes("chat title"));
  assert.equal((await tie.prefs()).doc.secret, "chat title nobody should read");
  assert.throws(() => unlock(derive(key).lockKey, "live", stored.body)); // box name is part of the lock
});

test("locked boxes: the phone page and this program read each other's boxes", async () => {
  const k = newKey();
  const mine = derive(k);
  const theirs = await page.keys(page.unb64url(k));
  assert.equal(theirs.door, mine.word);
  assert.deepEqual(await page.unlock(theirs, "live", lock(mine.lockKey, "live", { a: "ö" })), { a: "ö" });
  assert.deepEqual(unlock(mine.lockKey, "prefs", await page.lock(theirs, "prefs", { b: [1] })), { b: [1] });
});

// The running loop against the real Worker code.
test("run: sends live every time, board when it changed, and takes newer settings from the phone", async () => {
  process.env.AGENT_DESK_HOME = mkdtempSync(join(tmpdir(), "ad-run-"));
  const { save } = await import("../src/store.js");
  const e = env();
  const log = [];
  const fetch = (url, init) => (log.push(`${init?.method || "GET"} ${new URL(url).pathname}`), worker.fetch(new Request(url, init), e));
  save("cloud.json", { address: "x.test", key, worker: "agent-desk" });
  let n = 0;
  const collect = async () => ({ live: { v: 1, at: ++n, chats: [] }, board: { v: 1, at: n, projects: [] } });
  // the phone changed its settings before the computer heard from it
  await link({ address: "x.test", key }, fetch).put("prefs", { v: 1, at: 500, open: "days", dollars: false, pins: [], projects: {}, chats: {} });
  log.length = 0;
  const { server, stop } = await run({ port: 0, collect, fetch, home: tmpdir() });
  const port = server.address().port;
  await new Promise((r) => setTimeout(r, 300));
  const all = await (await globalThis.fetch(`http://127.0.0.1:${port}/api/all`)).json();
  assert.equal(all.phone, "x.test");
  assert.equal(all.plain, true);
  assert.equal(all.prefs.open, "days"); // adopted from the phone
  assert.equal(load("prefs.json").at, 500);
  assert.ok(log.includes("PUT /api/box/live") && log.includes("PUT /api/box/board"));
  assert.ok(!log.includes("PUT /api/box/prefs")); // nothing newer here to send
  // a change made on the computer travels to the phone
  const r = await globalThis.fetch(`http://127.0.0.1:${port}/api/prefs`, {
    method: "PUT",
    headers: { "X-Desk": "1" },
    body: JSON.stringify({ ...all.prefs, at: 900, dollars: true }),
  });
  assert.equal(r.status, 200);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await link({ address: "x.test", key }, fetch).prefs()).at, 900);
  // the phone was faster: an older change made here gives way at once
  await link({ address: "x.test", key }, fetch).put("prefs", { ...all.prefs, at: 2000, open: "now" });
  await globalThis.fetch(`http://127.0.0.1:${port}/api/prefs`, { method: "PUT", headers: { "X-Desk": "1" }, body: JSON.stringify({ ...all.prefs, at: 1500 }) });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(load("prefs.json").at, 2000);
  stop();
});

test("run: after --new-key, settings locked with the old key are replaced, not a dead end", async () => {
  process.env.AGENT_DESK_HOME = mkdtempSync(join(tmpdir(), "ad-rekey-"));
  const { save } = await import("../src/store.js");
  const old = newKey(),
    e = env();
  const fetch = (url, init) => worker.fetch(new Request(url, init), e);
  await put(e, "prefs", 500, lock(derive(old).lockKey, "prefs", { v: 1, at: 500 }));
  save("cloud.json", { address: "x.test", key, worker: "agent-desk" });
  save("prefs.json", { v: 1, at: 400, open: "days", dollars: false, pins: [], projects: {}, chats: {} });
  const collect = async () => ({ live: { v: 1, at: 1, chats: [] }, board: { v: 1, at: 1, projects: [] } });
  const { server, stop } = await run({ port: 0, collect, fetch, home: tmpdir() });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const now = await link({ address: "x.test", key }, fetch).prefs();
    assert.equal(now.doc?.open, "days"); // the computer's settings, open to the new key
    assert.ok(now.at > 500);
    const s = await (await globalThis.fetch(`http://127.0.0.1:${server.address().port}/api/status`)).json();
    assert.equal(s.lastSend.ok, true);
  } finally {
    stop();
  }
});

// wrangler stand-in
const root = () => {
  const r = mkdtempSync(join(tmpdir(), "ad-root-"));
  cpSync(new URL("../cloud", import.meta.url), join(r, "cloud"), { recursive: true });
  mkdirSync(join(r, "page"));
  writeFileSync(join(r, "page", "index.html"), "<p>hi</p>");
  return r;
};
function harness({ whoami = [{ loggedIn: true, accounts: [{ id: "acc1", name: "Me" }] }], versions = null, answers = [], deployFail = null, up = true, dbs = [] } = {}) {
  const calls = [],
    said = [],
    asked = [];
  let live = null, // the lock the answering version has; a new one takes over after a few tries, as on Cloudflare
    next = null,
    lag = 0;
  const who = [...whoami];
  const d = {
    say: (s) => said.push(s),
    ask: async (q, def) => (asked.push(q), answers.length ? answers.shift() : (def ?? "")),
    sleep: async () => {},
    fetch: async (url, o) => {
      assert.ok(load("cloud.json")?.key); // saved before the wait, or a closed terminal loses the key
      if (!up) return { status: 530 };
      if (lag-- <= 0) live = next;
      return { status: door(o?.headers?.Authorization?.slice(7) ?? "") === live ? 200 : 401 };
    },
    async wr(args, o = {}) {
      calls.push({ args, env: o.env, cwd: o.cwd });
      if (args[0] === "whoami") {
        const w = who[0];
        return w.err ? { code: 1, out: "", err: w.err } : { code: w.loggedIn ? 0 : 1, out: JSON.stringify(w), err: "" };
      }
      if (args[0] === "login") {
        if (who.length > 1) who.shift();
        return { code: 0, out: "", err: "" };
      }
      if (args[0] === "d1") return { code: 0, out: JSON.stringify(dbs.map((name) => ({ name }))), err: "" };
      if (versions === "garbled" && args[0] === "versions") return { code: 0, out: "All is well.", err: "" };
      if (args[0] === "versions")
        return versions === "missing" || !versions
          ? { code: 1, out: "", err: "A request to the Cloudflare API failed. [code: 10007]" }
          : { code: 0, out: JSON.stringify(versions), err: "" };
      if (args[0] === "deploy") {
        if (deployFail) return { code: 1, out: "", err: deployFail };
        writeFileSync(
          o.env.WRANGLER_OUTPUT_FILE_PATH,
          JSON.stringify({ type: "wrangler-session" }) + "\n" + JSON.stringify({ type: "deploy", targets: ["https://agent-desk.me.workers.dev"] }) + "\n",
        );
        const f = join(o.cwd, "wrangler.json");
        const c = JSON.parse(readFileSync(f));
        next = c.vars.DOOR;
        lag = 3;
        c.d1_databases[0].database_id = "db-123";
        writeFileSync(f, JSON.stringify(c)); // what wrangler does
        return { code: 0, out: "", err: "" };
      }
      throw new Error("unexpected " + args);
    },
  };
  return { d, calls, said, asked, takes: (key) => door(derive(key).word) === live };
}
const fresh = () => {
  process.env.AGENT_DESK_HOME = mkdtempSync(join(tmpdir(), "ad-home-"));
  return join(process.env.AGENT_DESK_HOME, "deploy");
};

test("phone: first deploy logs in, deploys, waits, saves the key and the address", async () => {
  const dir = fresh();
  const h = harness({ whoami: [{ loggedIn: false }, { loggedIn: true, accounts: [{ id: "acc1", name: "Me" }] }] });
  const r = await phone({ dir, root: root() }, h.d);
  assert.equal(r.ok, true);
  assert.equal(r.address, "agent-desk.me.workers.dev");
  assert.ok(h.takes(r.key)); // the QR code waits until the page takes this key
  assert.ok(h.calls.some((c) => c.args[0] === "login"));
  const dep = h.calls.find((c) => c.args[0] === "deploy");
  assert.deepEqual(dep.args, ["deploy", "--message", "agent-desk", "--tag", "agent-desk"]);
  assert.equal(dep.env.CLOUDFLARE_ACCOUNT_ID, "acc1");
  const conf = JSON.parse(readFileSync(join(dir, "wrangler.json")));
  assert.equal(conf.vars.DOOR, door(derive(r.key).word)); // only the hash goes to Cloudflare
  assert.ok(!readFileSync(join(dir, "wrangler.json"), "utf8").includes(r.key));
  assert.ok(existsSync(join(dir, "public", "index.html")) && existsSync(join(dir, "worker.js")));
  assert.deepEqual({ a: load("cloud.json").address, k: load("cloud.json").key }, { a: r.address, k: r.key });
});

test("phone: a slow first download says that it is still going, then stops saying it", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = fresh(),
    h = harness(),
    wr = h.d.wr;
  h.d.wr = (args, o) => (args[0] === "whoami" && t.mock.timers.tick(150000), wr(args, o));
  assert.equal((await phone({ dir }, h.d)).ok, true);
  t.mock.timers.tick(600000);
  assert.equal(h.said.filter((s) => /Still downloading/.test(s)).length, 2);
});

test("phone: again keeps the key and the database, --new-key changes only the key", async () => {
  const dir = fresh(),
    rt = root();
  const first = await phone({ dir, root: rt }, harness().d);
  const again = await phone({ dir, root: rt }, harness({ versions: [{ annotations: { "workers/tag": "agent-desk" } }] }).d);
  assert.equal(again.key, first.key);
  assert.equal(JSON.parse(readFileSync(join(dir, "wrangler.json"))).d1_databases[0].database_id, "db-123");
  const next = await phone({ dir, root: rt, newKey: true }, harness({ versions: [{ annotations: { "workers/tag": "agent-desk" } }] }).d);
  assert.notEqual(next.key, first.key);
  assert.equal(load("cloud.json").key, next.key);
  assert.equal(JSON.parse(readFileSync(join(dir, "wrangler.json"))).d1_databases[0].database_id, "db-123");
});

test("phone: never writes over a Worker that is not ours", async () => {
  const dir = fresh();
  const h = harness({ versions: [{ annotations: {} }, { annotations: { "workers/tag": "something-else" } }] });
  const r = await phone({ dir, root: root() }, h.d);
  assert.equal(r.ok, false);
  assert.ok(!h.calls.some((c) => c.args[0] === "deploy"));
  assert.match(h.said.join("\n"), /did not make it\. Nothing was changed[\s\S]*--name my-desk/);
  assert.equal(load("cloud.json"), null);
});

test("phone: a Worker of ours from another computer asks first", async () => {
  const mine = [{ annotations: { "workers/tag": "agent-desk" } }];
  let h = harness({ versions: mine, answers: [false] });
  assert.equal((await phone({ dir: fresh(), root: root() }, h.d)).ok, false);
  assert.ok(!h.calls.some((c) => c.args[0] === "deploy"));
  assert.match(h.said.join("\n"), /one computer/);
  h = harness({ versions: mine, answers: [true] });
  assert.equal((await phone({ dir: fresh(), root: root() }, h.d)).ok, true);
});

test("phone: an answer it cannot read, or a database that is not ours, changes nothing", async () => {
  for (const o of [{ versions: "garbled" }, { dbs: ["agent-desk"] }]) {
    const h = harness(o);
    assert.equal((await phone({ dir: fresh(), root: root() }, h.d)).ok, false);
    assert.ok(!h.calls.some((c) => c.args[0] === "deploy"));
    assert.match(h.said.join(""), /[Nn]othing was changed/);
  }
  // a first try that failed after making the database can be repeated
  const dir = fresh();
  assert.equal((await phone({ dir, root: root() }, harness({ deployFail: "something strange" }).d)).ok, false);
  assert.equal((await phone({ dir, root: root() }, harness({ dbs: ["agent-desk"] }).d)).ok, true);
});

test("phone: an update keeps the person's own domain", async () => {
  const dir = fresh(),
    rt = root(),
    ours = [{ annotations: { "workers/tag": "agent-desk" } }];
  await phone({ dir, root: rt, domain: "desk.example.com" }, harness().d);
  await phone({ dir, root: rt }, harness({ versions: ours }).d);
  assert.equal(JSON.parse(readFileSync(join(dir, "wrangler.json"))).routes[0].pattern, "desk.example.com");
  await phone({ dir, root: rt }, harness({ versions: ours }).d);
  assert.equal(load("cloud.json").domain, "desk.example.com");
});

test("phone: more than one account asks which", async () => {
  const two = {
    loggedIn: true,
    accounts: [
      { id: "a1", name: "Work" },
      { id: "a2", name: "Home" },
    ],
  };
  const h = harness({ whoami: [two], answers: ["2"] });
  const r = await phone({ dir: fresh(), root: root() }, h.d);
  assert.equal(r.ok, true);
  assert.equal(h.calls.find((c) => c.args[0] === "deploy").env.CLOUDFLARE_ACCOUNT_ID, "a2");
  assert.equal(load("cloud.json").account, "a2");
  const none = harness({ whoami: [two], answers: ["9"] });
  assert.equal((await phone({ dir: fresh(), root: root() }, none.d)).ok, false);
});

test("phone: says what to do for no network, no workers.dev name, no account, a failed login", async () => {
  const cut = harness({ whoami: [{ err: "npm error code ENOENT\nnpm error path /x/.npm/_npx/1/package.json" }] }); // a first download that was cut off
  assert.equal((await phone({ dir: fresh(), root: root() }, cut.d)).ok, false);
  assert.match(cut.said.join("\n"), /Delete the folder ~\/\.npm\/_npx/);
  assert.ok(!cut.calls.some((c) => c.args[0] === "login"));

  let h = harness({ whoami: [{ err: "fetch failed: getaddrinfo ENOTFOUND api.cloudflare.com" }] });
  assert.equal((await phone({ dir: fresh(), root: root() }, h.d)).ok, false);
  assert.match(h.said.join(""), /Cannot reach Cloudflare/);
  h = harness({ deployFail: "You need to register a workers.dev subdomain before publishing" });
  assert.equal((await phone({ dir: fresh(), root: root() }, h.d)).ok, false);
  assert.match(h.said.join(""), /no workers\.dev name yet/);
  h = harness({ whoami: [{ loggedIn: true, accounts: [] }] });
  assert.equal((await phone({ dir: fresh(), root: root() }, h.d)).ok, false);
  assert.match(h.said.join(""), /no Cloudflare account/);
  h = harness({ deployFail: "something strange" });
  assert.equal((await phone({ dir: fresh(), root: root() }, h.d)).ok, false);
  assert.match(h.said.join(""), /stopped with the message above/);
  assert.equal(load("cloud.json"), null);
  assert.match(explain("Could not route to desk.example.com, zone not found"), /domain/);
});

test("phone: an address that does not answer is saved, and says to try again", async () => {
  const h = harness({ up: false });
  const r = await phone({ dir: fresh(), root: root() }, h.d);
  assert.equal(r.ok, false);
  assert.equal(load("cloud.json").address, "agent-desk.me.workers.dev");
  assert.match(h.said.join(""), /again in a minute/);
});
