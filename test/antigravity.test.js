import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { read } from "../src/readers/antigravity.js";

// Hand-made protobuf bytes.
const vi = (n) => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const num = (k, v) => [...vi(k * 8), ...vi(v)];
const len = (k, b) => { b = typeof b === "string" ? [...Buffer.from(b)] : b; return [...vi(k * 8 + 2), ...vi(b.length), ...b]; };
const when = (sec) => len(1, [...num(1, sec), ...num(2, 500000000)]);
// a step's metadata: time, usage {2 input, 3 output, 4 cache write, 5 cache read, 11 response id}, generator
const step = (sec, u, gen) => Buffer.from([...when(sec), ...(u ? len(9, [...num(2, u[0]), ...num(3, u[1]), ...num(4, u[2]), ...num(5, u[3]), ...len(11, u[4])]) : []), ...(gen ? len(20, num(3, gen)) : [])]);
const gen = (model) => Buffer.from(len(1, len(19, model)));

const T0 = 1_800_000_000; // seconds
const now = (T0 + 100) * 1000, since = now - 8 * 86400_000;

function chatDb(dir, id, steps, gens = {}) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, id + ".db"));
  db.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)");
  steps.forEach((m, i) => db.prepare("INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 14, 3, ?)").run(i, m));
  for (const [i, m] of Object.entries(gens)) db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(Number(i), gen(m));
  db.close();
}

function summaryDb(root, rows) {
  const db = new DatabaseSync(join(root, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '', last_modified_time datetime, workspace_uris text NOT NULL DEFAULT '', parent_conversation_id text NOT NULL DEFAULT '', battle_id text NOT NULL DEFAULT '', not_fully_idle numeric NOT NULL DEFAULT 0, killed numeric NOT NULL DEFAULT 0, agent_name text NOT NULL DEFAULT '')");
  for (const r of rows) {
    db.prepare("INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, parent_conversation_id, not_fully_idle, agent_name) VALUES (?,?,?,?,?,?,?,?)")
      .run(r.id, r.title ?? "", r.preview ?? "", r.time ?? null, r.ws ?? "", r.parent ?? "", r.idle ?? 0, r.agent ?? "");
  }
  db.close();
}

const tmp = () => mkdtempSync(join(tmpdir(), "ag-test-"));

test("no Antigravity folder is not found", async () => {
  const home = tmp();
  assert.deepEqual(await read({ home, now, since }), { found: false, chats: [] });
});

test("a chat: title, folder, model, one use per response, sub-agent as helper", async () => {
  const home = tmp(), root = join(home, ".gemini", "antigravity-cli");
  mkdirSync(root, { recursive: true });
  chatDb(join(root, "conversations"), "parent-1", [
    step(T0, [100, 50, 10, 900, "r1"], 0),
    step(T0 + 5, [100, 70, 10, 900, "r1"], 0), // same response again, later step replaces
    step(T0 + 10, [200, 20, 0, 1000, "r2"], 1),
    step(T0 + 11, null, null), // a step with no usage still moves "last"
  ], { 0: "gemini-3.8-flash-n", 1: "gemini-pro" });
  chatDb(join(root, "conversations"), "kid-1", [
    step(T0 + 20, [1, 2, 3, 4, "r3"], 0),
    step(T0 + 21, [100, 20, 0, 1000, "r2"], 0), // copy of the parent's r2: the helper keeps it
  ], { 0: "gemini-3.8-flash-n" });
  chatDb(join(root, "conversations"), "grandkid", [step(T0 + 30, [5, 5, 5, 5, "r4"], 0)]);
  summaryDb(root, [
    { id: "parent-1", title: "  Fix   the\nbuild ", time: "2027-01-15 08:00:20+00:00", ws: '["file:///work/my%20app"]' },
    { id: "kid-1", preview: "look at tests", parent: "parent-1", agent: "Explorer" },
    { id: "grandkid", parent: "kid-1" },
  ]);
  const { found, chats } = await read({ home, now, since });
  assert.equal(found, true);
  assert.equal(chats.length, 1);
  const c = chats[0];
  assert.equal(c.tool, "antigravity");
  assert.equal(c.title, "Fix the build");
  assert.equal(c.cwd, "/work/my app");
  assert.equal(c.start, T0 * 1000 + 500);
  assert.equal(c.last, (T0 + 30) * 1000 + 500);
  assert.equal(c.up, null);
  assert.equal(c.run, false);
  assert.deepEqual(c.uses.map((u) => [u.model, u.n]), [["gemini-3.8-flash", [100, 10, 0, 900, 70]]]);
  assert.equal(c.uses[0].at, T0 * 1000 + 500);
  assert.deepEqual(c.helpers.map((h) => [h.id, h.up, h.t]), [["kid-1", null, "Explorer"], ["grandkid", "kid-1", "Helper"]]);
  assert.deepEqual(c.helpers[0].uses.map((u) => u.n), [[1, 3, 0, 4, 2], [100, 0, 0, 1000, 20]]);
});

test("running: not idle and recent; killed or old is not", async () => {
  const home = tmp(), root = join(home, ".gemini", "antigravity");
  mkdirSync(root, { recursive: true });
  chatDb(join(root, "conversations"), "a", [step(T0 + 90, [1, 1, 0, 0, "x"], 0)]);
  summaryDb(root, [{ id: "a", idle: 1 }]);
  const [c] = (await read({ home, now, since })).chats;
  assert.equal(c.run, true);
  assert.equal(c.finished, false);
  assert.equal(c.title, null);
});

test("old .pb chats: listed only with a true title and time, no tokens", async () => {
  const home = tmp(), root = join(home, ".gemini", "antigravity");
  mkdirSync(join(root, "conversations"), { recursive: true });
  for (const id of ["with-title", "no-title"]) writeFileSync(join(root, "conversations", id + ".pb"), "x");
  summaryDb(root, [{ id: "with-title", title: "Old chat", time: (T0 + 50) * 1000 }, { id: "no-title", time: (T0 + 50) * 1000 }]);
  const { chats } = await read({ home, now, since });
  assert.deepEqual(chats.map((c) => [c.id, c.title, c.uses.length, c.last]), [["with-title", "Old chat", 0, (T0 + 50) * 1000]]);
});

test("chats older than since are left out; a bad file does not stop the rest", async () => {
  const home = tmp(), root = join(home, ".gemini", "antigravity-ide");
  mkdirSync(join(root, "conversations"), { recursive: true });
  chatDb(join(root, "conversations"), "old", [step(T0 - 30 * 86400, [1, 1, 0, 0, "o"], 0)]);
  chatDb(join(root, "conversations"), "new", [step(T0, [1, 1, 0, 0, "n"], 0)]);
  writeFileSync(join(root, "conversations", "junk.db"), "not sqlite at all");
  const r = await read({ home, now, since });
  assert.deepEqual(r.chats.map((c) => c.id), ["new"]);
  assert.equal(r.error, undefined);
});

test("only unreadable chats: found with an error", async () => {
  const home = tmp(), root = join(home, ".gemini", "antigravity-acp");
  mkdirSync(join(root, "conversations"), { recursive: true });
  writeFileSync(join(root, "conversations", "junk.db"), "not sqlite at all");
  const r = await read({ home, now, since });
  assert.equal(r.found, true);
  assert.deepEqual(r.chats, []);
  assert.match(r.error, /could not be read/);
});

test("a database with a log still open is read from its log and leaves no -shm or -wal behind", async () => {
  const live = tmp(), home = tmp(), conv = join(home, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(conv, { recursive: true });
  const db = new DatabaseSync(join(live, "w.db"));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB)");
  db.prepare("INSERT INTO steps (idx, metadata) VALUES (0, ?)").run(step(T0 + 40, [7, 8, 0, 9, "w1"], 0));
  copyFileSync(join(live, "w.db"), join(conv, "w.db"));
  copyFileSync(join(live, "w.db-wal"), join(conv, "w.db-wal")); // the row is only in the log
  db.close();
  const before = readdirSync(conv).sort();
  const { chats } = await read({ home, now, since });
  assert.deepEqual(chats[0].uses.map((u) => u.n), [[7, 0, 0, 9, 8]]);
  assert.deepEqual(readdirSync(conv).sort(), before);
  rmSync(live, { recursive: true });
});

test("a cache gives the same answer and skips the file when it did not change", async () => {
  const home = tmp(), root = join(home, ".gemini", "antigravity-cli");
  mkdirSync(root, { recursive: true });
  chatDb(join(root, "conversations"), "c", [step(T0, [1, 2, 3, 4, "z"], 0)]);
  const cache = new Map();
  const a = await read({ home, now, since, cache });
  assert.equal(cache.size, 1);
  const [k, v] = [...cache][0];
  v.value = { first: v.value.first, last: v.value.last, calls: [] }; // a marker only a cache hit would keep
  const b = await read({ home, now, since, cache });
  assert.equal(a.chats[0].uses.length, 1);
  assert.equal(b.chats[0].uses.length, 0, k);
});
