// What Desk draws, as text. No page and no network here: app.js shows the result and listens.
// Every title, name and sentence comes from outside, so each one goes through esc(). Links are kept only for claude.ai.
const TOOLS = { claude: ["Claude Code", "Cl"], codex: ["Codex", "Cx"], antigravity: ["Antigravity", "Ag"] };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TICK = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.5l2.4 2.4 4.6-5.3"/></svg>';
const dt = (day) => new Date(day + "T00:00:00Z");
const shift = (day, n) => new Date(dt(day).getTime() + n * 864e5).toISOString().slice(0, 10);
const dateWords = (day) => `${WD[dt(day).getUTCDay()]} ${dt(day).getUTCDate()} ${MO[dt(day).getUTCMonth()]}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const rec = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const pick = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const count = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
const isDay = (s) => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(dt(s));
const safeLink = (u) => (typeof u === "string" && u.startsWith("https://claude.ai/") ? u : null);
const hueOf = (h) => (Number.isInteger(h) && h >= 1 && h <= 12 ? h : 0);
const upper = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const tk = (n) => (n >= 999.5e6 ? (n / 1e9).toFixed(1) + "B" : n >= 9.95e6 ? Math.round(n / 1e6) + "M" : n >= 999.5e3 ? (n / 1e6).toFixed(1) + "M" : n >= 999.5 ? Math.round(n / 1e3) + "K" : String(Math.round(n)));
const ax = (n) => tk(n).replace(/\.0+(?=\D|$)/, "");
const nice = (v) => {
  const p = 10 ** Math.floor(Math.log10(v || 1));
  return [1, 2, 3, 4, 5, 6, 8, 10].find((s) => s * p >= v) * p;
};
const mins = (sec) => {
  const m = Math.round(count(sec) / 60);
  return m < 60 ? `${m || "under 1"} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
// "claude-opus-5-6" is "Opus 5.6", "gpt-6.2-sol" is "GPT-6.2 Sol". Another name stays as it is.
const modelName = (m) => {
  const c = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(m),
    g = /^gpt-([\d.]+)(?:-([a-z]+))?/.exec(m);
  return c ? `${upper(c[1])} ${c[2]}${c[3] ? "." + c[3] : ""}` : g ? `GPT-${g[1]} ${upper(g[2])}`.trim() : String(m);
};
// A round monogram instead of a maker's logo; the name is for screen readers.
const mono = (tool) => (Object.hasOwn(TOOLS, tool) ? `<span class="mono" role="img" aria-label="${TOOLS[tool][0]}">${TOOLS[tool][1]}</span>` : `<span class="mono" aria-hidden="true">?</span>`);
const maker = (n) => (/^claude/.test(n.model) ? "claude" : /^(gpt|codex|o\d)/.test(n.model) ? "codex" : /^gemini/.test(n.model) ? "antigravity" : n.tool);

// ---- what a person can change: prefs
export const blank = () => ({ v: 1, at: 0, open: "now", dollars: true, pins: [], projects: {}, chats: {} });
export function fixPrefs(p) {
  if (!p || typeof p !== "object") return blank();
  const seen = new Set();
  const pins = list(p.pins)
    .filter((x) => (x.k === "project" || x.k === "chat") && typeof x.id === "string" && !seen.has(x.k + x.id) && seen.add(x.k + x.id))
    .map((x) => ({ k: x.k, id: x.id, size: x.size === "big" ? "big" : "small", name: String(x.name || ""), hue: hueOf(x.hue) }));
  return { v: 1, at: Number.isFinite(p.at) ? p.at : 0, open: p.open === "days" ? "days" : "now", dollars: p.dollars !== false, pins, projects: rec(p.projects), chats: rec(p.chats) };
}

// ---- money: tokens lead and dollars follow, "2.6M ≈ $1.70": what the same work costs with an API key. A figure is [tokens, dollars, 1 when a part has no price].
// "≥" says the same, with the unpriced part left out. A priced amount is never sent as 0, so 0 or null dollars next to tokens means no price at all.
let DOL = true;
const usd = (v) => "$" + (v >= 99.5 ? Math.round(v).toLocaleString("en-US") : v.toFixed(2));
const toks = (v) => (v === null || v === undefined ? "no reading" : tk(v));
const hole = ([tok, cost]) => tok > 0 && !cost;
const eq = (f) => (!DOL || !f[0] ? "" : hole(f) ? "no price" : f[1] < 0.01 ? (f[2] ? "> $0" : "< $0.01") : `${f[2] ? "≥" : "≈"} ${usd(f[1])}`);
const plus = (a, b) => (Number.isFinite(b) ? count(a) + b : a); // nothing known stays nothing, never a zero
const add2 = (x, y) => [plus(x[0], y[0]), plus(x[1], y[1]), !!(x[2] || y[2] || hole(x) || hole(y))];
const five = (a) => sum((a || []).slice(-5)) / 5; // a chat reports when a step ends, so the newest minute alone is mostly empty
const lately = (c) => [Math.round(five(c.min)), five(c.minusd), c.min.some((v, i) => i > 9 && (c.minpart?.[i] || hole([v, c.minusd?.[i]])))];

// ---- the model: one answer of /api/all, made safe to draw. A field that is missing or odd becomes empty, never a guess.
export let M = null;
let crowd = false; // more at work than a phone can show one by one
export function model(d, now, ui = {}) {
  d = rec(d);
  const live = d.live && typeof d.live === "object" ? d.live : null,
    b = rec(d.board),
    prefs = fixPrefs(d.prefs);
  DOL = prefs.dollars;
  let tz = b.tz || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dayOf = (ms) => (Number.isFinite(ms) ? dayFmt.format(ms) : "");
  const hhmm = (ms) => (Number.isFinite(ms) ? timeFmt.format(ms) : "");
  const today = dayOf(now);
  const days = Array.from({ length: 8 }, (_, i) => shift(today, -i));
  const pins = prefs.pins;
  const projects = list(b.projects).map((p) => {
    const mine = rec(pick(prefs.projects, String(p.id)));
    return { id: String(p.id), name: String(mine.name || p.name || p.id), hue: hueOf(p.hue), last: isDay(p.last) ? p.last : null, hide: mine.hide === true };
  });
  const byId = new Map(projects.map((p) => [p.id, p]));
  // a pin keeps the name and colour it had, for a project that has been quiet longer than the reader looks back
  const P = (id) => {
    const pin = pins.find((x) => x.k === "project" && x.id === String(id));
    return byId.get(String(id)) || { id: String(id ?? "one-offs"), name: pin ? pin.name : "One-offs", hue: pin ? pin.hue : 0, last: null, hide: false };
  };
  const home = (id, p) => {
    const m = rec(pick(prefs.chats, String(id)));
    return String(typeof m.p === "string" && m.p ? m.p : p ?? "one-offs");
  };
  const title = (x) => String(x.t || "Untitled");
  const known = (t) => (Object.hasOwn(TOOLS, t) ? t : null);
  const events = list(b.events)
    .filter((e) => isDay(e.day))
    .map((e) => ({ id: String(e.id), p: home(e.id, e.p), at: e.at, day: e.day, big: e.k === "done", t: title(e), line: e.line ? String(e.line) : null, tool: known(e.tool), link: safeLink(e.link), n: count(e.n), more: count(e.more), timed: true, raw: e }))
    .sort((x, y) => count(y.at) - count(x.at));
  const asks = list(b.asks)
    .map((a) => ({ id: String(a.id), p: home(a.id, a.p), at: a.at, t: title(a), q: String(a.q || ""), tool: known(a.tool), link: safeLink(a.link) }))
    .sort((x, y) => count(y.at) - count(x.at));
  const at = live && Number.isFinite(live.at) ? live.at : null;
  const age = at === null ? Infinity : now - at;
  const fifteen = (a) => (Array.isArray(a) && a.length ? Array.from({ length: 15 }, (_, i) => count(a[a.length - 15 + i])) : null);
  const used = (x) => ({ tok: num(x.tok), usd: num(x.usd), part: !!x.part || (Array.isArray(x.own) && (!!x.own[2] || hole(x.own))), own: Array.isArray(x.own) ? x.own.map(count) : null });
  const steps = (s) => (Array.isArray(s) && s[1] > 0 && s[0] >= 0 && s[0] <= s[1] ? [s[0], s[1], String(s[2] || "")] : null);
  // ---- the tree: chats, the chats they started, their helpers, and what runs in the background. `up` is who started it.
  const nodes = new Map();
  const add = (n) => nodes.has(n.id) || nodes.set(n.id, Object.assign(n, { kids: [], boss: null, lift: false }));
  const up = (x) => (x.up == null ? null : String(x.up));
  const ran = (x, run) => (Number.isFinite(x.start) ? count((run ? at : x.last) - x.start) / 1000 : null);
  const lead = [...list(live && live.chats), ...list(live && live.jobs)];
  for (const x of lead) {
    const run = !!x.run;
    add({ id: String(x.id), up: up(x), p: home(x.id, x.p), t: title(x), tool: known(x.tool), job: x.job === true, model: x.model, run, start: x.start, last: x.last, ran: ran(x, run), ...used(x), min: fifteen(x.min), minusd: fifteen(x.minusd), minpart: fifteen(x.minpart), steps: steps(x.steps), help: count(x.help), link: safeLink(x.link) });
  }
  for (const x of lead) {
    const c = nodes.get(String(x.id));
    for (const h of list(x.helpers)) {
      if (h.part || hole([h.tok, h.usd])) c.part = true;
      const run = h.state === "working";
      add({ id: String(h.id), up: up(h) ?? c.id, p: c.p, t: String(h.t || (h.k === "flow" ? "Workflow" : "Helper")), flow: h.k === "flow", helper: true, tool: c.tool, model: h.model, run, quiet: h.state === "quiet", start: h.start, last: h.last, ran: ran(h, run), ...used(h) });
    }
  }
  // the chats of the last 8 days that are no longer running
  for (const e of events) if ("up" in e.raw && e.tool && (!e.more || e.raw.old)) add({ id: e.id, more: count(e.raw.old), up: up(e.raw), p: e.p, t: e.t, old: true, tool: e.tool, run: false, last: e.at, ran: null, ...used(e.raw), line: e.line, link: e.link });
  const lifted = new Set(pins.filter((x) => x.k === "chat").map((x) => x.id));
  for (const n of nodes.values()) {
    let boss = nodes.get(n.up);
    for (let x = boss, i = 0; boss && x; x = nodes.get(x.up)) if (x === n || ++i > 20) boss = null; // two that name each other
    n.boss = boss || null;
    n.lift = !n.helper && lifted.has(n.id); // a pinned chat stands in Pinned, with the helpers it started
    if (n.boss && !n.lift) n.boss.kids.push(n);
  }
  const bands = [...nodes.values()].filter((c) => !c.helper && c.min && sum(c.min)).sort((x, y) => sum(y.min) - sum(x.min));
  const total = (j) => sum(bands.map((c) => c.min[j]));
  // tokens per day: the 14 days up to the newest day that has a number. A day with no row at all is a gap.
  const rows = (Array.isArray(b.tokens) ? b.tokens : []).filter((r) => Array.isArray(r) && isDay(r[0]) && Number.isFinite(r[2]));
  const lastDay = rows.map((r) => r[0]).reduce((x, y) => (y > x ? y : x), shift(today, -1));
  const td = Array.from({ length: 14 }, (_, i) => shift(lastDay, i - 13)).map((day) => {
    const r = rows.filter((x) => x[0] === day);
    const of = (s) => r.filter((x) => !s || x[1] === s).map((x) => [count(x[2]), x[3], x[4]]).reduce(add2, [null, null]);
    return { d: day, gap: !r.length, ...Object.fromEntries(Object.keys(TOOLS).map((t) => [t, of(t)])), all: of() };
  });
  // a pinned chat that is not in the live list: what the computer kept of it, however old
  const idle = new Map(list(b.pinned).map((x) => [String(x.id), { id: String(x.id), t: title({ t: x.title }), p: home(x.id, x.p), tool: known(x.tool), last: x.last, tok: num(x.tok), usd: num(x.usd), part: !!x.part }]));
  const tools = list(b.tools).map((t) => ({ id: String(t.id), found: t.found === true, error: t.error ? String(t.error) : null }));
  M = {
    now, tz, today, days, projects, P, dayOf, hhmm, events, asks, at, prefs, pins, nodes, idle, td, tools, ui,
    // under 45 seconds: live. Up to 3 minutes: late. Beyond: the computer is off or asleep, and nothing claims to be running.
    state: age < 45e3 ? "live" : age < 180e3 ? "late" : "off",
    off: age >= 180e3,
    none: !live,
    haveBoard: !!d.board,
    run: [...nodes.values()].filter((c) => !c.helper && c.run),
    bands,
    total,
    spent: rec(live && live.spent),
    priced: isDay(b.priced) ? b.priced : null,
    lmax: nice(Math.max(1, ...Array.from({ length: 15 }, (_, j) => total(j)))),
    smax: Math.max(1, ...[...nodes.values()].flatMap((c) => (c.run && c.min) || [])),
    dmax: nice(Math.max(1, ...td.map((x) => x.all[0]))),
    phone: typeof d.phone === "string" ? d.phone : null,
    plain: d.plain === true,
  };
  crowd = working(roots()) > (crowd ? 6 : 8); // two limits, so that one more or less does not fold and unfold the page
  return M;
}
const roots = () => [...M.nodes.values()].filter((n) => !n.boss && !n.lift && !M.P(n.p).hide);
/** What decides the layout. While it stays the same only numbers change, so nothing is redrawn. */
export const liveKey = () => JSON.stringify([M.today, M.state, M.none, M.run.map((c) => c.id), [...M.nodes.values()].map((n) => [n.id, n.up, n.p, n.run, n.quiet, n.t, n.model, n.steps, n.link, n.lift, n.more, !!n.min])]);

const dayWord = (day) => (day === M.today ? "Today" : day === shift(M.today, -1) ? "Yesterday" : dateWords(day));
const whenWords = (ms) => {
  const w = dayWord(M.dayOf(ms));
  return `${/^To|^Ye/.test(w) ? w.toLowerCase() : w} ${M.hhmm(ms)}`;
};
const H = (id) => `data-h="${M.P(id).hue}"`;
const cont = (x) => (x.link ? `<a class="btn ghost" data-f="go:${esc(x.id)}" href="${esc(x.link)}" target="_blank" rel="noopener">Continue in Claude</a>` : "");
const app = (tool) => `<span class="app">${mono(tool)}</span>`;

// ---- live: the small words that change every few seconds. Each sits in an element with data-live="<key>".
/** What a key counts. The tokens and their dollars both come from here, so "≈" always joins the same work. */
function figure(key) {
  const [k, id] = key.split(":"),
    c = M.nodes.get(id);
  if (k === "tnow") return M.run.length && !M.run.some((c) => c.min) ? [null, null] : M.bands.map(lately).reduce(add2, [0, 0]);
  if (k === "today") return M.spent[id]?.today || null;
  if (k === "week") return M.spent[id]?.week || null;
  if (k === "pm") return c?.min && lately(c)[0] ? lately(c) : null;
  return !c ? null : c.flow ? cost(c) : [c.tok, c.usd, c.part];
}
export function liveText(key) {
  if (key.startsWith("usd:")) return eq(figure(key.slice(4)) || []);
  const [k, id] = key.split(":"),
    c = id && M.nodes.get(id);
  if (k === "stat") return statLine();
  if (k === "axt") return ax(M.lmax);
  if (k === "axm") return ax(M.lmax / 2);
  if (k === "xnow") return M.off ? M.hhmm(M.at) : "now";
  if (c && k === "ran") return mins(c.ran);
  const f = figure(key);
  if (c && k === "pm") return !c.min ? "no reading" : f ? tk(f[0]) + " a min" : "quiet";
  if (k === "tnow") return upper(toks(f[0]));
  return f ? toks(f[0]) : "";
}
const lv = (key, cls = "") => `<span class="${cls}" data-live="${esc(key)}">${esc(liveText(key))}</span>`;
const fig = (tokens, dollars, cls = "") => `<span class="fig ${cls}"><span class="num">${tokens}</span> <span class="usd num">${dollars}</span></span>`;
const plain = (f, cls) => fig(`<span class="amt">${toks(f[0])}</span>`, eq(f), cls);
const both = (key, cls, words = "") => fig(lv(key, "amt lnum") + words, lv("usd:" + key));
/** "Live" is only said while tokens really move: a chat replied in the last two minutes. */
let CUT = false; // Desk shows a saved copy: that is never "Live", however new it is
export const setCut = (v) => (CUT = !!v);
export const flowing = () => M.state === "live" && !CUT && M.run.some((c) => M.now - c.last < 120e3);
const stat = () => `<p class="small lstat${flowing() ? " on" : ""}" role="status" data-live="stat">${esc(statLine())}</p>`;
function statLine() {
  if (M.at === null) return "Your computer has not sent anything yet.";
  if (CUT) return `Saved copy from ${whenWords(M.at)}. Updating…`;
  if (M.state === "live") return flowing() ? "Live" : "Updated just now";
  if (M.state === "late") return `Updated ${Math.max(1, Math.round((M.now - M.at) / 60e3))} min ago`;
  const day = M.dayOf(M.at);
  return `Your computer was last heard from ${day === M.today ? "" : dateWords(day) + ", "}${M.hhmm(M.at)}. These numbers are from then.`;
}
// the circle = finished steps out of all steps of the chat's own plan. No plan, no circle.
function ring(c) {
  if (!c.steps) return `<span class="noplan"><i></i></span>`;
  const C = 2 * Math.PI * 20,
    [done, of] = c.steps;
  return `<svg class="ring" viewBox="0 0 48 48" role="img" aria-label="${done} of ${of} steps done"><circle class="trk" cx="24" cy="24" r="20"/>
    <circle class="arc" cx="24" cy="24" r="20" stroke-dasharray="${((done / of) * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 24 24)"/><text x="24" y="28.5" text-anchor="middle">${done}/${of}</text></svg>`;
}
// the tiny line: this chat's tokens a minute over 15 minutes, all chats on one scale
export function sparkPaths(c) {
  const pts = c.min.map((v, j) => `${((j * 64) / 14).toFixed(1)} ${(20.5 - (v / M.smax) * 18).toFixed(1)}`);
  return `<path class="ar" d="M0 22L${pts.join("L")}L64 22Z"/><path class="ln" d="M${pts.join("L")}"/>`;
}
const spark = (c) => (c.min && c.run ? `<svg class="spark" data-spark="${esc(c.id)}" viewBox="0 0 64 22" preserveAspectRatio="none" aria-hidden="true">${sparkPaths(c)}</svg>` : "");

// ---- the top: two views and the settings button
export function topBar(ui) {
  const seg = [["now", "Now"], ["days", "Days"]].map(([v, w]) => `<button data-view="${v}" data-f="view:${v}" aria-pressed="${ui.view === v}">${w}</button>`);
  return `<div class="seg" role="group" aria-label="View">${seg.join("")}</div>
    <button class="gear" data-sheet="settings" data-f="settings" aria-label="Settings"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg></button>`;
}
/** One plain line when Desk shows a copy or a save failed: why, and what to do. */
export function banner(ui) {
  const out = [];
  const from = ui.copyAt ? ` This is the copy from ${whenWords(ui.copyAt)}.` : "";
  if (ui.conn === "offline") out.push(`<p>Desk can’t be reached.${from}</p>`);
  if (ui.note) out.push(`<p>${esc(ui.note)}</p>`);
  if (ui.saveErr) out.push(`<p>${esc(ui.saveErr)}</p><button class="btn" data-do="retry" data-f="retry">Try again</button>`);
  return out.length ? `<div class="banner" role="status">${out.join("")}</div>` : "";
}

// ---- lines of finished work
// One line: what the thing is, then its project, when, and which tool did it. Opens in place for its sentence and "Continue".
function lineHTML(e, { project = true, day = false } = {}) {
  const meta = [project && `<span class="pn">${esc(M.P(e.p).name)}</span>`, [day && dayWord(e.day), e.timed && M.hhmm(e.at)].filter(Boolean).join(" "), !e.big && (!e.tool ? "code saved" : !e.more && "chat ended"), e.tool && app(e.tool), e.n ? plural(e.n, "code change").replace(/ /g, "&nbsp;") : ""].filter(Boolean).join(" · ");
  const head = `<span class="mark">${e.big ? `<span class="blk">${TICK}</span>` : "<i></i>"}</span><div><p class="${e.big ? "landmark" : "minor"}">${e.more ? `${e.more} more, started by another chat` : esc(e.t)}</p><p class="small">${meta}</p></div>`;
  const body = (e.line ? `<p class="dim">${esc(e.line)}</p>` : "") + cont(e);
  return `<li ${H(e.p)}>${body ? `<details class="ln" data-k="e:${esc(e.id)}"><summary data-f="e:${esc(e.id)}">${head}</summary><div class="ln-more">${body}</div></details>` : `<div class="ln"><div class="ln-head">${head}</div></div>`}</li>`;
}
const fold = (k, cls, words, body) => `<details class="fold ${cls}" data-k="${k}"><summary data-f="${k}">${words}</summary>${body}</details>`;
const shown = (p) => !M.P(p).hide;
function askHTML(a) {
  return `<div class="q"><p class="pname" ${H(a.p)}><i class="dot"></i>${esc(M.P(a.p).name)}</p><p class="q-text">${esc(a.q || a.t)}</p>
    <p class="small q-note">${[a.q ? esc(a.t) : "Waiting for you in the chat", Number.isFinite(a.at) && "asked " + whenWords(a.at), a.tool && app(a.tool)].filter(Boolean).join(" · ")}</p>
    ${a.link ? `<div class="q-btns">${cont(a)}</div>` : ""}</div>`;
}
function waitsHTML() {
  const l = M.asks.filter((a) => shown(a.p)),
    newest = l.find((a) => Number.isFinite(a.at));
  return l.length ? fold("waits", "pin", `<span class="pill ask">${l.length}</span><span>${l.length === 1 ? "waits" : "wait"} for you${newest ? " · newest " + whenWords(newest.at) : ""}</span>`, `<div class="fold-body">${l.map(askHTML).join("")}</div>`) : "";
}

// ---- the tree: who started whom. A name and one short line each; a tap opens the rest in place. app.js draws the wires between the circles.
const alive = (n) => n.run || !!n.quiet || n.kids.some(alive);
const working = (l) => sum(l.map((n) => (n.run && !n.flow ? 1 : 0) + working(n.kids)));
// the ring: finished steps of the chat's own plan; whole when it has none
function orb(n) {
  const C = 2 * Math.PI * 22,
    part = n.steps ? n.steps[0] / n.steps[1] : 1;
  return `<span class="orb"><span class="ball"><svg class="halo" viewBox="0 0 48 48" aria-hidden="true"><circle class="trk" cx="24" cy="24" r="22"/><circle class="arc" cx="24" cy="24" r="22" stroke-dasharray="${(part * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 24 24)"/></svg>${n.flow ? `<b class="num">${n.kids.length}</b>` : mono(maker(n))}</span></span>`;
}
function doing(n) {
  const under = working(n.kids);
  if (n.run && M.off) return "was working";
  if (n.flow && n.run) return `${under} of ${n.kids.length} at work`;
  if (n.run) return `working${n.ran === null ? "" : " " + lv("ran:" + n.id, "num")}`;
  if (under && !M.off) return `${under} at work below`;
  if (n.quiet) return "quiet, not finished";
  return n.helper || n.job ? "finished" : Number.isFinite(n.last) ? (n.boss && n.boss.p !== n.p ? "" : "ended ") + whenWords(n.last) : "ended";
}
// What a chat (with the chats it started) or a helper used. A chat's own number holds its helpers already.
const cost = (n) => n.kids.reduce((s, k) => (k.helper && !n.helper ? s : add2(s, cost(k))), n.flow ? [null, null] : [n.tok, n.usd, n.part]);
const pnb = (p) => `<button class="pnb" data-sheet="project" data-id="${esc(p)}"><i class="dot"></i><span>${esc(M.P(p).name)}</span></button>`;
const pinned = (k, id) => M.pins.find((p) => p.k === k && p.id === id);
const act = (word, attrs, cls = "") => `<button class="btn ${cls}" data-do="${word}" ${attrs}>`;
/** The buttons of one chat: pin it, make it big or small, move it, and the project it belongs to. */
function chatActs(n) {
  if (n.helper) return "";
  const pin = pinned("chat", n.id),
    id = `data-id="${esc(n.id)}"`,
    i = M.pins.indexOf(pin);
  const move = M.ui.moving === n.id;
  return `<div class="acts">${act(pin ? "unpin" : "pin", `data-k="chat" ${id} data-f="pin:${esc(n.id)}"`)}${pin ? "Unpin" : "Pin"}</button>
    ${pin ? `${act("size", `data-k="chat" ${id}`)}${pin.size === "big" ? "Make small" : "Make big"}</button>${i > 0 ? `${act("up", `data-k="chat" ${id}`)}Move up</button>` : ""}${i < M.pins.length - 1 ? `${act("down", `data-k="chat" ${id}`)}Move down</button>` : ""}` : ""}
    ${act("moving", `${id} data-f="mv:${esc(n.id)}" aria-expanded="${move}"`, "wide")}Project: ${esc(M.P(n.p).name)} · change</button></div>
    ${move ? `<ul class="pick" aria-label="Move to">${M.projects.filter((p) => !p.hide).map((p) => `<li ${H(p.id)}><button class="btn ghost" data-do="to" ${id} data-p="${esc(p.id)}"${p.id === n.p ? ' aria-current="true"' : ""}><i class="dot"></i>${esc(p.name)}</button></li>`).join("")}</ul>` : ""}`;
}
function nodeInfo(n) {
  const fact = (k, v) => `<li><span class="dim">${k}</span><b class="num">${v}</b></li>`;
  return [
    n.steps && `<p>${n.steps[0]} of ${plural(n.steps[1], "step")} done${n.steps[2] && n.run && !M.off ? `. At: ${esc(n.steps[2])}` : ""}</p>`,
    n.line && `<p class="dim">${esc(n.line)}</p>`,
    n.min && n.run && sum(n.min) && `<div class="pulse">${spark(n)}${both("pm:" + n.id, "small up")}</div>`,
    `<ul class="facts">${[n.model && fact("Model", esc(modelName(n.model))), Number.isFinite(n.ran) && fact("Run time", lv("ran:" + n.id)), n.help && fact("Helpers so far", n.help), Number.isFinite(n.start) && fact("Started", esc(whenWords(n.start)))].filter(Boolean).join("")}</ul>`,
    n.boss ? `<p class="small">Started by ${esc(n.boss.t)}</p>` : n.job ? `<p class="small">Started by a schedule or a script</p>` : "",
    cont(n),
    chatActs(n),
  ].filter(Boolean).join("");
}
const byLast = (x, y) => alive(y) - alive(x) || count(x.start) - count(y.start);
function nodeHTML(n) {
  const other = n.boss && String(n.boss.p) !== String(n.p) ? `<span class="pn">${esc(M.P(n.p).name)}</span> · ` : "";
  const state = M.off ? "still" : n.run ? "run" : n.quiet || alive(n) ? "rests" : "still";
  return `<li class="node ${state}${n.helper || n.job ? " mini" : ""}" ${H(n.p)}><details class="nd" name="nd" data-k="n:${esc(n.id)}"><summary data-f="n:${esc(n.id)}">${orb(n)}<span class="nt"><b>${esc(n.t)}</b><span class="small">${other}${n.tok === null && !n.flow ? "" : both("amt:" + n.id)}<span class="nw">${n.tok === null && !n.flow ? "" : " · "}${doing(n)}</span></span></span></summary>
    <div class="ninfo">${nodeInfo(n)}</div></details>${n.kids.length ? `<ul class="kids">${branch(n.id, n.kids)}</ul>` : ""}</li>`;
}
// What stands under one: those that work, then the others as a few small marks that open. When many work, their helpers wait in such a
// bunch too, and of more than five side by side the first four stand alone. The chats it started stay in sight: that is who works for whom.
function branch(key, l) {
  const small = (n) => n.helper || n.job,
    on = l.filter(alive).sort(byLast),
    show = on.filter((n) => !crowd || !small(n)),
    more = on.filter((n) => crowd && small(n)),
    still = l.filter((n) => !alive(n)).sort((x, y) => count(y.last) - count(x.last));
  if (show.length > 5) more.unshift(...show.splice(4));
  if (more.length === 1) show.push(more.pop());
  const n = more.filter((x) => x.run).length,
    words = `${more.every(small) ? plural(more.length, "helper") : more.length + " more"}${M.off ? "" : n === more.length ? " at work" : `, ${n} at work`}`;
  return show.map(nodeHTML).join("") + cluster("w:" + key, more, words, M.off ? "" : n ? " on run" : " on") + cluster("s:" + key, still, heads(still) + " earlier", "");
}
const cluster = (key, l, words, cls) =>
  l.length ? `<li class="rest${cls}" ${H(l[0].p)}><details data-k="${esc(key)}"><summary data-f="${esc(key)}">${bunch(l)}<span class="nt"><span class="small">${words}</span>${plain(l.map(cost).reduce(add2, [null, null]), "small")}</span></summary><ul class="kids">${few(l)}</ul></details></li>` : "";
// Some rows stand for many chats (`more`): they are counted, not drawn.
const heads = (l) => l.reduce((s, x) => s + (x.more || 1), 0);
const few = (l) => {
  const one = l.filter((n) => !n.more).slice(0, 20),
    older = heads(l) - one.length;
  return one.map(nodeHTML).join("") + (older ? `<li class="small older">and ${older} older</li>` : "");
};
const bunch = (l) => `<span class="bunch" aria-hidden="true">${l.slice(0, 4).map((n) => `<i>${mono(maker(n))}</i>`).join("")}</span>`;
/** The projects with their top chats, and what each has at work. */
function groups() {
  const by = new Map();
  for (const n of roots()) by.set(n.p, [...(by.get(n.p) || []), n]);
  return [...by].map(([p, l]) => ({ p: M.P(p), l, n: working(l), on: l.some(alive), last: Math.max(...l.map((n) => count(n.last))) }));
}
const pinnedProjects = () => new Set(M.pins.filter((x) => x.k === "project").map((x) => x.id)); // pinned, small or big: it lives under Pinned and nowhere else

// ---- Pinned: cards in two columns. Big takes both, small one.
function projectCard(pin) {
  const p = M.P(pin.id),
    g = groups().find((x) => x.p.id === p.id),
    big = pin.size === "big",
    live = g && g.on,
    since = [...M.events.filter((e) => e.p === p.id).map((e) => e.day), ...(g ? [M.dayOf(g.last)] : [])].sort().at(-1) || p.last;
  const when = live && !M.off ? `${g.n} at work` : !since ? "No work in the last 8 days" : M.days.includes(since) ? `Last worked ${dayWord(since).toLowerCase()}` : `Quiet since ${dateWords(since)}`;
  const today = M.spent[p.id] ? lv("today:" + p.id, "amt lnum") : "",
    week = M.spent[p.id] ? lv("week:" + p.id, "amt") : "";
  if (!big) return `<li class="card" ${H(p.id)}><button class="cardb" data-sheet="project" data-id="${esc(p.id)}" data-f="pc:${esc(p.id)}"><span class="cname"><i class="dot"></i>${esc(p.name)}</span><span class="small">${when}</span>${today ? `<span class="small cnum">${fig(today, lv("usd:today:" + p.id))} today</span>` : ""}</button></li>`;
  const done = M.events.filter((e) => e.p === p.id && e.big).slice(0, 3);
  const body = live ? `<ul class="kids roots">${branch("p:" + p.id, g.l)}</ul>` : done.length ? `<ul class="lines">${done.map((e) => lineHTML(e, { project: false, day: true })).join("")}</ul>` : "";
  return `<li class="card big proj${live ? " liveb" : ""}" data-p="${esc(p.id)}" ${H(p.id)}><button class="phead" data-sheet="project" data-id="${esc(p.id)}" data-f="pc:${esc(p.id)}"><i class="disc"></i><b>${esc(p.name)}</b><span class="small">${when}</span></button>
    ${today ? `<div class="two"><span><span class="small">Today</span>${fig(today, lv("usd:today:" + p.id))}</span><span><span class="small">7 days</span>${fig(week, lv("usd:week:" + p.id))}</span></div>` : ""}${body}</li>`;
}
// a pinned chat that is not at work: a quiet card with what the computer kept of it, or only the name it was pinned with
const ranWhen = (q) => (Number.isFinite(q.last) ? `Last ran ${whenWords(q.last)}` : "Not at work");
function quietCard(pin, q) {
  const wide = pin.size === "big" ? " wide" : "";
  if (!q) return `<li class="card${wide}" data-h="${pin.hue}"><button class="cardb" data-sheet="chat" data-id="${esc(pin.id)}" data-f="pc:${esc(pin.id)}"><span class="cname"><i class="dot"></i>${esc(pin.name || "Chat")}</span><span class="small">No work in the last 8 days</span></button></li>`;
  return `<li class="card${wide}" ${H(q.p)}>${pnb(q.p)}<button class="cardb" data-sheet="chat" data-id="${esc(q.id)}" data-f="pc:${esc(q.id)}"><span class="cname">${esc(q.t)}</span><span class="small">${ranWhen(q)}</span>${q.tok === null ? "" : `<span class="small cnum">${plain([q.tok, q.usd, q.part])}</span>`}</button></li>`;
}
function chatCard(pin) {
  const n = M.nodes.get(pin.id),
    big = pin.size === "big";
  if (!n) return quietCard(pin, M.idle.get(pin.id));
  const state = n.run && !M.off ? `working ${lv("ran:" + n.id, "num")}` : Number.isFinite(n.last) ? `ended ${whenWords(n.last)}` : "ended";
  if (!big) return `<li class="card${n.run && !M.off ? " liveb" : ""}" ${H(n.p)}>${pnb(n.p)}<button class="cardb" data-sheet="chat" data-id="${esc(n.id)}" data-f="pc:${esc(n.id)}"><span class="cname">${esc(n.t)}</span><span class="small">${state}</span><span class="small cnum">${both("amt:" + n.id)}</span></button></li>`;
  return `<li class="card big proj${n.run && !M.off ? " liveb" : ""}" ${H(n.p)}>${pnb(n.p)}<button class="lrow" data-sheet="chat" data-id="${esc(n.id)}" data-f="pc:${esc(n.id)}">${ring(n)}<span class="lbody"><b>${esc(n.t)}</b><span class="small">${state}</span>
    ${n.steps && n.steps[2] ? `<span class="small step">${n.run && !M.off ? "Now" : "Last"}: ${esc(n.steps[2])}</span>` : ""}${n.run && n.min ? `<span class="rate">${spark(n)}${both("pm:" + n.id, "small up")}</span>` : `<span class="small">${both("amt:" + n.id)}</span>`}</span></button>
    ${n.kids.length ? `<ul class="kids roots">${branch("c:" + n.id, n.kids)}</ul>` : ""}</li>`;
}
// On Days the same cards, in the same order, all small: a tap opens the same sheet.
function pinnedHTML(days) {
  const cards = M.pins
    .filter((x) => (x.k === "project" ? shown(x.id) : true))
    .map((x) => ((x = days ? { ...x, size: "small" } : x), x.k === "project" ? projectCard(x) : chatCard(x)));
  return cards.length ? `<h2 class="h6${days ? " nb" : ""}">Pinned</h2><ul class="pins">${cards.join("")}</ul>` : "";
}

// ---- Now
function nowTree() {
  const hid = pinnedProjects(),
    gs = groups().filter((g) => !hid.has(g.p.id) && !g.p.hide),
    on = gs.filter((g) => g.on).sort((x, y) => y.n - x.n || x.p.name.localeCompare(y.p.name)),
    still = gs.filter((g) => !g.on).sort((x, y) => y.last - x.last),
    n = sum(on.map((g) => g.n)),
    cut = M.pins.some((x) => x.k === "chat" || shown(x.id)); // with pins this is "everything else", and the cards above hold the rest
  const word = cut ? "Everything else" : M.off ? "Last known" : n ? `${n} at work` : "Nobody at work",
    aside = cut ? (M.off ? "last known" : n ? `${n} at work` : "") : "";
  const head = cut && !on.length ? "" : `<div class="dh"><h2>${word}</h2>${aside ? `<span class="dim">${aside}</span>` : ""}</div>`;
  const trees = on.map(({ p, l, n }) => `<section class="proj" data-p="${esc(p.id)}" ${H(p.id)}><button class="phead" data-sheet="project" data-id="${esc(p.id)}" data-f="proj:${esc(p.id)}"><i class="disc"></i><b>${esc(p.name)}</b><span class="sums">${M.spent[p.id] ? both("today:" + p.id) : ""}<span class="small">${[M.spent[p.id] && "today", n && !M.off && n + " at work"].filter(Boolean).join(" · ")}</span></span></button><ul class="kids roots">${branch("p:" + p.id, l)}</ul></section>`).join("");
  const earlier = still.length
    ? fold("earlier", "more", `<span>Earlier, last 8 days</span><span class="small">${plural(still.length, "project")}</span>`, `<div class="trees">${still.map(({ p, l }) => `<details class="fold proj" data-k="q:${esc(p.id)}" ${H(p.id)}><summary data-f="q:${esc(p.id)}"><i class="disc"></i><span class="fname">${esc(p.name)}</span>${bunch(l)}${M.spent[p.id] ? `<span class="wk">${both("week:" + p.id, "small up")}<span class="small">7 days</span></span>` : ""}</summary><ul class="kids roots">${few([...l].sort((x, y) => count(y.last) - count(x.last)))}</ul></details>`).join("")}</div>`)
    : "";
  const hint = !M.pins.length && M.projects.length ? `<p class="small hint">Tap a project’s name to pin it here.</p>` : "";
  return `${head}<div class="trees liveb${M.off ? " off" : ""}">${trees}</div>${hint}${earlier}`;
}
const chart = () =>
  Array.from({ length: 15 }, (_, j) => {
    let y = 100;
    return M.bands
      .map((c) => {
        const h = (c.min[j] / M.lmax) * 100;
        y -= h;
        return h > 0.2 ? `<rect data-h="${M.P(c.p).hue}" x="${j * 10 + 0.8}" y="${(y + 0.5).toFixed(2)}" width="8.4" height="${Math.max(h - 0.9, 0.5).toFixed(2)}"/>` : "";
      })
      .join("");
  }).join("");
export const chartPaths = chart;
function hero() {
  const col = Array.from({ length: 15 }, (_, j) => M.total(j));
  return `<div class="hero liveb${M.off ? " off" : ""}"><p class="hnum num">${lv("tnow", "lnum")}</p><p class="dim">tokens a minute${M.off ? "" : " now"}</p>
    ${DOL ? `<button class="usd" data-sheet="money" data-f="money">${lv("usd:tnow", "num")} a minute <u>at API prices</u></button>` : ""}${stat()}
    <div class="chartb" role="img" aria-label="Tokens a minute over 15 minutes, by project: lowest ${tk(Math.min(...col))}, highest ${tk(Math.max(...col))}, latest ${tk(col[14])}.">
      <span class="chart"><span class="gl t">${lv("axt", "small num")}</span><span class="gl m">${lv("axm", "small num")}</span><svg id="lchart" viewBox="0 0 150 100" preserveAspectRatio="none" aria-hidden="true">${chart()}</svg></span>
      <span class="xax small"><span>15 min ago</span>${lv("xnow")}</span></div></div>`;
}
/** Each thing a first-time person can meet, in its own words. */
function firstUse() {
  const ids = M.tools.filter((t) => t.found).map((t) => TOOLS[t.id]?.[0] ?? t.id);
  if (M.haveBoard && M.tools.length && !ids.length) return ["No coding agent found on this computer.", "Desk reads what Claude Code, Codex and Antigravity leave on it. Start one of them, then come back. Run agent-desk status to see what was looked for."];
  if (M.none) return ["Your computer has not sent anything yet.", M.plain ? "Give it a moment. If it stays empty, run agent-desk status in a terminal." : "Is it on and awake? Run agent-desk status on it to see why."];
  if (!M.nodes.size && !M.events.length) return ["Nothing has run in the last 8 days.", `Start a chat in ${ids.length ? ids.join(", ").replace(/, ([^,]*)$/, " or $1") : "your coding agent"} and it shows up here within seconds.`];
  return null;
}
const sayFirst = ([a, b]) => `<div class="first"><h1>${esc(a)}</h1><p class="dim">${esc(b)}</p></div>`;
function nowView() {
  const first = firstUse();
  if (first && (M.none || !M.nodes.size)) return sayFirst(first);
  return `<h1 class="vh">Desk</h1><div class="cols"><div>${hero()}${waitsHTML()}${pinnedHTML()}</div><div>${nowTree()}</div></div>`;
}

// ---- Days
function dailyChart() {
  const y = M.td[13],
    got = Object.keys(TOOLS).filter((t) => M.td.some((x) => x[t][0] !== null));
  const bars = M.td.map((x, j) => {
    let yy = 100;
    return x.gap ? `<rect class="gap" x="${j * 10 + 0.8}" y="0" width="8.4" height="100"/>` : Object.keys(TOOLS).map((key) => {
      const h = (count(x[key][0]) / M.dmax) * 100;
      yy -= h;
      return h > 0.2 ? `<rect class="${key}" x="${j * 10 + 0.8}" y="${(yy + 0.5).toFixed(2)}" width="8.4" height="${Math.max(h - 0.9, 0.5).toFixed(2)}"/>` : "";
    }).join("");
  });
  const gaps = M.td.filter((x) => x.gap);
  if (!M.td.some((x) => !x.gap)) return `<h2 class="h6 nb">Tokens per day</h2><p class="dim empty">No numbers for the last 14 days.</p>`;
  return `<h2 class="h6 nb">Tokens per day</h2>
    <div class="chartb" role="img" aria-label="Tokens per day, ${dateWords(M.td[0].d)} to ${dateWords(y.d)}. Highest ${tk(Math.max(...M.td.map((x) => x.all[0])))}. ${dayWord(y.d)}: ${y.gap ? "no numbers" : tk(y.all[0])}.">
      <span class="chart"><span class="gl t"><span class="small num">${ax(M.dmax)}</span></span><span class="gl m"><span class="small num">${ax(M.dmax / 2)}</span></span><svg class="daily" viewBox="0 0 140 100" preserveAspectRatio="none" aria-hidden="true">${bars.join("")}</svg></span>
      <span class="xax d14 small num">${M.td.map((x) => `<span>${dt(x.d).getUTCDate()}</span>`).join("")}</span></div>
    <p class="small note tools">${got.map((t) => `<span><i class="sw ${t}"></i>${TOOLS[t][0]}</span>`).join("")}</p>
    <p class="small note">${y.gap ? "" : `${dateWords(y.d)}: ${plain(y.all)}. `}${gaps.length ? `${plural(gaps.length, "day")} with no numbers: ${gaps.map((x) => dateWords(x.d).slice(4)).join(", ")}. ` : ""}${y.d < M.today ? "Today is not counted yet." : ""}</p>`;
}
function chips(ui) {
  const ps = M.pins.filter((x) => x.k === "project" && shown(x.id)).map((x) => M.P(x.id));
  if (!ps.length) return "";
  const chip = (id, name, h) => `<button data-chip="${esc(id)}" data-f="chip:${esc(id)}" aria-pressed="${ui.chip === id}" ${h === undefined ? "" : `data-h="${h}"`}>${h === undefined ? "" : '<i class="dot"></i>'}${esc(name)}</button>`;
  return `<div class="chips" role="group" aria-label="Show">${chip("", "All")}${ps.map((p) => chip(p.id, p.name, p.hue)).join("")}</div>`;
}
function daySection(day, ui) {
  const evs = M.events.filter((e) => e.day === day && shown(e.p) && (!ui.chip || e.p === ui.chip)),
    big = evs.filter((e) => e.big),
    rest = evs.filter((e) => !e.big),
    show = big.slice(0, 4),
    hid = [...big.slice(4), ...rest];
  const words = [[big.length - show.length, "finished", "finished"], [heads(rest.filter((e) => e.tool)), "chat", "chats"], [rest.filter((e) => !e.tool).length, "code save", "code saves"]]
    .filter((x) => x[0])
    .map(([c, one, many], i) => `${c} ${i || !show.length ? "" : "more "}${c === 1 ? one : many}`)
    .join(", ");
  const dots = [...new Set(hid.map((e) => M.P(e.p).hue))].slice(0, 6).map((h) => `<i data-h="${h}"></i>`);
  return `<section class="d" id="d-${day}"><div class="dh"><h2>${dayWord(day)}</h2>${day >= shift(M.today, -1) ? `<span class="dim">${dateWords(day)}</span>` : ""}<span class="dim cnt">${big.length ? big.length + " finished" : ""}</span></div>
    ${evs.length ? `<ul class="lines">${show.map((e) => lineHTML(e)).join("")}</ul>` : `<p class="small empty">Nothing recorded.</p>`}
    ${hid.length ? fold("rest:" + day, "rest", `<span>${words}</span><span class="dots" aria-hidden="true">${dots.join("")}</span>`, `<ul class="lines">${hid.map((e) => lineHTML(e)).join("")}</ul>`) : ""}</section>`;
}
function daysView(ui) {
  const any = M.events.some((e) => M.days.includes(e.day) && shown(e.p));
  return `<div class="cols"><div>${pinnedHTML(true)}${dailyChart()}</div><div>${chips(ui)}${any ? M.days.map((d) => daySection(d, ui)).join("") : `<section class="d"><div class="dh"><h2>Earlier</h2></div><p class="dim empty">Nothing recorded in the last 8 days.</p></section>`}</div></div>`;
}

// ---- the home screen on iPhone and iPad: its app does not get this browser's storage, so the link goes there by hand. The key is never put in a cookie.
const copyNote = (ui) => (ui.copy === "ok" ? `<p class="small" role="status">Link copied. Now tap Share, then Add to Home Screen.</p>` : ui.copy === "fail" ? `<p class="small" role="status">Your phone did not allow copying. Press and hold the link below, tap Select All, then Copy.</p><input class="lk" readonly value="${esc(ui.link)}" aria-label="Your link">` : "");
const homeSteps = (ui) => `<ol class="steps small"><li>Tap Copy link.</li><li>Tap Share, then Add to Home Screen.</li><li>Open Desk from the home screen and tap Paste.</li></ol><button class="btn" data-do="copylink" data-f="copylink">${ui.copy === "ok" ? "Copied" : "Copy link"}</button>${copyNote(ui)}`;
const X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const tip = (ui) => (ui.tab && !ui.nohint && !M.plain ? `<aside class="tip" aria-label="Home screen"><div class="tip-h"><b>Put it on your home screen</b><button class="x" data-do="hidetip" data-f="hidetip" aria-label="Close this tip for good">${X}</button></div>${homeSteps(ui)}</aside>` : "");

// ---- the sheets
const sumTable = (rows) => `<table class="split sheet"><thead><tr><th></th><th>Tokens</th>${DOL ? "<th>API price</th>" : ""}</tr></thead><tbody>${rows.map(([w, f]) => `<tr><th>${w}</th><td>${tk(count(f[0]))}</td>${DOL ? `<td>${eq(f)}</td>` : ""}</tr>`).join("")}</tbody></table>`;
const whole = (s) => [s.all?.[0] ?? null, s.all?.[1] ?? null, s.all?.[2] || list(s.models).some((m) => m[3] || hole(m.slice(1, 3)))];
const sheetBody = {
  // one project: its numbers, what to do with it, then what it finished, newest day first
  project(id) {
    const p = M.P(id),
      pin = pinned("project", id),
      i = M.pins.indexOf(pin),
      s = M.spent[id],
      at = `data-k="project" data-id="${esc(id)}"`,
      renaming = M.ui.renaming === id;
    const days = M.days.map((day) => {
      const evs = M.events.filter((e) => e.p === id && e.day === day);
      return evs.length ? `<h3 class="day">${dayWord(day)}</h3><ul class="lines">${evs.map((e) => lineHTML(e, { project: false })).join("")}</ul>` : "";
    });
    const g = groups().find((x) => x.p.id === id),
      tree = pin && pin.size === "small" && g && g.on ? `<section class="proj" data-p="${esc(id)}"><p class="phead"><i class="disc"></i><b>${M.off ? "Last known" : "At work now"}</b></p><ul class="kids roots">${branch("p:" + id, g.l)}</ul></section>` : ""; // a small card holds no tree: it is here
    return `<div ${H(id)}><p class="pname"><i class="dot"></i>${esc(p.name)}</p>
      ${s ? sumTable([["Today", s.today || [null, null]], ["7 days", s.week || [null, null]], [`All, since ${dateWords(s.since).slice(4)}`, whole(s)]]) : ""}
      <div class="acts">${act(pin ? "unpin" : "pin", `${at} data-f="pin:${esc(id)}"`)}${pin ? "Unpin" : "Pin"}</button>
      ${pin ? `${act("size", at)}${pin.size === "big" ? "Make small" : "Make big"}</button>${i > 0 ? `${act("up", at)}Move up</button>` : ""}${i < M.pins.length - 1 ? `${act("down", at)}Move down</button>` : ""}` : ""}
      ${act("renaming", `${at} aria-expanded="${renaming}"`)}Rename</button>${act("hide", at)}Hide</button></div>
      ${renaming ? `<form class="rename" data-rename="${esc(id)}"><label class="small" for="rn">New name</label><input id="rn" name="n" value="${esc(p.name)}" maxlength="80" autocomplete="off" enterkeyhint="done"><button class="btn primary">Save</button></form>` : ""}
      ${tree}${days.join("") || `<p class="dim empty">Nothing finished in these 8 days.</p>`}</div>`;
  },
  // one chat: the same as when its row is opened in the tree
  chat(id) {
    const n = M.nodes.get(id);
    const q = !n && M.idle.get(id),
      unpin = `<div class="acts">${act("unpin", `data-k="chat" data-id="${esc(id)}" data-f="pin:${esc(id)}"`)}Unpin</button></div>`;
    if (q) return `<div ${H(q.p)}>${pnb(q.p)}<h3>${esc(q.t)}</h3><p class="dim">Not at work. ${ranWhen(q)}.</p>${q.tok === null ? "" : `<p>${plain([q.tok, q.usd, q.part])}</p>`}${unpin}</div>`;
    if (!n) return `<h3>${esc(pinned("chat", id)?.name || "This chat")}</h3><p class="dim">It has not worked in the last 8 days.</p>${unpin}`;
    return `<div class="liveb${M.off ? " off" : ""}" ${H(n.p)}>${pnb(n.p)}<h3>${esc(n.t)}</h3><p class="dim">${M.off ? `Last heard from at ${M.hhmm(M.at)}` : n.run ? "Working" : "Ended"}</p><div class="ninfo flat">${nodeInfo(n)}</div></div>`;
  },
  // what a dollar means here, and every project side by side
  money() {
    const rows = M.projects.filter((p) => M.spent[p.id] && !p.hide).sort((x, y) => count(M.spent[y.id].all?.[0]) - count(M.spent[x.id].all?.[0])),
      cell = (f) => `<td>${plain(f || [0, 0], "up")}</td>`;
    return `<h3>What the numbers mean</h3>
      <p>AI models are paid by the token, a piece of a word. The dollars after ≈ say what these tokens would cost with an API key, at the list prices of the makers${M.priced ? ` from ${dateWords(M.priced).slice(4)}` : ""}. If you pay a subscription, this is an estimate and not a bill.</p>
      <p class="small">Most tokens are text an agent reads again at every step. That costs about 100 times less than what it writes, so tokens and dollars don’t go up together. “No price” means that Desk doesn’t know what that model costs. ≥ means at least: some of the tokens are from a model with no known price, so they are left out and the real figure is higher. “&lt; $0.01” is under one cent, and “&gt; $0” is that with part of the tokens unpriced.</p>
      ${rows.length ? `<table class="split sheet"><thead><tr><th></th><th>Today</th><th>7 days</th><th>All</th></tr></thead><tbody>${rows.map((p) => `<tr ${H(p.id)}><th><i class="dot"></i>${esc(p.name)}</th>${cell(M.spent[p.id].today)}${cell(M.spent[p.id].week)}${cell(whole(M.spent[p.id]))}</tr>`).join("")}</tbody></table>` : ""}`;
  },
  settings() {
    const ui = M.ui,
      pr = M.prefs,
      hidden = M.projects.filter((p) => p.hide),
      seg = (k, v, w) => `<button data-do="${k}" data-v="${v}" aria-pressed="${String(pr[k]) === String(v)}">${w}</button>`;
    const found = M.tools.length ? M.tools.map((t) => `<li><span>${mono(t.id)} ${esc(TOOLS[t.id]?.[0] ?? t.id)}</span><span class="small">${t.found ? "found" : t.error ? esc(t.error) : "not found"}</span></li>`).join("") : `<li><span class="dim">No report yet.</span></li>`;
    const phone = M.plain
      ? M.phone
        ? `<p>Your phone page is <b class="nw">${esc(M.phone)}</b>. To open it on a new phone, run <code>agent-desk phone</code> on this computer and scan the code it shows.</p>`
        : `<p>To see this on your phone away from home, run <code>agent-desk phone</code> in a terminal. It sets up a free page on your own Cloudflare account and shows a code to scan.</p>`
      : `${ui.tab ? `<p>A home-screen app on iPhone and iPad keeps its own storage, so it needs your link once more.</p>${homeSteps(ui)}` : `<p>${ui.app ? "You are using Desk from the home screen." : "This device keeps your key, so you can add this page to your home screen from the browser’s menu and it stays paired."}</p>`}
        <p class="small">The key stays on this device and is never sent to your Worker. The page itself is delivered by your own Worker at Cloudflare; the locking protects the stored copy of your data.</p>`;
    return `<h3>Settings</h3>
      <h4>Opens on</h4><div class="seg2" role="group" aria-label="Opens on">${seg("open", "now", "Now")}${seg("open", "days", "Days")}</div>
      <h4>Dollars after tokens</h4><div class="seg2" role="group" aria-label="Dollars after tokens">${seg("dollars", "true", "Show")}${seg("dollars", "false", "Hide")}</div>
      <h4>Hidden projects</h4>${hidden.length ? `<ul class="plain">${hidden.map((p) => `<li ${H(p.id)}><span><i class="dot"></i>${esc(p.name)}</span><button class="btn ghost" data-do="show" data-id="${esc(p.id)}">Show</button></li>`).join("")}</ul>` : `<p class="small">None.</p>`}
      <h4>Tools found</h4><ul class="plain">${found}</ul>
      <h4>${M.plain ? "On your phone" : "On the home screen"}</h4>${phone}`;
  },
};
export const sheetHTML = (s) => (Object.hasOwn(sheetBody, s.kind) ? sheetBody[s.kind](s.id) : "") + `<button class="btn" data-close data-f="close">Close</button>`;
export const mainHTML = (ui) => `<div class="top">${topBar(ui)}</div>${banner(ui)}${tip(ui)}<div class="v v-${ui.view}">${ui.view === "days" ? `<h1 class="vh">Desk</h1>` + daysView(ui) : nowView()}</div>`;
