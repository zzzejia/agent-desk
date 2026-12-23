// Antigravity keeps one SQLite database per chat plus a summaries database per app folder.
// The format is undocumented: field numbers come from notes other people published, and
// anything that cannot be read is null. Nothing here writes to those files.
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, statSync, copyFileSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOTS = ["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-acp"];
const DIRS = ["conversations", "implicit"];
const ID = /^[\w.-]{1,128}$/;
const LIVE_MS = 30 * 60 * 1000;
const WANT = ["title", "preview", "last_modified_time", "workspace_uris", "parent_conversation_id",
  "battle_id", "not_fully_idle", "killed", "agent_name"];

// Protobuf wire reader: varint and length-delimited fields are handed over, the rest is skipped.
// A damaged message gives the fields before the damage.
function walk(b, f) {
  let i = 0;
  const varint = () => {
    let v = 0, s = 1, c;
    do {
      if (i >= b.length) return null;
      c = b[i++];
      v += (c & 127) * s;
      s *= 128;
    } while (c & 128);
    return v;
  };
  while (i < b.length) {
    const tag = varint();
    if (tag == null) return;
    const num = Math.floor(tag / 8), type = tag % 8;
    if (!num) return;
    if (type === 0) {
      const v = varint();
      if (v == null) return;
      f(num, v, null);
    } else if (type === 2) {
      const l = varint();
      if (l == null || i + l > b.length) return;
      f(num, 0, b.subarray(i, i + l));
      i += l;
    } else if (type === 1) i += 8;
    else if (type === 5) i += 4;
    else return;
  }
}

const text = (d) => Buffer.from(d).toString("utf8").trim();

function stamp(d) {
  let s = 0, n = 0;
  walk(d, (k, v, x) => { if (!x) { if (k === 1) s = v; else if (k === 2) n = v; } });
  return s && s < 2 ** 40 && n < 1e9 ? s * 1000 + Math.floor(n / 1e6) : null;
}

// Google serves "gemini-x-flash" as "gemini-x-flash-n": the same model, one letter more.
function modelName(m) {
  if (!m || m.length > 200) return null;
  return /^gemini-.+-[a-z]$/.test(m) ? m.slice(0, -2) : m;
}

function generatorModel(data) {
  const names = {};
  walk(data, (k, v, d) => {
    if (k === 1 && d) walk(d, (n, _, x) => { if (x && (n === 19 || n === 21 || n === 22)) names[n] = text(x); });
  });
  return modelName(names[19] || names[21] || names[22] || "");
}

// Opens read only without making a -wal or -shm file next to the original: a database with a
// log is read from a copy in a temporary folder, one without is opened as immutable.
function withDb(path, fn) {
  let tmp = null, db = null;
  try {
    if (existsSync(path + "-wal")) {
      tmp = mkdtempSync(join(tmpdir(), "agent-desk-"));
      const copy = join(tmp, "c.db");
      copyFileSync(path, copy);
      copyFileSync(path + "-wal", copy + "-wal");
      db = new DatabaseSync(copy);
    } else {
      db = new DatabaseSync(`file:${encodeURI(path).replace(/[?#]/g, encodeURIComponent)}?mode=ro&immutable=1`);
    }
    return fn(db);
  } finally {
    try { db?.close(); } catch {}
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

function toMs(v) {
  if (v == null || v === "") return null;
  let n = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : Date.parse(String(v).replace(" ", "T"));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (typeof v !== "string" && n < 1e11) n *= 1000;
  return n > 1e11 && n < 4e12 ? n : null;
}

function summaries(path) {
  const rows = new Map();
  try {
    withDb(path, (db) => {
      const have = new Set(db.prepare("PRAGMA table_info(conversation_summaries)").all().map((c) => c.name));
      const cols = WANT.filter((c) => have.has(c));
      for (const r of db.prepare(`SELECT conversation_id, ${cols.join(", ")} FROM conversation_summaries`).all()) {
        if (typeof r.conversation_id === "string") rows.set(r.conversation_id, r);
      }
    });
  } catch {} // a missing or unreadable summaries file means no titles, not no chats
  return rows;
}

const str = (v) => (typeof v === "string" ? v.trim() : "");
const oneLine = (s) => s.replace(/\s+/g, " ").trim().slice(0, 80);

function folderOf(row, metaPath, home) {
  const gemini = join(home, ".gemini");
  const ok = (p) => p && p !== "/" && p !== home && !p.startsWith(gemini);
  for (const m of str(row?.workspace_uris).matchAll(/file:\/\/[^\s"',\][]+/g)) {
    try {
      const p = fileURLToPath(m[0]);
      if (ok(p)) return p;
    } catch {}
  }
  try {
    const c = JSON.parse(readFileSync(metaPath, "utf8")).cwd;
    if (typeof c === "string" && ok(c)) return c;
  } catch {}
  return null;
}

// One chat's own model calls. The same response id counts once; a later step of it replaces the earlier one.
function parseChat(path) {
  return withDb(path, (db) => {
    const models = new Map();
    try {
      for (const r of db.prepare("SELECT idx, data FROM gen_metadata WHERE data IS NOT NULL").all()) {
        const m = generatorModel(r.data);
        if (m) models.set(Number(r.idx), m);
      }
    } catch {} // no generator table: the model is unknown
    const calls = [], seen = new Map();
    let first = null, last = null;
    for (const r of db.prepare("SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx").all()) {
      let at = null, usage = null, gen = 0;
      walk(r.metadata, (k, v, d) => {
        if (k === 1 && d) at = stamp(d);
        else if (k === 9 && d) usage = d;
        else if (k === 20 && d) walk(d, (n, x, y) => { if (n === 3 && !y) gen = x; });
      });
      if (at == null) continue;
      first = first == null ? at : Math.min(first, at);
      last = last == null ? at : Math.max(last, at);
      if (!usage) continue;
      const u = {};
      let resp = "";
      walk(usage, (k, v, d) => { if (d) { if (k === 11) resp = text(d); } else u[k] = v; });
      const out = u[3] ?? (u[9] ?? 0) + (u[10] ?? 0);
      const n = [u[2] ?? 0, u[4] ?? 0, 0, u[5] ?? 0, out]; // no cache write lifetime is stored: none is claimed as an hour
      if (n.every((x) => !x)) continue;
      const key = resp || `step:${r.idx}`;
      const call = { key, at, model: models.get(gen) ?? null, n };
      if (seen.has(key)) {
        const old = calls[seen.get(key)];
        calls[seen.get(key)] = { ...call, at: Math.min(old.at, at) };
      } else {
        seen.set(key, calls.length);
        calls.push(call);
      }
    }
    return { first, last, calls };
  });
}

function sig(path) {
  const part = (p) => { try { const s = statSync(p); return `${s.size}:${s.mtimeMs}`; } catch { return "-"; } };
  return part(path) + "/" + part(path + "-wal");
}

function parsed(path, cache) {
  const key = "antigravity:" + path, s = sig(path), hit = cache?.get(key);
  if (hit?.sig === s) return hit.value;
  const value = parseChat(path);
  cache?.set(key, { sig: s, value });
  return value;
}

export async function read({ home, now, since, cache }) {
  const roots = ROOTS.map((r) => join(home, ".gemini", r)).filter((r) => existsSync(r));
  if (!roots.length) return { found: false, chats: [] };
  const sums = roots.map((r) => summaries(join(r, "conversation_summaries.db")));
  const rowOf = (id, i) => sums[i].get(id) ?? sums.find((m) => m.has(id))?.get(id);

  const nodes = new Map();
  let failed = 0;
  roots.forEach((root, i) => {
    for (const d of DIRS) {
      let names = [];
      try { names = readdirSync(join(root, d)); } catch { continue; }
      for (const name of names.sort()) {
        const ext = name.slice(-3), id = name.slice(0, -3);
        if ((ext !== ".db" && ext !== ".pb") || !ID.test(id)) continue;
        if (nodes.get(id)?.calls) continue;
        const row = rowOf(id, i), path = join(root, d, name);
        let title = oneLine(str(row?.title) || str(row?.preview)) || null;
        const rowLast = toMs(row?.last_modified_time);
        const node = { id, row, title, cwd: folderOf(row, join(root, d, id + ".meta"), home), calls: null, start: null, last: rowLast };
        if (ext === ".db") {
          try {
            const p = parsed(path, cache);
            node.calls = p.calls;
            node.start = p.first;
            node.last = Math.max(p.last ?? 0, rowLast ?? 0) || null;
          } catch { failed++; continue; }
        } else if (!(node.title && rowLast)) continue; // old format: no counts, so only a true title and time
        if (node.last == null) continue;
        node.start ??= node.last;
        node.calls ??= [];
        nodes.set(id, node);
      }
    }
  });

  // Who started whom. A chat whose parent is not here stands on its own; a loop stops at its start.
  for (const n of nodes.values()) {
    const p = str(n.row?.parent_conversation_id);
    n.parent = p && p !== n.id && ID.test(p) && !str(n.row?.battle_id) && nodes.has(p) ? p : null;
  }
  const chain = (n) => {
    const out = [];
    for (let p = n.parent; p && p !== n.id && out.length < nodes.size; p = nodes.get(p).parent) out.push(p);
    return out;
  };
  for (const n of [...nodes.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (n.parent && nodes.get(chain(n).at(-1)).parent === n.id) n.parent = null; // a loop is cut at its smallest id
  }
  for (const n of nodes.values()) {
    const c = chain(n);
    n.depth = c.length;
    n.root = c.length ? c.at(-1) : n.id;
  }

  // A helper's calls are also written into its parent's file: the deeper chat keeps each response.
  const owner = new Map();
  for (const n of nodes.values()) {
    for (const c of n.calls) {
      if (c.key.startsWith("step:")) continue;
      const o = owner.get(c.key);
      if (!o || n.depth > o.depth || (n.depth === o.depth && n.id < o.id)) owner.set(c.key, n);
    }
  }
  const usesOf = (n) => n.calls
    .filter((c) => c.key.startsWith("step:") || owner.get(c.key) === n)
    .map((c) => ({ at: c.at, model: c.model, n: c.n }));

  const running = (n) => !!Number(n.row?.not_fully_idle) && !Number(n.row?.killed) && now - n.last < LIVE_MS;
  const chats = [];
  for (const r of nodes.values()) {
    if (r.root !== r.id) continue;
    const kin = [...nodes.values()].filter((n) => n.root === r.id && n !== r);
    const helpers = kin.sort((a, b) => a.start - b.start).map((n) => {
      const uses = usesOf(n), run = running(n);
      return {
        id: n.id, up: n.parent === r.id ? null : n.parent, t: str(n.row?.agent_name) || n.title || "Helper", sort: null, k: "agent",
        model: uses.at(-1)?.model ?? null, state: run ? "working" : "done", start: n.start, last: n.last, uses,
      };
    });
    const uses = usesOf(r), run = running(r) || helpers.some((h) => h.state === "working");
    const last = Math.max(r.last, ...helpers.map((h) => h.last));
    if (last < since && !run) continue;
    chats.push({
      tool: "antigravity", id: r.id, title: r.title, cwd: r.cwd, start: r.start, last, run, up: null, job: false,
      steps: null, model: uses.at(-1)?.model ?? null, link: null, line: null, ask: null, finished: !run, group: null,
      uses, helpers,
    });
  }
  chats.sort((a, b) => b.last - a.last);
  const out = { found: true, chats };
  if (failed && !chats.length) out.error = "Antigravity chats could not be read";
  return out;
}
