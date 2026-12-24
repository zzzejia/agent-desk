import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { each } from "./lines.js";
import { checked, dollars } from "./prices.js";
import { acyclic, norm, sha, where } from "./projects.js";

const git = promisify(execFile);
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const KEEP = 10 * MIN; // how long a helper that has ended stays in the tree
const KEEP_DAYS = 14; // the ledger and the readers look this far back
const FAMILY = 5; // chats started by one chat on one day that keep a row of their own
const TOOLS = {
  claude: ["Claude Code", () => import("./readers/claude.js")],
  codex: ["Codex", () => import("./readers/codex.js")],
  antigravity: ["Antigravity", () => import("./readers/antigravity.js")],
};
const caches = new Map(); // what the readers keep between two collects, by home folder
const repos = new Map(); // commits by repository, looked up every 10 minutes at most

const pad = (n) => String(n).padStart(2, "0");
export const day = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
const fine = (x) => (x > 0 ? Math.max(0.0001, round(x, 4)) : 0); // a priced amount above 0 is never sent as 0
const cents = (x) => [x[0], x[1] === null ? null : x[1] < 0.01 ? fine(x[1]) : round(x[1], 2), ...(x[1] !== null && x[2] ? [1] : [])]; // x = [tokens, dollars, tokens nobody priced]

// What these requests used: tokens, dollars, and both by kind [new text, saved, read again, written]. null where nothing is known, never 0.
// part: 1 when the dollars leave out tokens of a model with no known price.
function tally(...lists) {
  const k = new Array(10).fill(0);
  let priced = 0;
  for (const u of lists.flat()) {
    const cost = dollars(u.model, u.n);
    if (cost) priced += u.n.reduce((a, b) => a + b, 0);
    u.n.forEach((x, i) => {
      k[i] += x;
      k[5 + i] += cost?.[i] ?? 0;
    });
  }
  const tok = k[0] + k[1] + k[2] + k[3] + k[4];
  if (!tok) return { tok: null, usd: null, use: null };
  const use = [k[0], k[1] + k[2], k[3], k[4], ...[k[5], k[6] + k[7], k[8], k[9]].map(fine)];
  return { tok, usd: priced ? fine(k[5] + k[6] + k[7] + k[8] + k[9]) : null, use: priced ? use : null, ...(priced && priced < tok && { part: 1 }) };
}

// A chat's money as a pair [tokens, dollars] with a third element 1 when it is partial.
const pair = (t) => (t.tok === null ? [null, null] : [t.tok, t.usd, ...(t.part ? [1] : [])]);

// Tokens and dollars of each of the last 15 minutes, oldest first; minpart is 1 for a minute whose dollars leave out unpriced tokens.
function minutes(lists, now) {
  const min = new Array(15).fill(0);
  const usd = new Array(15).fill(0);
  const priced = new Array(15).fill(0);
  let any = false;
  for (const u of lists.flat()) {
    any = true;
    const age = now - u.at;
    if (age >= 15 * MIN) continue;
    const i = 14 - Math.floor(Math.max(0, age) / MIN);
    const tok = u.n.reduce((a, b) => a + b, 0);
    const cost = dollars(u.model, u.n);
    min[i] += tok;
    usd[i] += (cost ?? []).reduce((a, b) => a + b, 0);
    if (cost) priced[i] += tok;
  }
  return any ? { min, minusd: usd.map(fine), minpart: min.map((x, i) => +(priced[i] > 0 && priced[i] < x)) } : { min: null, minusd: null, minpart: null };
}

// ---- projects
function projectsOf(chats, state, prefs, home) {
  const reg = state.projects;
  const sections = new Map(Object.entries(reg).filter(([id]) => id.startsWith("s-")).map(([id, p]) => [norm(p.name), id]));
  reg["one-offs"] ??= { name: "One-offs", last: "" };
  for (const c of chats) {
    if (c.group) {
      c.sec = "s-" + sha(c.group.id).slice(0, 10);
      sections.set(norm(c.group.name), c.sec);
      reg[c.sec] = { last: "", ...reg[c.sec], name: c.group.name };
    }
  }
  for (const c of chats) {
    const w = where(c.cwd, home);
    c.root = w;
    // a folder named like a section of the Claude app is that section
    c.fold = w && (sections.get(norm(w.name)) ?? w.id);
    if (w && c.fold === w.id) reg[w.id] = { last: "", ...reg[w.id], name: w.name };
  }
  const by = new Map(chats.map((c) => [c.id, c]));
  const memo = new Map();
  const of = (c) => {
    if (!memo.has(c)) {
      memo.set(c, "one-offs"); // a ring of chats ends here
      const move = prefs.chats?.[sha(c.id)]?.p;
      let p = move && reg[move] ? move : c.sec;
      const boss = !p && c.up && by.get(c.up);
      p ??= boss && of(boss) !== "one-offs" ? of(boss) : c.fold ?? "one-offs";
      memo.set(c, p);
    }
    return memo.get(c);
  };
  for (const c of chats) {
    c.p = of(c);
    reg[c.p].last = [reg[c.p].last, day(c.last)].sort().pop();
  }
}

function hues(state, ids) {
  const used = Object.values(state.hues);
  for (const id of ids) {
    if (id === "one-offs" || state.hues[id]) continue;
    const n = (h) => used.filter((x) => x === h).length;
    state.hues[id] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].reduce((a, h) => (n(h) < n(a) ? h : a));
    used.push(state.hues[id]);
  }
}

// ---- the ledger: what every chat used, by day and model, so a total never shrinks when an agent deletes its old files
const seen = new WeakMap();

function enter(state, c, now) {
  const lists = [c.uses, ...c.helpers.map((h) => h.uses)];
  const size = lists.reduce((a, l) => a + l.length, 0) + ":" + lists.flat().reduce((a, u) => a + u.n.reduce((x, y) => x + y, 0), 0); // a reply raised in place keeps the count and changes the tokens
  if (state.ledger[c.id]) state.ledger[c.id].p = c.p; // it may have been filed somewhere else
  if (size.startsWith("0:") || seen.get(state)?.get(c.id) === size) return;
  const was = (state.ledger[c.id] ??= { tool: c.tool, p: c.p, at: now, days: {} });
  (seen.get(state) ?? seen.set(state, new Map()).get(state)).set(c.id, size);
  const days = {};
  for (const u of lists.flat()) {
    const e = ((days[day(u.at)] ??= {})[u.model ?? ""] ??= [0, null]);
    const cost = dollars(u.model, u.n);
    e[0] += u.n.reduce((a, b) => a + b, 0);
    if (cost) e[1] = (e[1] ?? 0) + cost.reduce((a, b) => a + b, 0);
  }
  for (const [d, models] of Object.entries(days)) {
    for (const [m, [tok, usd]] of Object.entries(models)) {
      const old = ((was.days[d] ??= {})[m] ??= [0, null]);
      old[0] = Math.max(old[0], tok);
      old[1] = usd === null ? old[1] : Math.max(old[1] ?? 0, fine(usd));
    }
  }
  was.at = now;
}

const add = (a, [tok, usd]) => [a[0] + tok, usd === null ? a[1] : (a[1] ?? 0) + usd, a[2] + (usd === null ? tok : 0)];

function ledgerTotals(state, now) {
  const today = day(now);
  const week = day(now - 6 * DAY);
  const from = day(now - (KEEP_DAYS - 1) * DAY);
  const spent = {};
  const perDay = new Map();
  for (const e of Object.values(state.ledger)) {
    for (const [d, models] of Object.entries(e.days)) {
      const p = (spent[e.p] ??= { since: d, today: [0, null, 0], week: [0, null, 0], all: [0, null, 0], models: new Map() });
      p.since = d < p.since ? d : p.since;
      for (const [m, x] of Object.entries(models)) {
        p.all = add(p.all, x);
        if (d >= week) p.week = add(p.week, x);
        if (d === today) p.today = add(p.today, x);
        p.models.set(m, add(p.models.get(m) ?? [0, null, 0], x));
        if (d >= from) perDay.set(d + "\n" + e.tool, add(perDay.get(d + "\n" + e.tool) ?? [0, null, 0], x));
      }
    }
  }
  for (const p of Object.values(spent)) {
    p.all = cents(p.all);
    p.week = cents(p.week);
    p.today = cents(p.today);
    p.models = [...p.models].filter(([m, x]) => m && x[0]).sort((a, b) => (b[1][1] ?? 0) - (a[1][1] ?? 0) || b[1][0] - a[1][0]).slice(0, 6).map(([m, x]) => [m, ...cents(x)]);
  }
  const tokens = [...perDay].filter(([, x]) => x[0]).map(([k, x]) => [...k.split("\n"), ...cents(x)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1));
  return { spent, tokens };
}

// ---- code saved: the commits of a repository by day, looked up again after 10 minutes
function commits(root, now) {
  let r = repos.get(root);
  if (r && now - r.at < 10 * MIN) return r.days;
  const run = (...args) => git("git", ["-C", root, "-c", "log.showSignature=false", ...args], { timeout: 8000, maxBuffer: 1 << 24 }).then((x) => x.stdout);
  const days = (async () => {
    const out = new Map();
    try {
      const email = (await run("config", "user.email").catch(() => "")).trim();
      const log = await run("log", "--all", "--since=" + new Date(now - 9 * DAY).toISOString(), "--format=%ct", ...(email ? ["--author=" + email] : []));
      for (const t of log.split("\n").filter(Boolean)) {
        const at = Number(t) * 1000;
        const [n, last] = out.get(day(at)) ?? [0, 0];
        out.set(day(at), [n + 1, Math.max(last, at)]);
      }
    } catch {
      // not a repository, or no git: no commit numbers
    }
    return out;
  })();
  repos.set(root, (r = { at: now, days }));
  return days;
}

// ---- the two documents
function helperRows(c, now) {
  const all = new Map(c.helpers.map((h) => [h.id, h]));
  const rows = c.helpers
    .filter((h) => h.state !== "done" || now - h.last < KEEP)
    .sort((a, b) => (b.state !== "done") - (a.state !== "done") || b.last - a.last)
    .slice(0, 60);
  const shown = new Set(rows.map((h) => h.id)); // after the cut: a helper never hangs on one that was cut off
  const near = (id) => {
    for (let n = 0; id && !shown.has(id) && n < 20; n++) id = all.get(id)?.up ?? null;
    return shown.has(id) ? id : null;
  };
  return rows
    .map((h) => {
      const up = near(h.up);
      return { id: sha(c.id + h.id), up: up && sha(c.id + up), t: h.t, k: h.k, model: h.model, state: h.state, start: h.start, last: h.last, ...tally(h.uses) };
    });
}

function liveRow(c, now) {
  const lists = [c.uses, ...c.helpers.map((h) => h.uses)];
  const own = tally(c.uses);
  const start = c.start || c.last;
  return { id: sha(c.id), p: c.p, t: c.title ?? "New chat", tool: c.tool, link: c.link, up: c.up ? sha(c.up) : null, run: c.run, start,
    ran: Math.max(0, Math.floor(((c.run ? now : c.last) - start) / 1000)), last: c.last, steps: c.steps, help: c.helpers.filter((h) => h.k === "agent").length,
    ...tally(...lists), own: pair(own), ...minutes(lists, now), model: c.model, helpers: helperRows(c, now) };
}

export async function collect({ home, now = Date.now(), state, prefs = {} }) {
  Object.assign(state, { v: 1, ledger: state.ledger ?? {}, hues: state.hues ?? {}, projects: state.projects ?? {}, pins: state.pins ?? {} });
  const cache = caches.get(home) ?? caches.set(home, new Map()).get(home);
  const since = now - KEEP_DAYS * DAY;
  const out = await Promise.all(Object.entries(TOOLS).map(async ([id, [name, load]]) => {
    try {
      const r = await (await load()).read({ home, now, since, cache });
      return { id, found: !!r.found, error: r.error ?? null, chats: Array.isArray(r.chats) ? r.chats.map((c) => ({ helpers: [], uses: [], ...c, tool: id })) : [] };
    } catch {
      return { id, found: true, error: `${name} could not be read.`, chats: [] };
    }
  }));
  const chats = acyclic(out.flatMap((t) => t.chats));
  projectsOf(chats, state, prefs, home);
  hues(state, Object.entries(state.projects).sort((a, b) => b[1].last.localeCompare(a[1].last) || a[0].localeCompare(b[0])).map(([id]) => id));
  for (const c of chats) enter(state, c, now);

  const floor = day(now - 7 * DAY);
  const ledger = ledgerTotals(state, now);
  const pinned = new Set((prefs.pins ?? []).filter((x) => x.k === "project").map((x) => x.id));
  const hidden = Object.entries(prefs.projects ?? {}).filter(([, v]) => v?.hide).map(([id]) => id);
  for (const [id, p] of Object.entries(state.projects)) if (id !== "one-offs" && p.last < day(now - 120 * DAY) && !pinned.has(id)) delete state.projects[id];
  const listed = Object.entries(state.projects)
    .filter(([id, p]) => p.last >= day(now - (KEEP_DAYS - 1) * DAY) || pinned.has(id) || hidden.includes(id))
    .sort((a, b) => b[1].last.localeCompare(a[1].last) || a[0].localeCompare(b[0]))
    .filter(([id], i) => i < 60 || pinned.has(id));
  const projects = listed.map(([id, p]) => ({ id, name: p.name, hue: id === "one-offs" ? 0 : state.hues[id], last: p.last }));

  const live = chats.filter((c) => c.run || c.last >= now - 3 * HOUR).sort((a, b) => b.run - a.run || b.last - a.last);
  // a small record of each pinned chat, so its card outlives the windows above and its deleted file
  const chatPins = (prefs.pins ?? []).filter((x) => x.k === "chat").map((x) => x.id);
  for (const id of Object.keys(state.pins)) if (!chatPins.includes(id)) delete state.pins[id];
  for (const c of chats) {
    const id = sha(c.id);
    if (!chatPins.includes(id)) continue;
    const { tok, usd, part } = tally(c.uses, ...c.helpers.map((h) => h.uses));
    state.pins[id] = { title: c.title ?? "New chat", p: c.p, tool: c.tool, last: c.last, tok, usd, ...(part && { part }) };
  }
  const week = chats.filter((c) => !c.job && day(c.last) >= floor).sort((a, b) => b.last - a.last);
  // A chat can start hundreds of others in a day. The newest five each keep a row; the rest share one that counts them.
  // Its tokens leave out those that `live` holds as well, or the tree would count them twice.
  const inLive = new Set(live.filter((c) => !c.job).map((c) => sha(c.id)));
  const starters = new Set(week.map((c) => c.up));
  const families = new Map();
  const rows = week.filter((c) => {
    if (!c.up || c.finished || starters.has(c.id)) return true;
    const key = [c.up, c.p, day(c.last)].join("\n");
    return (families.get(key) ?? families.set(key, []).get(key)).push(c) <= FAMILY;
  });
  const events = rows.map((c) => {
    const { tok, usd, part } = tally(c.uses, ...c.helpers.map((h) => h.uses));
    return { id: sha(c.id), p: c.p, at: c.last, day: day(c.last), k: c.finished ? "done" : "work", t: c.title ?? "New chat", line: c.line, tool: c.tool, link: c.link, n: null, up: c.up ? sha(c.up) : null, tok, usd, ...(part && { part }) };
  });
  for (const [key, l] of families) {
    const rest = l.slice(FAMILY);
    if (!rest.length) continue;
    const [c] = rest;
    const old = rest.filter((x) => !inLive.has(sha(x.id)));
    const { tok, usd, part } = tally(...old.flatMap((x) => [x.uses, ...x.helpers.map((h) => h.uses)]));
    events.push({ id: sha("more " + key), p: c.p, at: c.last, day: day(c.last), k: "work", t: "Chats started by another chat", line: null, tool: c.tool, link: null, n: null, up: sha(c.up), more: rest.length, old: old.length, tok, usd, ...(part && { part }) });
  }
  const saved = new Map(); // [project, day] -> [commits, the last one's time], over every repository of the project
  const repoOf = [...new Map(week.filter((c) => c.root?.git).map((c) => [c.p + "\n" + c.root.root, [c.p, c.root.root]])).values()];
  const found = new Map();
  await each([...new Set(repoOf.map((r) => r[1]))], 6, async (root) => found.set(root, await commits(root, now)));
  for (const [p, root] of repoOf) {
    for (const [d, [n, at]] of found.get(root)) {
      const [was, last] = saved.get(p + "\n" + d) ?? [0, 0];
      if (d >= floor) saved.set(p + "\n" + d, [was + n, Math.max(last, at)]);
    }
  }
  for (const [key, [n, at]] of saved) {
    const [p, d] = key.split("\n");
    const same = events.find((e) => e.p === p && e.day === d);
    if (same) same.n = n;
    else events.push({ id: sha(`git ${p} ${d}`), p, at, day: d, k: "work", t: "Code saved", line: null, tool: null, link: null, n, up: null, tok: null, usd: null });
  }
  events.sort((a, b) => b.at - a.at);
  // The board takes 400 rows. Every day gives its newest first, so a busy day cannot push out the others.
  const rank = new Map();
  const nth = {};
  for (const e of events) rank.set(e, (nth[e.day] = (nth[e.day] ?? 0) + 1));
  events.sort((a, b) => rank.get(a) - rank.get(b));
  const asks = week.filter((c) => c.ask && c.ask.at >= now - 3 * DAY).map((c) => ({ id: sha(c.id), p: c.p, at: c.ask.at, t: c.title ?? "New chat", q: c.ask.q, tool: c.tool, link: c.link }))
    .sort((a, b) => b.at - a.at).slice(0, 20);
  const pinnedChats = chatPins.filter((id) => state.pins[id] && !inLive.has(id)).map((id) => ({ id, ...state.pins[id] }));
  const board = { v: 1, at: now, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, projects, events: events.slice(0, 400), asks, pinned: pinnedChats, tokens: ledger.tokens, priced: checked,
    tools: out.map((t) => ({ id: t.id, found: t.found, error: t.error })) };
  while (JSON.stringify(board).length > 240000 && board.events.length) board.events = board.events.slice(0, -20); // the page's service takes 300,000 with `live`

  const shown = new Set(projects.map((p) => p.id));
  return {
    live: { v: 1, at: now, seen: true, chats: live.filter((c) => !c.job).map((c) => liveRow(c, now)), jobs: live.filter((c) => c.job).slice(0, 60).map((c) => liveRow(c, now)),
      spent: Object.fromEntries(Object.entries(ledger.spent).filter(([p]) => shown.has(p))) },
    board,
  };
}
