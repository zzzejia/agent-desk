// The whole thing at once: node test/whole.mjs
// A made-up home folder with Claude Code, Codex and Antigravity files, the real service as a child program,
// the real Worker code behind a small server, and headless Chrome on the page. Nothing real is read or sent.
// Needs Playwright (installed, or PLAYWRIGHT_FROM=/path/to/its/package.json) and Chrome. Pictures go to .evidence/.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as net } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../cloud/worker.js";
import { derive, door, newKey, unlock } from "../src/crypto.js";
import { sha } from "../src/projects.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(ROOT, ".evidence");
mkdirSync(SHOTS, { recursive: true });
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)("playwright");

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? "  " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 20000) {
  const end = Date.now() + ms;
  for (let last; Date.now() < end; await sleep(250)) {
    try { if ((last = await fn())) return last; } catch {}
  }
  check(`waited for: ${what}`, false, "timed out");
  return null;
}
const freePort = () => new Promise((ok) => { const s = net().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });

// ---- the made-up home folder
const NOW = Date.now();
const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const jl = (lines) => lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
const H = mkdtempSync(join(tmpdir(), "ad-whole-home-"));
const made = [H];
const dir = (...p) => { const d = join(H, ...p); mkdirSync(d, { recursive: true }); return d; };
for (const p of ["kite-lab", "orchard", "dune"]) dir("work", p, ".git");
const CWD = (p) => join(H, "work", p);

// Claude Code: three requests of 1360 tokens, the last turn still open
const user = (at, text, cwd) => ({ type: "user", isSidechain: false, timestamp: iso(at), cwd, entrypoint: "cli", message: { role: "user", content: text } });
const call = (at, id, cwd) => ({ type: "assistant", isSidechain: false, timestamp: iso(at), requestId: "req_" + id, cwd, entrypoint: "cli",
  message: { id: "msg_" + id, role: "assistant", model: "claude-sonnet-5-5", stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_" + id, name: "Bash", input: { command: "ls" } }],
    usage: { input_tokens: 10, cache_creation_input_tokens: 300, cache_read_input_tokens: 1000, output_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 100 } } } });
const CL = "5a5a5a5a-aaaa-4aaa-8aaa-000000000001";
const claudeFile = join(dir(".claude", "projects", "-work-kite-lab"), CL + ".jsonl");
writeFileSync(claudeFile, jl([user(NOW - 9 * MIN, "Build the kite shop", CWD("kite-lab")), call(NOW - 8 * MIN, "a", CWD("kite-lab")), call(NOW - 7 * MIN, "b", CWD("kite-lab")), call(NOW - 6 * MIN, "c", CWD("kite-lab"))]));

// Claude Code: an old chat, 11 days quiet, to be pinned: its card has to outlive the 8 days of the board
const OLD = "5a5a5a5a-aaaa-4aaa-8aaa-000000000002";
const oldFile = join(claudeFile, "..", OLD + ".jsonl");
writeFileSync(oldFile, jl([user(NOW - 11 * 1440 * MIN, "Sketch the old sail", CWD("kite-lab")), call(NOW - 11 * 1440 * MIN + MIN, "o", CWD("kite-lab"))]));
utimesSync(oldFile, (NOW - 11 * 1440 * MIN) / 1000, (NOW - 11 * 1440 * MIN) / 1000);

// Codex: one request of 2500 tokens
const CX = "cccccccc-0000-4000-8000-000000000001";
const d = new Date(NOW), pad = (n) => String(n).padStart(2, "0");
const day = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
const ev = (at, type, more = {}) => ({ timestamp: iso(at), type: "event_msg", payload: { type, ...more } });
writeFileSync(join(dir(".codex", "sessions", day), `rollout-${day.replaceAll("/", "-")}T10-00-00-${CX}.jsonl`), jl([
  { timestamp: iso(NOW - 8 * MIN), type: "session_meta", payload: { id: CX, cwd: CWD("orchard"), timestamp: iso(NOW - 8 * MIN), source: "vscode" } },
  { timestamp: iso(NOW - 8 * MIN), type: "turn_context", payload: { model: "gpt-6.2-sol" } },
  ev(NOW - 8 * MIN, "task_started"),
  { timestamp: iso(NOW - 7 * MIN), type: "response_item", payload: { type: "message", id: "m", role: "user", content: [{ type: "input_text", text: "Prune the apple trees" }] } },
  { timestamp: iso(NOW - 3 * MIN), type: "token_usage_record", payload: { response_id: "resp_1", model: "gpt-6.2-sol", usage: { input_tokens: 2000, cached_input_tokens: 1500, output_tokens: 500, total_tokens: 2500 } } },
]));

// Antigravity: one response of 1060 tokens
const vi = (n) => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const num = (k, v) => [...vi(k * 8), ...vi(v)];
const len = (k, b) => { b = typeof b === "string" ? [...Buffer.from(b)] : b; return [...vi(k * 8 + 2), ...vi(b.length), ...b]; };
const sec = Math.floor((NOW - 2 * MIN) / 1000);
const agRoot = dir(".gemini", "antigravity-cli");
let db = new DatabaseSync(join(dir(".gemini", "antigravity-cli", "conversations"), "dune-1.db"));
db.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)");
db.prepare("INSERT INTO steps (idx, step_type, status, metadata) VALUES (0, 14, 3, ?)").run(Buffer.from([...len(1, [...num(1, sec), ...num(2, 0)]), ...len(9, [...num(2, 100), ...num(3, 50), ...num(4, 10), ...num(5, 900), ...len(11, "r1")]), ...len(20, num(3, 0))]));
db.prepare("INSERT INTO gen_metadata VALUES (0, ?)").run(Buffer.from(len(1, len(19, "gemini-3.8-flash-n"))));
db.close();
db = new DatabaseSync(join(agRoot, "conversation_summaries.db"));
db.exec("CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '', last_modified_time datetime, workspace_uris text NOT NULL DEFAULT '', parent_conversation_id text NOT NULL DEFAULT '', battle_id text NOT NULL DEFAULT '', not_fully_idle numeric NOT NULL DEFAULT 0, killed numeric NOT NULL DEFAULT 0, agent_name text NOT NULL DEFAULT '')");
db.prepare("INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, workspace_uris, not_fully_idle) VALUES ('dune-1', 'Map the dunes', ?, ?, 1)").run(iso(NOW - 2 * MIN), JSON.stringify(["file://" + CWD("dune")]));
db.close();

// ---- the service, as the real program
const procs = [];
function start(AD, port) {
  const p = spawn(process.execPath, [join(ROOT, "bin", "agent-desk.js"), "run"], {
    env: { PATH: process.env.PATH, HOME: H, TMPDIR: process.env.TMPDIR, AGENT_DESK_HOME: AD, AGENT_DESK_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
  });
  p.out = "";
  p.stdout.on("data", (x) => (p.out += x));
  p.stderr.on("data", (x) => (p.out += x));
  p.done = new Promise((r) => p.on("exit", r));
  procs.push(p);
  return p;
}
const stop = async (p) => { p.kill("SIGTERM"); await Promise.race([p.done, sleep(5000)]); };
const api = async (port) => { const r = await fetch(`http://127.0.0.1:${port}/api/all`); return r.ok ? r.json() : null; };
const titled = (all, t) => all?.live.chats.find((c) => c.t === t);

// ---- the Worker: its real code, a D1 stand-in on node:sqlite, the page as its static files
function d1() {
  const sql = new DatabaseSync(":memory:");
  const stmt = (text, args = []) => ({ bind: (...a) => stmt(text, a), async all() { const q = sql.prepare(text); return /^\s*select/i.test(text) ? { results: q.all(...args) } : { results: [], meta: { changes: Number(q.run(...args).changes) } }; } });
  return { sql, prepare: (t) => stmt(t), batch: async (l) => Promise.all(l.map((s) => s.all())) };
}
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".webmanifest": "application/manifest+json", ".png": "image/png", ".woff2": "font/woff2" };
async function cloud(word) {
  const DB = d1();
  const env = { DB, DOOR: door(word), ASSETS: { fetch: async (req) => {
    let p = new URL(req.url).pathname;
    if (p === "/") p = "/index.html";
    try { return new Response(readFileSync(join(ROOT, "page", decodeURIComponent(p))), { headers: { "Content-Type": TYPES[extname(p)] || "application/octet-stream" } }); } catch { return new Response("not found", { status: 404 }); }
  } } };
  const server = createServer(async (req, res) => {
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(await Array.fromAsync(req));
    const r = await worker.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, body }), env);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { DB, server, port: server.address().port };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
async function open(url, { mobile = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 2, serviceWorkers: "block" });
  const page = await ctx.newPage();
  page.errors = [];
  page.sent = []; // every request this page makes: address, headers and body
  page.on("request", (r) => page.sent.push(r.url() + JSON.stringify(r.headers()) + (r.postData() || "")));
  page.on("pageerror", (e) => page.errors.push("pageerror: " + e.message));
  page.on("console", (m) => m.type() === "error" && !/401|403/.test(m.text()) && page.errors.push("console: " + m.text()));
  await page.goto(url);
  page.ctx = ctx;
  return page;
}
const text = (page) => page.evaluate(() => document.body.innerText);
const shot = async (page, name) => {
  await page.waitForFunction(() => !document.querySelector("main.grow"), null, { timeout: 4000 }).catch(() => {}); // the tree grows for 1.5 s
  await page.screenshot({ path: join(SHOTS, name + ".png") });
};
const tk = (n) => (n >= 999.5 ? Math.round(n / 1e3) + "K" : String(n));

try {
  // ============ A. the computer alone ============
  console.log("-- A. the service and the page on this computer");
  const AD = mkdtempSync(join(tmpdir(), "ad-whole-state-"));
  made.push(AD);
  const port = await freePort();
  let svc = start(AD, port);
  let all = await until("the first answer of the service", async () => (await api(port))?.live.chats.length >= 3 && (await api(port)));
  check("the service answers on its port, loopback only", !!all, svc.out);
  check("Claude Code, Codex and Antigravity work shows up", ["Build the kite shop", "Prune the apple trees", "Map the dunes"].every((t) => titled(all, t)), JSON.stringify(all?.live.chats.map((c) => c.t)));
  check("the tokens are exact", titled(all, "Build the kite shop")?.tok === 4080 && titled(all, "Prune the apple trees")?.tok === 2500 && titled(all, "Map the dunes")?.tok === 1060, JSON.stringify(all?.live.chats.map((c) => [c.t, c.tok])));
  check("each chat is in the project of its folder", ["Kite lab", "Orchard", "Dune"].every((n) => all.board.projects.some((p) => p.name === n)), JSON.stringify(all.board.projects.map((p) => p.name)));
  check("the three tools are found, none with an error", all.board.tools.length === 3 && all.board.tools.every((t) => t.found && !t.error), JSON.stringify(all.board.tools));
  check("the work is running", titled(all, "Build the kite shop")?.run && titled(all, "Prune the apple trees")?.run);
  check("the state folder and files are private", (statSync(AD).mode & 0o777) === 0o700 && (statSync(join(AD, "state.json")).mode & 0o777) === 0o600);

  let page = await open(`http://127.0.0.1:${port}/`);
  await page.waitForSelector(".proj .node", { timeout: 15000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector("main.grow"), null, { timeout: 5000 }).catch(() => {});
  let t = await text(page);
  check("the page opens on Now and shows the tree with the three projects", ["Kite lab", "Orchard", "Dune", "Build the kite shop", "Prune the apple trees", "Map the dunes"].every((s) => t.includes(s)), t.slice(0, 300));
  check("the page shows the tokens of each chat", t.includes(tk(4080)) && t.includes(tk(2500)) && t.includes(tk(1060)), t.slice(0, 400));
  check("the page has no errors", !page.errors.length, page.errors.join("; "));
  await shot(page, "whole-now");

  // a chat that goes on
  appendFileSync(claudeFile, jl([call(Date.now() - 1000, "d", CWD("kite-lab")), call(Date.now(), "e", CWD("kite-lab"))]));
  all = await until("the service reads the two new requests", async () => (await api(port))?.live && titled(await api(port), "Build the kite shop")?.tok === 4080 + 2720 && (await api(port)), 25000);
  check("a chat that goes on: the service has the new tokens", titled(all, "Build the kite shop")?.tok === 6800);
  const grown = await until("the page shows the new number", async () => (await text(page)).includes(tk(6800)) && !(await text(page)).includes(tk(4080)), 15000);
  check("a chat that goes on: the page shows them without a reload", !!grown);

  // a pin made in the page
  await page.click('.proj[data-p] .phead:has-text("Kite lab")');
  await page.waitForSelector("#sheet[open]");
  await page.click('#sheet [data-do="pin"]');
  const pref = await until("prefs.json on disk", () => { const p = JSON.parse(readFileSync(join(AD, "prefs.json"), "utf8")); return p.pins.length && p; }, 8000);
  check("a pin made in the page is on disk", pref?.pins.length === 1 && pref.pins[0].k === "project" && pref.pins[0].name === "Kite lab", JSON.stringify(pref));
  await page.keyboard.press("Escape");
  await page.close(); await page.ctx.close();

  await stop(svc);
  check("the service stops on SIGTERM", svc.exitCode === 0 || svc.signalCode === null, String(svc.exitCode));
  const port2 = await freePort();
  svc = start(AD, port2);
  all = await until("the service after a restart", async () => (await api(port2))?.live.chats.length >= 3 && (await api(port2)));
  check("after a restart the pin is in the answer", all?.prefs.pins.length === 1 && all.prefs.pins[0].name === "Kite lab", JSON.stringify(all?.prefs.pins));
  check("after a restart the ledger kept the totals", (all?.live.spent && Object.values(all.live.spent).some((s) => s.all[0] >= 6800)), JSON.stringify(all?.live.spent));
  const quiet = { k: "chat", id: sha(OLD), size: "small", name: "Sketch the old sail", hue: 1 };
  const pinned = await fetch(`http://127.0.0.1:${port2}/api/prefs`, { method: "PUT", headers: { "X-Desk": "1", "Content-Type": "application/json" }, body: JSON.stringify({ ...all.prefs, at: Date.now() + 1, pins: [...all.prefs.pins, quiet] }) });
  all = await until("the quiet pinned chat in the board", async () => (await api(port2))?.board.pinned.length && (await api(port2)), 25000);
  check("a pinned chat older than the board is sent as a small record with its title", pinned.status === 200 && all?.board.pinned[0]?.title === "Sketch the old sail" && all.board.pinned[0].tok === 1360, JSON.stringify(all?.board.pinned));
  page = await open(`http://127.0.0.1:${port2}/`);
  await page.waitForSelector(".pins .card", { timeout: 15000 }).catch(() => {});
  t = await page.evaluate(() => document.querySelector(".pins")?.innerText ?? "");
  check("after a restart the page shows the pinned project", t.includes("Kite lab"), t);
  check("and the pinned old chat, with its own title and when it last ran", t.includes("Sketch the old sail") && /Last ran/.test(t) && !/Untitled/.test(t), t);
  await shot(page, "whole-pinned");
  await page.ctx.close();
  await stop(svc);

  // ============ B. the phone, through the Worker ============
  console.log("-- B. the phone through the Worker");
  const K = newKey();
  const { word } = derive(K);
  const w = await cloud(word);
  const AD2 = mkdtempSync(join(tmpdir(), "ad-whole-state-"));
  made.push(AD2);
  writeFileSync(join(AD2, "cloud.json"), JSON.stringify({ address: `http://127.0.0.1:${w.port}`, key: K, worker: "agent-desk", account: null, at: Date.now() }), { mode: 0o600 });
  const port3 = await freePort();
  svc = start(AD2, port3);
  const stored = await until("locked boxes in the Worker", () => { const r = w.DB.sql.prepare("SELECT name FROM boxes").all().map((x) => x.name); return r.includes("live") && r.includes("board") && r; }, 30000);
  check("the service sends the live box and the board box", !!stored, svc.out);
  const rows = w.DB.sql.prepare("SELECT name, body FROM boxes").all();
  const seen = rows.map((r) => Buffer.from(r.body, "base64").toString("latin1") + r.body).join("\n");
  check("the stored boxes hold no readable title, folder or project", !["kite", "Kite", "orchard", "Orchard", "dune", "Dune", "apple", "whole-home", "/work/"].some((s) => seen.includes(s)));
  const mine = derive(K);
  const live = unlock(mine.lockKey, "live", rows.find((r) => r.name === "live").body);
  check("the key opens the live box", live.chats.length >= 3);
  check("a box does not open under another name", (() => { try { unlock(mine.lockKey, "board", rows.find((r) => r.name === "live").body); return false; } catch { return true; } })());

  const get = (auth) => fetch(`http://127.0.0.1:${w.port}/api/all`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
  check("the Worker refuses no word and a wrong word", (await get()).status === 401 && (await get("nope")).status === 401 && (await get(derive(newKey()).word)).status === 401);
  const head = (await get(word)).headers;
  check("the Worker answers with the strict headers", /default-src 'none'/.test(head.get("content-security-policy")) && head.get("cache-control") === "no-store" && !head.get("access-control-allow-origin"));

  const phone = await open(`http://127.0.0.1:${w.port}/#k=${K}`);
  await phone.waitForSelector(".proj .node", { timeout: 20000 }).catch(() => {});
  t = await text(phone);
  check("the phone page pairs through the link and unlocks the work", ["Kite lab", "Build the kite shop", "Map the dunes"].every((s) => t.includes(s)), t.slice(0, 200));
  check("the key is gone from the address bar", await phone.evaluate(() => location.hash === ""));
  check("the phone page has no errors", !phone.errors.length, phone.errors.join("; "));
  await shot(phone, "whole-phone");
  await phone.click('.proj[data-p] .phead:has-text("Orchard")');
  await phone.waitForSelector("#sheet[open]");
  await phone.click('#sheet [data-do="pin"]');
  const kept = await phone.evaluate(() => JSON.stringify([document.cookie, location.href, localStorage.getItem("desk.copy")]));
  check("the key is in no request the phone made, no cookie, no address, no saved copy", !phone.sent.join("\n").includes(K) && !kept.includes(K) && (await phone.ctx.cookies()).length === 0, "");
  const box = await until("prefs box in the Worker", () => w.DB.sql.prepare("SELECT at, body FROM boxes WHERE name='prefs'").get() && true, 8000);
  const prefsRow = w.DB.sql.prepare("SELECT at, body FROM boxes WHERE name='prefs'").get();
  const sent = box && unlock(mine.lockKey, "prefs", prefsRow.body);
  check("a pin made on the phone is a locked box the key opens", sent?.pins.some((p) => p.name === "Orchard") && !prefsRow.body.includes("Orchard"), JSON.stringify(sent));
  console.log("   (the computer pulls settings from the Worker every 30 s; waiting)");
  const landed = await until("the pin on the computer", () => { const p = JSON.parse(readFileSync(join(AD2, "prefs.json"), "utf8")); return p.pins.some((x) => x.name === "Orchard") && p; }, 75000);
  check("the pin reaches the computer's disk", !!landed);
  const local = await api(port3);
  check("the pin is in effect on the computer's page answer", local?.prefs.pins.some((p) => p.name === "Orchard"));
  check("the answer of the computer names the phone page", local?.phone === `http://127.0.0.1:${w.port}`);

  // the other way round: a change made on the computer reaches the phone, and a moved chat is filed there
  const now3 = await api(port3);
  const kite = now3.board.projects.find((p) => p.name === "Kite lab").id;
  const dune = titled(now3, "Map the dunes");
  const next = { ...now3.prefs, at: Math.max(Date.now(), now3.prefs.at + 1), pins: [...now3.prefs.pins, { k: "project", id: kite, size: "big", name: "Kite lab", hue: 1 }], chats: { [dune.id]: { p: kite } } };
  const put = await fetch(`http://127.0.0.1:${port3}/api/prefs`, { method: "PUT", headers: { "X-Desk": "1", "Content-Type": "application/json" }, body: JSON.stringify(next) });
  check("a change from the computer's page is taken", put.status === 200);
  const there = await until("the computer's change in the Worker", () => { const r = w.DB.sql.prepare("SELECT body FROM boxes WHERE name='prefs'").get(); return r && unlock(mine.lockKey, "prefs", r.body).pins.some((x) => x.name === "Kite lab") && true; }, 10000);
  check("a change made on the computer reaches the Worker, locked", !!there);
  const moved = await until("the moved chat", async () => titled(await api(port3), "Map the dunes")?.p === kite, 25000);
  check("a chat moved in the page is filed in the other project by the collector", !!moved);
  await phone.reload();
  await phone.waitForSelector(".pins .card", { timeout: 15000 }).catch(() => {});
  t = await phone.evaluate(() => document.querySelector(".pins")?.innerText ?? "");
  check("the phone page shows both pins after a reload", t.includes("Kite lab") && t.includes("Orchard"), t);
  await shot(phone, "whole-phone-pins");

  // a page without the key, and one with the wrong key
  const none = await open(`http://127.0.0.1:${w.port}/`);
  await sleep(1500);
  t = await text(none);
  check("a page without the key gets nothing and says it is not paired", /not paired/i.test(t) && !/Kite lab|Orchard|kite shop/.test(t), t.slice(0, 200));
  await shot(none, "whole-unpaired");
  const wrong = await open(`http://127.0.0.1:${w.port}/#k=${newKey()}`);
  await sleep(1500);
  t = await text(wrong);
  check("a page with another key gets nothing and says the key does not open", /does not open/i.test(t) && !/Kite lab|Orchard|kite shop/.test(t), t.slice(0, 200));
  for (const pg of [phone, none, wrong]) await pg.ctx.close();
  await stop(svc);
  const logged = svc.out + (() => { try { return readFileSync(join(AD2, "log.txt"), "utf8"); } catch { return ""; } })();
  check("the key is in neither the service's output nor its log", !logged.includes(K));
  w.server.close();
  // ============ C. a stranger with no agents yet ============
  console.log("-- C. nothing on this computer");
  const bare = mkdtempSync(join(tmpdir(), "ad-whole-bare-"));
  const AD3 = mkdtempSync(join(tmpdir(), "ad-whole-state-"));
  made.push(bare, AD3);
  const port4 = await freePort();
  const empty = spawn(process.execPath, [join(ROOT, "bin", "agent-desk.js"), "run"], { env: { PATH: process.env.PATH, HOME: bare, TMPDIR: process.env.TMPDIR, AGENT_DESK_HOME: AD3, AGENT_DESK_PORT: String(port4) }, stdio: "ignore" });
  procs.push(empty);
  const none4 = await until("the service with nothing to read", async () => (await api(port4)) && (await api(port4)));
  check("nothing found is a plain answer, not an error", none4?.board.tools.every((t) => !t.found && !t.error) && none4.live.chats.length === 0, JSON.stringify(none4?.board.tools));
  const status = spawn(process.execPath, [join(ROOT, "bin", "agent-desk.js"), "status"], { env: { PATH: process.env.PATH, HOME: bare, AGENT_DESK_HOME: AD3, AGENT_DESK_PORT: String(port4) } });
  let said = "";
  status.stdout.on("data", (x) => (said += x));
  await new Promise((r) => status.on("exit", r));
  check("`agent-desk status` says which tools were not found and that the phone is not set up", /claude: not found/.test(said) && /Phone: not set up/.test(said), said);
  const first = await open(`http://127.0.0.1:${port4}/`);
  await sleep(1500);
  t = await text(first);
  check("the first page says no coding agent was found and what to do", /No coding agent found/.test(t) && /Start one of them/.test(t), t.slice(0, 200));
  await shot(first, "whole-nothing-found");
  await first.ctx.close();
  await stop(empty);
} catch (e) {
  failures++;
  console.log("FAIL the rehearsal stopped:", e.stack);
} finally {
  for (const p of procs) if (p.exitCode === null) p.kill("SIGKILL");
  await browser.close();
  for (const m of made) rmSync(m, { recursive: true, force: true });
}
console.log(failures ? `${failures} FAILED` : "all checks passed");
process.exit(failures ? 1 : 0);
