import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { each, follow, ls, one, question, sentence, stepsOf, typed } from "../lines.js";
import { acyclic } from "../projects.js";

const run = promisify(execFile);
const MIN = 60000;
const DAY = 86400000;
const OPEN = 15 * MIN; // Codex writes nothing while a long command runs; a turn it never closed (a crash) stops counting after this
const QUIET = 2 * MIN;
const NS = "codex";
const WANT = ["id", "rollout_path", "name", "cwd", "created_at", "updated_at", "archived", "source", "thread_source", "model", "agent_nickname", "agent_role"];

const blank = () => ({ uses: [], recs: [], first: 0, last: 0, id: null, cwd: null, source: null, thread: null, parent: null, nick: null, role: null, skip: false, model: null,
  turn: null, total: null, cnt: [], plan: [], typed: null, say: "", sayEnd: "", open: false });

// [new text, saved, -, read again, written]: what Codex calls input holds the saved and the read-again part
const n5 = (u) => {
  const [w, c, o] = [u.cache_write_input_tokens, u.cached_input_tokens, u.output_tokens].map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  return [Math.max(0, u.total_tokens - o - c - w) || 0, w, 0, c, o];
};

function line(ns, path, since, s, buf) {
  const head = buf.toString("latin1", 0, Math.min(buf.length, 400));
  const at = Date.parse(/"timestamp":"([^"]+)"/.exec(head)?.[1] ?? "") || 0;
  if (at) s.first = Math.min(s.first || at, at);
  if (head.includes('_call"') && !head.includes('_call_output"')) {
    if (!buf.includes("update_plan")) return;
    const p = JSON.parse(buf).payload;
    if (!/update_plan$/.test(p.name)) return;
    s.plan = (JSON.parse(p.arguments).plan ?? []).map((x) => ({ text: x.step ?? x.content, status: x.status }));
  } else if (head.includes('"session_meta"')) {
    const p = JSON.parse(buf).payload;
    s.id ??= p.id;
    s.cwd ??= p.cwd;
    s.source ??= typeof p.source === "string" ? p.source : null;
    s.thread ??= p.thread_source;
    const sub = p.source?.subagent;
    if (sub) {
      s.parent = sub.thread_spawn?.parent_thread_id ?? null;
      s.nick = sub.thread_spawn?.agent_nickname ?? null;
      s.role = sub.thread_spawn?.agent_role ?? null;
      s.skip = !s.parent; // a review Codex made for itself
    }
  } else if (head.includes('"turn_context"')) {
    s.model = JSON.parse(buf).payload.model || s.model;
  } else if (head.includes('"token_usage_record"')) {
    const p = JSON.parse(buf).payload;
    if (!p.response_id || ns.counted.has(p.response_id)) return;
    ns.counted.set(p.response_id, path); // a forked chat repeats these: the first file owns them
    if (at >= since && p.usage && n5(p.usage).some(Boolean)) s.recs.push({ at, model: p.model || s.model, n: n5(p.usage) });
  } else if (head.includes('"event_msg"')) {
    const o = JSON.parse(buf);
    const p = o.payload;
    if (p.type === "task_started") {
      s.turn = s.last = at;
      s.open = false;
    } else if (p.type === "task_complete" || p.type === "turn_aborted") {
      s.turn = null;
      s.last = at;
      if (p.last_agent_message) {
        s.say = p.last_agent_message.slice(0, 300);
        s.sayEnd = p.last_agent_message.slice(-400);
        s.open = true;
      }
    } else if (p.type === "token_count" && p.info?.total_token_usage) {
      const total = p.info.total_token_usage;
      const was = s.total;
      s.total = total;
      s.last = at;
      // Older Codex has no per-reply record: the step is the growth of the running total, or the last reply when the total started again.
      const step = was && total.total_tokens >= was.total_tokens ? Object.fromEntries(Object.keys(total).map((k) => [k, (total[k] ?? 0) - (was[k] ?? 0)])) : p.info.last_token_usage;
      if (step && at >= since && n5(step).some(Boolean)) s.cnt.push({ at, model: s.model, n: n5(step) });
    }
  } else if (!s.typed && head.includes('"role":"user"') && head.includes('"type":"message"')) {
    s.typed = typed(JSON.parse(buf).payload.content);
  }
}

// Codex's own list of chats: names, models, helpers. Optional: without it the rollouts alone still give a chat.
async function threads(root, since) {
  const dbs = (await ls(root)).filter((f) => /^state_\d+\.sqlite$/.test(f.name)).map((f) => f.name).sort((a, b) => parseInt(b.slice(6)) - parseInt(a.slice(6)));
  if (!dbs.length) return [];
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(root, dbs[0]);
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.prepare("SELECT 1 FROM threads LIMIT 1").get();
  } catch {
    // while Codex runs, the side file may be missing; nothing is written then, so it can be read as a plain file
    db?.close();
    db = new DatabaseSync(pathToFileURL(path).href + "?immutable=1", { readOnly: true });
  }
  try {
    const have = new Set(db.prepare("PRAGMA table_info(threads)").all().map((c) => c.name));
    return db.prepare(`SELECT ${WANT.filter((c) => have.has(c)).join(",")} FROM threads WHERE updated_at >= ?`).all(Math.floor(since / 1000));
  } finally {
    db.close();
  }
}

// Rollouts of the days in the window; a chat resumed after that is found through the list above.
async function rollouts(root, since, now) {
  const out = [];
  const base = join(root, "sessions");
  const near = (y, m, d) => Date.UTC(y, m - 1, d) >= since - 2 * DAY && Date.UTC(y, m - 1, d) <= now + 2 * DAY;
  for (const y of await ls(base)) {
    for (const m of /^\d{4}$/.test(y.name) ? await ls(join(base, y.name)) : []) {
      for (const d of /^\d\d$/.test(m.name) ? await ls(join(base, y.name, m.name)) : []) {
        if (!/^\d\d$/.test(d.name) || !near(+y.name, +m.name, +d.name)) continue;
        for (const f of await ls(join(base, y.name, m.name, d.name))) if (/^rollout-.*\.jsonl$/.test(f.name)) out.push(join(base, y.name, m.name, d.name, f.name));
      }
    }
  }
  return out;
}

// Which Claude chat started each running `codex exec` job, from the programs above it: a job holds its transcript open and the chat's program stands over it.
async function starters(ns, jobs, home) {
  const todo = jobs.filter((j) => !ns.started.has(j.path) && Date.now() - (ns.tried.get(j.path) ?? 0) > 30000);
  if (!todo.length) return;
  for (const j of todo) ns.tried.set(j.path, Date.now());
  try {
    const real = new Map(await Promise.all(todo.map(async (j) => [await realpath(j.path).catch(() => j.path), j.path])));
    const ps = (await run("ps", ["-axo", "pid=,ppid=,comm="], { timeout: 10000, maxBuffer: 1 << 24 })).stdout.split("\n").map((l) => l.trim().split(/\s+/, 3));
    const above = new Map(ps.map((r) => [r[0], r[1]]));
    const chats = new Map();
    const dir = join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "sessions");
    for (const f of (await ls(dir)).filter((f) => f.name.endsWith(".json"))) {
      try {
        const p = JSON.parse(await readFile(join(dir, f.name), "utf8"));
        chats.set(String(p.pid), p.sessionId);
      } catch {
        // not a program file
      }
    }
    const pids = ps.filter((r) => r.length > 2 && basename(r[2]) === "codex").map((r) => r[0]);
    if (!pids.length) return;
    let pid = null;
    let up = null;
    for (const l of (await run("lsof", ["-a", "-p", pids.join(","), "-Fpn"], { timeout: 10000, maxBuffer: 1 << 26 }).catch((e) => e)).stdout?.split("\n") ?? []) {
      if (l[0] === "p") {
        pid = up = l.slice(1);
        for (let n = 0; up && !chats.has(up) && n < 40; n++) up = above.get(up);
      } else if (pid && real.has(l.slice(1))) ns.started.set(real.get(l.slice(1)), chats.get(up) ?? null);
    }
  } catch {
    // no ps or lsof: the jobs then stand under their project
  }
}

export async function read({ home, now = Date.now(), since = now - 8 * DAY, cache = new Map() }) {
  const root = process.env.CODEX_HOME || join(home, ".codex");
  const found = await stat(root).then((s) => s.isDirectory(), () => false);
  if (!found) return { found, chats: [] };
  try {
    const ns = cache.get(NS) ?? cache.set(NS, { marks: new Map(), counted: new Map(), started: new Map(), tried: new Map() }).get(NS);
    const rows = new Map((await threads(root, since).catch(() => [])).map((r) => [r.rollout_path, r]));
    const paths = new Set([...rows.keys(), ...(await rollouts(root, since, now))]);
    const list = [];
    await each([...paths], 16, async (path) => {
      const st = await stat(path).catch(() => null);
      if (st?.isFile() && st.mtimeMs >= since) list.push({ path, st, row: rows.get(path) });
    });
    list.sort((a, b) => (a.st.birthtimeMs || a.st.mtimeMs) - (b.st.birthtimeMs || b.st.mtimeMs));
    for (const t of list) t.s = await readRollout(ns, t, since);
    const listed = new Set(list.map((t) => t.path));
    for (const p of [...ns.marks.keys()].filter((p) => !listed.has(p))) {
      ns.marks.delete(p);
      for (const [k, o] of ns.counted) if (o === p) ns.counted.delete(k);
    }
    const all = list.filter((t) => t.s && !t.s.skip).map((t) => Object.assign(t, { id: t.row?.id || t.s.id || /([0-9a-f-]{36})\.jsonl$/.exec(t.path)?.[1] || basename(t.path) }));
    const by = new Map(all.map((t) => [t.id, t]));
    const top = (t) => {
      for (let n = 0; t.s.parent && n < 6; n++) t = by.get(t.s.parent) ?? t;
      return t;
    };
    const kids = new Map();
    for (const t of all.filter((t) => t.s.parent)) {
      const boss = top(t);
      if (boss !== t && !boss.s.parent) (kids.get(boss.id) ?? kids.set(boss.id, []).get(boss.id)).push(t);
    }
    const chats = all.filter((t) => !t.s.parent).map((t) => chat(t, kids.get(t.id) ?? [], now));
    await starters(ns, chats.filter((c) => c.job && c.run).map((c) => ({ path: all.find((t) => t.id === c.id).path })), home);
    for (const c of chats) c.up = ns.started.get(all.find((t) => t.id === c.id).path) ?? null;
    return { found, chats: chats.filter((c) => c.last) };
  } catch {
    return { found, chats: [], error: "Codex's files could not be read." };
  }
}

async function readRollout(ns, t, since) {
  const mark = ns.marks.get(t.path) ?? ns.marks.set(t.path, {}).get(t.path);
  if (mark.state && mark.at === t.st.size && mark.ino === t.st.ino) return mark.state;
  const make = () => {
    if (mark.state) for (const [k, p] of ns.counted) if (p === t.path) ns.counted.delete(k);
    return blank();
  };
  try {
    await follow(t.path, mark, make, (s, buf) => line(ns, t.path, since, s, buf));
  } catch {
    return mark.state ?? null;
  }
  return mark.state;
}

const uses = (s) => (s.recs.length ? s.recs : s.cnt);
const busy = (t, now) => t.s.turn != null && now - t.st.mtimeMs < OPEN;

function chat(t, team, now) {
  const { s, row } = t;
  const run = busy(t, now);
  const steps = stepsOf(s.plan, run);
  const job = s.source === "exec" || row?.source === "exec" || (row?.thread_source ?? s.thread) === "automation";
  const last = s.last || t.st.mtimeMs; // opening an old chat touches Codex's own list; that is no work
  const helpers = acyclic(team.map((h) => ({ id: h.id, up: h.s.parent === t.id ? null : h.s.parent, t: one(h.row?.agent_nickname || h.s.nick, 80) || "Helper",
    sort: h.row?.agent_role || h.s.role || null, k: "agent", model: h.s.model || h.row?.model || null, start: h.s.first || h.st.birthtimeMs, last: h.s.last || h.st.mtimeMs,
    state: busy(h, now) ? (now - h.st.mtimeMs < QUIET ? "working" : "quiet") : "done", uses: uses(h.s) })));
  const q = question(s.sayEnd);
  return { tool: "codex", id: t.id, title: one(row?.name, 120) || s.typed || null, cwd: row?.cwd || s.cwd || "", start: (row?.created_at && row.created_at * 1000) || s.first || last,
    last, run, up: null, job, steps, model: s.model || row?.model || null, link: null, line: sentence(s.say),
    ask: !run && !job && s.open && q ? { at: last, q: one(q, 400) } : null, finished: !!row?.archived || (!run && !!steps && steps[0] === steps[1]), group: null,
    uses: uses(s), helpers };
}
