import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { each, follow, ls, one, question, sentence, stepsOf, typed } from "../lines.js";
import { acyclic, readable } from "../projects.js";

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const QUIET = 2 * MIN; // a chat with no program status runs while its file changed this lately and its last turn has not ended
const NS = "claude";
const ID = /^[\w.:-]{1,100}$/;
const TYPE = /^[A-Za-z0-9][\w.:-]{0,39}$/;

const json = async (path, max = 8 << 20) => {
  try {
    if ((await stat(path)).size > max) return null;
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const count = (x) => (Number.isFinite(x) && x > 0 ? x : 0);

// What one transcript says so far. Kept between reads: only the lines added since are read.
const blank = () => ({ uses: [], first: 0, last: 0, cwd: null, entry: null, model: null, custom: null, ai: null, typed: null, up: null, bridge: null,
  ended: false, over: false, open: false, say: "", sayEnd: "", box: null, tasks: new Map(), seq: 0, calls: new Set() });

const stamp = (buf) => {
  const i = buf.indexOf('"timestamp":"');
  return i < 0 ? 0 : Date.parse(buf.toString("latin1", i + 13, i + 37)) || 0;
};

function tool(s, b) {
  const i = b.input ?? {};
  if (b.name === "TodoWrite") {
    s.tasks = new Map((i.todos ?? []).map((t, n) => [String(n + 1), { text: t.activeForm || t.content, status: t.status }]));
    s.seq = s.tasks.size;
  } else if (b.name === "TaskCreate") {
    s.tasks.set(String(++s.seq), { text: i.activeForm || i.subject, status: "pending" }); // shortcut: ids counted from 1, not read from the tool's answer
  } else if (b.name === "TaskUpdate") {
    const t = s.tasks.get(String(i.taskId));
    if (!t) return;
    if (i.status === "deleted") s.tasks.delete(String(i.taskId));
    else Object.assign(t, i.status && { status: i.status }, (i.activeForm || i.subject) && { text: i.activeForm || i.subject });
  } else if (b.name === "AskUserQuestion") {
    s.box = (i.questions ?? []).map((q) => q.question).join(" ");
  } else if (b.name === "Agent" || b.name === "Task") {
    s.calls.add(b.id);
  } else if (b.name === "SubagentHandback") {
    s.over = true; // a helper's last word
  }
}

function line(ns, path, since, main, s, buf) {
  const a = buf.includes('"type":"assistant"');
  if (!a && !buf.includes('"type":"user"')) {
    if (buf.length > 2000) return;
    const o = JSON.parse(buf);
    if (o.type === "custom-title") s.custom = one(o.customTitle, 120) || s.custom;
    else if (o.type === "ai-title") s.ai = one(o.aiTitle, 120) || s.ai;
    else if (o.type === "bridge-session") s.bridge = o.bridgeSessionId || s.bridge;
    else if (o.type === "derived-from") s.up = o.sessions?.find((x) => x.via === "subprocess" && ID.test(x.id ?? ""))?.id ?? s.up;
    else if (o.type === "system" && (o.subtype === "turn_duration" || o.subtype === "stop_hook_summary")) s.ended = true;
    return;
  }
  const at = stamp(buf);
  if (at) {
    s.first = Math.min(s.first || at, at);
    s.last = Math.max(s.last, at);
  }
  if (!a) {
    if (buf.includes('"isMeta":true')) return;
    s.ended = s.open = false;
    s.box = null;
    if (!s.typed && !buf.includes('"tool_result"') && !buf.includes('"hostSaysNotTyped":true')) {
      const o = JSON.parse(buf);
      s.cwd ??= o.cwd;
      s.entry ??= o.entrypoint;
      s.typed = typed(o.message?.content);
    }
    return;
  }
  if (at && at < since) return;
  const o = JSON.parse(buf);
  const m = o.message ?? {};
  s.cwd ??= o.cwd;
  s.entry ??= o.entrypoint;
  const model = m.model && m.model !== "<synthetic>" ? m.model : null;
  s.model = model ?? s.model;
  // One reply is written on several lines with the same id, and a chat resumed in a new file repeats old lines: it was paid for once, by the first file.
  const key = m.id || o.requestId || o.uuid;
  if (m.usage && model && key && s.last) {
    const u = m.usage;
    const hour = count(u.cache_creation?.ephemeral_1h_input_tokens);
    const n = [count(u.input_tokens), Math.max(0, count(u.cache_creation_input_tokens) - hour), hour, count(u.cache_read_input_tokens), count(u.output_tokens)];
    const had = ns.counted.get(key) ?? ns.counted.set(key, { path, use: { at: at || s.last, model, n: n.map(() => 0) } }).get(key);
    // a later line of the same reply holds the grown counts: keep the larger of each; a chat resumed in a new file repeats old lines the first file already paid for
    if (had.path === path) {
      had.use.n = had.use.n.map((x, i) => Math.max(x, n[i]));
      if (had.use.n.some(Boolean) && !s.uses.includes(had.use)) s.uses.push(had.use);
    }
  }
  if (main && o.isSidechain) return;
  let text = "";
  for (const b of Array.isArray(m.content) ? m.content : []) {
    if (b.type === "text" && b.text?.trim()) text = b.text;
    else if (b.type === "tool_use") tool(s, b);
  }
  if (text) {
    s.say = text.slice(0, 300);
    s.sayEnd = text.slice(-400);
    s.open = true;
  }
  s.ended = m.stop_reason != null && m.stop_reason !== "tool_use" && m.stop_reason !== "pause_turn";
}

// ---- the files around the transcripts
async function appDir(home) {
  for (const d of ["Library/Application Support/Claude", ".config/Claude", "AppData/Roaming/Claude"]) {
    if ((await ls(join(home, d, "claude-code-sessions"))).length) return join(home, d);
  }
  return null;
}

// The Claude app's own notes on its chats, by the id the transcript has.
async function records(ns, app, since) {
  const out = new Map();
  if (!app) return out;
  const base = join(app, "claude-code-sessions");
  const files = [];
  for (const a of await ls(base)) {
    for (const b of a.isDirectory() ? await ls(join(base, a.name)) : []) {
      if (!b.isDirectory()) continue;
      for (const f of await ls(join(base, a.name, b.name))) if (/^local_.*\.json$/.test(f.name)) files.push(join(base, a.name, b.name, f.name));
    }
  }
  const mine = new Map();
  await each(files, 32, async (path) => {
    const st = await stat(path).catch(() => null);
    if (!st) return;
    let old = ns.recs.get(path);
    if (!old || old.m !== st.mtimeMs) {
      const d = st.mtimeMs >= since || old ? await json(path) : null; // an older note is only read when a chat it started points at it
      old = { m: st.mtimeMs, d: d && record(d) };
      ns.recs.set(path, old);
    }
    mine.set(path, old);
  });
  for (const path of ns.recs.keys()) if (!mine.has(path)) ns.recs.delete(path);
  for (const { d } of mine.values()) if (d?.id) out.set(d.id, d);
  const byApp = new Map([...out.values()].map((r) => [r.app, r]));
  for (const r of out.values()) {
    const p = byApp.get(r.parent);
    if (r.parent && !p) {
      const path = files.find((f) => basename(f) === r.parent + ".json");
      const d = path && (await json(path));
      if (d?.cliSessionId) out.set(d.cliSessionId, record(d));
    }
  }
  return out;
}

function record(d) {
  const now = d.postTurnSummary ?? {};
  const current = now.summarizes_uuid === d.lastAssistantUuid && (d.latestUserFrameAt ?? 0) <= (d.lastTurnEdgeAt ?? 0);
  return { app: d.sessionId, id: d.cliSessionId, title: one(d.title, 120) || null, cwd: d.originCwd || d.cwd || null, job: !!d.scheduledTaskId, start: d.createdAt ?? null,
    last: d.lastActivityAt ?? 0, edge: d.lastTurnEdgeAt ?? null, archived: !!d.isArchived, parent: d.spawnedFrom?.sessionId ?? null, bridge: (d.bridgeSessionIds ?? []).at(-1) ?? null,
    state: current ? now.status_category : null, detail: now.status_detail ?? null, needs: now.needs_action ?? null, recap: d.turnWrapUp?.description ?? null };
}

// The sections of the Claude app's sidebar, and the chats filed in them: {app chat id: {id, name}}.
async function sections(ns, app) {
  const path = app && join(app, "claude_desktop_config.json");
  const st = path && (await stat(path).catch(() => null));
  if (!st) return new Map();
  if (ns.conf?.m !== st.mtimeMs) {
    const prefs = (await json(path))?.preferences?.epitaxyPrefs ?? {};
    const names = new Map();
    const filed = new Map();
    for (const scope of Object.values(prefs["dframe-code-sections"] ?? {})) for (const s of scope.sections ?? []) if (s.kind === "manual" && s.name) names.set(s.id, s.name);
    for (const scope of Object.values(prefs["dframe-group-scopes"] ?? {})) {
      for (const g of scope.groups ?? []) if (g.name) names.set(g.id, g.name);
      for (const [k, g] of Object.entries(scope.assignments ?? {})) if (k.startsWith("code:") && names.has(g)) filed.set(k.slice(5), { id: g, name: names.get(g) });
    }
    ns.conf = { m: st.mtimeMs, filed };
  }
  return ns.conf.filed;
}

// Claude programs that are open now, by chat id. A program that crashed leaves its file behind: its process is gone, so it does not count.
async function programs(root) {
  const out = new Map();
  for (const f of await ls(join(root, "sessions"))) {
    if (!f.name.endsWith(".json")) continue;
    const p = await json(join(root, "sessions", f.name), 1 << 20);
    if (p && ID.test(p.sessionId ?? "") && Number.isInteger(p.pid) && p.pid > 0 && alive(p.pid)) out.set(p.sessionId, p);
  }
  return out;
}

async function transcripts(root, since) {
  const out = [];
  const base = join(root, "projects");
  await each((await ls(base)).filter((d) => d.isDirectory()), 16, async (d) => {
    const entries = await ls(join(base, d.name));
    const folders = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
    await Promise.all(entries.filter((e) => e.name.endsWith(".jsonl") && !e.name.startsWith("agent-") && !e.isDirectory()).map(async (e) => {
      const path = join(base, d.name, e.name);
      const st = await stat(path).catch(() => null);
      const id = e.name.slice(0, -6);
      if (st && st.mtimeMs >= since && ID.test(id)) out.push({ path, id, st, dir: folders.has(id) ? join(base, d.name, id) : null });
    }));
  });
  return out;
}

// The helper transcripts of one chat, with what their meta files say. A quiet chat is looked at less often: nothing under it moves.
async function helperFiles(ns, c, now) {
  if (!c.dir) return [];
  let sub = ns.subs.get(c.path);
  if (!sub || sub.m !== c.st.mtimeMs || now - sub.at > (now - c.st.mtimeMs < 3 * HOUR ? 30e3 : 5 * MIN)) {
    const all = await readdir(join(c.dir, "subagents"), { recursive: true }).catch(() => []);
    const flows = all.some((x) => x.startsWith("workflows"));
    const names = new Map();
    for (const s of flows ? await ls(join(c.dir, "workflows", "scripts")) : []) {
      const m = /^(.+)-(wf_[\w-]+)\.js$/.exec(s.name);
      if (m) names.set(m[2], m[1]);
    }
    // a run that has ended leaves a record of its own next to the scripts
    const ended = new Set((flows ? await ls(join(c.dir, "workflows")) : []).filter((f) => /^wf_[\w-]+\.json$/.test(f.name)).map((f) => f.name.slice(0, -5)));
    sub = { at: now, m: c.st.mtimeMs, names, ended, files: all.filter((x) => /(^|[\\/])agent-[^\\/]+\.jsonl$/.test(x)).map((x) => x.replaceAll("\\", "/")) };
    ns.subs.set(c.path, sub);
  }
  const files = [];
  await each(sub.files, 16, async (rel) => {
    const path = join(c.dir, "subagents", rel);
    const st = await stat(path).catch(() => null);
    if (!st) return;
    const mp = path.replace(/\.jsonl$/, ".meta.json");
    const ms = await stat(mp).catch(() => null);
    let meta = ns.meta.get(mp);
    if (ms && (!meta || meta.m !== ms.mtimeMs)) ns.meta.set(mp, (meta = { m: ms.mtimeMs, v: await json(mp, 1 << 20) }));
    files.push({ path, rel, st, meta: meta?.v ?? {}, flow: /^workflows\/(wf_[\w-]+)\//.exec(rel)?.[1] ?? null });
  });
  return [files.map((f) => ({ ...f, over: sub.ended.has(f.flow) })), sub.names, sub.ended];
}

async function readFile_(ns, path, st, since, main) {
  const mark = ns.marks.get(path) ?? ns.marks.set(path, {}).get(path);
  if (mark.state && mark.at === st.size && mark.ino === st.ino) return mark.state;
  const make = () => {
    if (mark.state) for (const [k, c] of ns.counted) if (c.path === path) ns.counted.delete(k);
    return blank();
  };
  try {
    await follow(path, mark, make, (s, buf) => line(ns, path, since, main, s, buf));
  } catch {
    return mark.state ?? null; // gone or unreadable: this one file stays out
  }
  return mark.state;
}

export async function read({ home, now = Date.now(), since = now - 8 * DAY, cache = new Map() }) {
  const root = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const app = await appDir(home);
  const found = !!app || (await stat(root).then((s) => s.isDirectory(), () => false));
  if (!found) return { found, chats: [] };
  try {
    const ns = cache.get(NS) ?? cache.set(NS, { marks: new Map(), counted: new Map(), subs: new Map(), recs: new Map(), meta: new Map(), conf: null }).get(NS);
    const [list, recs, filed, open] = await Promise.all([transcripts(root, since), records(ns, app, since), sections(ns, app), programs(root)]);
    list.sort((a, b) => (a.st.birthtimeMs || a.st.mtimeMs) - (b.st.birthtimeMs || b.st.mtimeMs)); // the first file to hold a reply owns it
    const chats = [];
    const seen = new Set();
    for (const c of list) {
      seen.add(c.path);
      c.s = await readFile_(ns, c.path, c.st, since, true);
    }
    for (const c of list.filter((c) => c.s)) {
      let [files = [], names, ended = new Set()] = await helperFiles(ns, c, now);
      for (const f of files) {
        seen.add(f.path);
        f.s = await readFile_(ns, f.path, f.st, since, false);
      }
      files = files.filter((f) => f.s);
      chats.push(chat(c, files, names, ended, recs.get(c.id), filed, open.get(c.id), now));
    }
    const listed = new Set(list.map((c) => c.path));
    for (const p of [...ns.subs.keys()].filter((p) => !listed.has(p))) ns.subs.delete(p);
    const gone = new Set([...ns.marks.keys()].filter((p) => !seen.has(p)));
    if (gone.size) {
      for (const p of gone) ns.marks.delete(p);
      for (const [k, c] of ns.counted) if (gone.has(c.path)) ns.counted.delete(k);
    }
    const byApp = new Map(chats.map((c) => [c.rec?.app, c]));
    for (const c of chats) {
      const parent = c.rec?.parent && byApp.get(c.rec.parent);
      c.up = (parent && parent.id !== c.id ? parent.id : null) ?? c.up;
      delete c.rec;
    }
    return { found, chats: acyclic(chats.filter((c) => c.s.last || c.s.uses.length)).map(({ s, ...c }) => c) };
  } catch {
    return { found, chats: [], error: "Claude Code's files could not be read." };
  }
}

function chat(c, files, names, ended, rec, filed, prog, now) {
  const s = c.s;
  const last = Math.max(s.last || rec?.last || c.st.mtimeMs, ...files.map((f) => f.s.last)); // a chat waiting for its helpers is still at work
  const wrote = Math.max(c.st.mtimeMs, ...files.map((f) => f.st.mtimeMs));
  const run = prog?.status === "busy" || (!["idle", "waiting"].includes(prog?.status) && now - wrote < QUIET && !s.ended);
  const steps = stepsOf([...s.tasks.values()], run);
  const title = rec?.title || s.custom || (prog?.nameSource !== "derived" && one(prog?.name, 120)) || s.ai || s.typed || null;
  const bridge = rec?.bridge || prog?.bridgeSessionId || s.bridge;
  let ask = null;
  if (!run && prog?.status === "waiting") ask = { at: prog.statusUpdatedAt || last, q: one(s.box || "A step needs your OK.", 400) };
  else if (!run && rec && ["blocked", "review_ready"].includes(rec.state) && rec.needs && !rec.archived) ask = { at: rec.edge || last, q: one(rec.needs, 400) };
  else if (!run && s.open && question(s.sayEnd)) ask = { at: last, q: one(question(s.sayEnd), 400) };
  return { tool: "claude", id: c.id, title, cwd: rec?.cwd || s.cwd || prog?.cwd || "", start: rec?.start || s.first || c.st.birthtimeMs || last, last, run,
    up: s.up && s.up !== c.id ? s.up : null, job: !!rec?.job || s.entry === "sdk-cli", steps, model: s.model,
    link: bridge && ID.test(bridge) ? "https://claude.ai/code/" + bridge : null, line: sentence(rec?.recap || rec?.detail || s.say), ask,
    finished: !run && (rec?.state === "completed" || (!!steps && steps[0] === steps[1])), group: filed.get(rec?.app) ?? null, uses: s.uses,
    helpers: helpers(files, names, ended, c, now), s, rec };
}

function helpers(files, names, ended, c, now) {
  const flows = new Map();
  const out = [];
  const ids = new Set(files.map((f) => basename(f.path).slice(6, -6)));
  const owner = new Map(); // which transcript holds the Agent call with this id
  for (const f of files) for (const call of f.s.calls) owner.set(call, basename(f.path).slice(6, -6));
  for (const call of c.s.calls) owner.set(call, null);
  for (const f of files) {
    const id = basename(f.path).slice(6, -6);
    const m = f.meta;
    const up = [m.parentAgentId, owner.get(m.toolUseId)].find((x) => x && x !== id && ids.has(x)) ?? f.flow;
    const state = m.finished === true || f.s.ended || f.s.over || f.over ? "done" : now - f.st.mtimeMs < QUIET ? "working" : "quiet";
    const h = { id, up, t: one(m.description, 80) || readable(m.agentType ?? "") || "Helper", sort: TYPE.test(m.agentType ?? "") ? m.agentType : null, k: "agent",
      model: f.s.model ?? (TYPE.test(m.model ?? "") ? m.model : null), state, start: f.s.first || f.st.birthtimeMs, last: f.s.last || f.st.mtimeMs, uses: f.s.uses };
    out.push(h);
    if (f.flow) (flows.get(f.flow) ?? flows.set(f.flow, []).get(f.flow)).push(h);
  }
  for (const [id, team] of flows) {
    const end = team.every((h) => h.state === "done");
    out.push({ id, up: null, t: readable(one(names.get(id), 80)) || "Workflow", sort: null, k: "flow", model: null, state: team.some((h) => h.state === "working") ? "working" : end || ended.has(id) ? "done" : "quiet",
      start: Math.min(...team.map((h) => h.start)), last: Math.max(...team.map((h) => h.last)), uses: [] });
  }
  return acyclic(out);
}
