// Made-up data for `agent-desk demo` and the page tests: a friendly invented life of kites, a lighthouse, a garden shed and a small shop.
// demo(now, kind) is the answer of /api/all. Kinds: full, empty, one, crowd, quiet, long, notools.
const MIN = 60e3;
const DAY = 864e5;
const OPUS = "claude-opus-5-6";
const GPT = "gpt-6.3-astra";
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const noise = (s, i) => {
  let h = 2166136261;
  for (const c of `${s}:${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
};
const PROJECTS = [
  { id: "kites", name: "Kite lab", hue: 3 },
  { id: "lighthouse", name: "Lighthouse", hue: 5 },
  { id: "shed", name: "Garden shed", hue: 6 },
  { id: "shop", name: "Corner shop", hue: 2 },
  { id: "one-offs", name: "One-offs", hue: 0 },
];
const price = (tok, model) => +(tok * (/^gpt/.test(model) ? 0.52e-6 : 0.73e-6)).toFixed(4);
const prefs = (pins = []) => ({ v: 1, at: 0, open: "now", dollars: true, pins, projects: {}, chats: {} });
const TOOLS = ["claude", "codex", "antigravity"].map((id) => ({ id, found: true, error: null }));

function build(now, kind) {
  const ago = (min) => now - min * MIN;
  const rate = (id, per) => Array.from({ length: 15 }, (_, i) => Math.round(per * (0.35 + 1.3 * noise(id, i)) * 1e3));
  // a helper: what an agent started for one chat
  const helper = (id, up, t, over = {}) => {
    const tok = over.tok ?? 400e3 + Math.round(noise(id, 1) * 900e3);
    const model = over.model ?? OPUS;
    return { id, up, t, sort: over.sort ?? "Explore", k: over.k ?? "agent", model, state: over.state ?? "working", start: ago(over.since ?? 20), last: ago(over.state === "done" ? 8 : 0.4), tok, usd: price(tok, model), use: [], ...over.more };
  };
  const chat = (id, p, t, o = {}) => {
    const helpers = o.helpers ?? [];
    const own = o.tok ?? 900e3;
    const tok = own + helpers.reduce((s, h) => s + h.tok, 0);
    const model = o.model ?? OPUS;
    const run = o.run ?? true;
    const per = run ? o.per ?? 20 : 0;
    const min = rate(id, per);
    return {
      id, p, t, tool: o.tool ?? "claude", link: o.tool && o.tool !== "claude" ? null : "https://claude.ai/code/demo",
      up: o.up ?? null, run, start: ago(o.since ?? 70), ran: run ? (o.since ?? 70) * 60 : 0, last: ago(run ? 0.3 : o.ended ?? 30),
      steps: o.steps ?? null, help: helpers.length, tok, usd: price(own, model) + helpers.reduce((s, h) => s + h.usd, 0),
      own: [own, price(own, model)], use: [Math.round(own * 0.002), Math.round(own * 0.05), Math.round(own * 0.93), Math.round(own * 0.018), 0.01, 0.2, 0.4, 0.1],
      min, minusd: min.map((v) => price(v, model)), model, helpers,
    };
  };
  const ev = (id, p, daysBack, hour, k, t, o = {}) => {
    const at = Date.parse(iso(now - daysBack * DAY) + "T00:00:00Z") + hour * 36e5;
    const tok = o.tok === undefined ? 600e3 + Math.round(noise(id, 2) * 3e6) : o.tok;
    return { id, p, at: Math.min(at, now - 5 * MIN), day: iso(Math.min(at, now - 5 * MIN)), k, t, line: o.line ?? null, tool: o.tool === undefined ? "claude" : o.tool, link: o.link ?? null, n: o.n ?? null, up: o.up ?? null, tok, usd: tok ? price(tok, OPUS) : null };
  };
  const days = Array.from({ length: 14 }, (_, i) => iso(now - (13 - i) * DAY));
  const tokens = days.flatMap((d, i) => ["claude", "codex", "antigravity"].map((tool, j) => {
    const tok = Math.round((j === 0 ? 40e6 : j === 1 ? 22e6 : 6e6) * (0.3 + noise(tool + d, i) * 1.4) * (i === 13 ? 0.45 : 1));
    return [d, tool, tok, price(tok, tool === "codex" ? GPT : OPUS)];
  }));
  const spentFor = (id, today, week) => {
    const all = week * 2.4;
    const m = (f, model) => [model, Math.round(all * f), price(all * f, model)];
    return [id, { since: iso(now - 70 * DAY), today: [today, price(today, OPUS)], week: [week, price(week, OPUS)], all: [Math.round(all), price(all, OPUS)], models: [m(0.62, OPUS), m(0.38, GPT)] }];
  };
  const link = "https://claude.ai/code/demo";

  const base = { now, tz: "UTC", plain: true, phone: null, prefs: prefs() };
  const empty = (tools) => ({ ...base, live: { v: 1, at: now, seen: true, chats: [], jobs: [], spent: {} }, board: { v: 1, at: now, tz: "UTC", projects: [], events: [], asks: [], tokens: [], priced: iso(now - 20 * DAY), tools } });
  if (kind === "empty") return empty(TOOLS);
  if (kind === "notools") return empty(TOOLS.map((t) => ({ ...t, found: false })));

  let chats = [], jobs = [], events = [], asks = [], spent = {}, projects = PROJECTS, pins = [];
  const quietEvents = () => [
    ev("q1", "shop", 0, 8, "done", "Write the price cards for the shop window", { line: "Twelve cards, one per kind of string, with a small kite drawn on each.", link }),
    ev("q2", "kites", 1, 15, "done", "Compare three tail ribbons", { line: "The red satin ribbon flies straighter and costs the least.", link }),
    ev("q3", "lighthouse", 1, 11, "work", "Find a free font for the poster", { tool: "codex", up: null }),
    ev("q4", "shed", 2, 14, "done", "Draw the shelf plan", { line: "Four shelves, the top one hinged so the paint tins stay dry.", link }),
    ev("q5", "kites", 2, 9, "work", "Which wind is too strong for the big kite?", { tool: "codex" }),
    ev("q6", "kites", 3, 16, "done", "Fix the kite reel that sticks", { tool: null, n: 3, line: "Three small changes saved." }),
    ev("q7", "one-offs", 4, 10, "work", "What is a good glue for wet cloth?", { tool: "antigravity" }),
    ev("q8", "shop", 5, 13, "done", "List what the shop needs before the spring fair", { line: "Nine things, the first is more string.", link }),
    ev("q9", "lighthouse", 6, 17, "done", "Plan the poster print run", { line: "Fifty on thin paper, ten on thick.", link }),
  ];
  if (kind === "quiet") {
    events = quietEvents();
    spent = Object.fromEntries([spentFor("kites", 0, 31e6), spentFor("shop", 0, 12e6), spentFor("shed", 0, 9e6)]);
  } else if (kind === "one") {
    chats = [chat("solo", "kites", "Sew the tail of the big kite", { steps: [2, 5, "Cut the ribbon"], since: 25 })];
    spent = Object.fromEntries([spentFor("kites", 2.4e6, 2.4e6)]);
    projects = PROJECTS.slice(0, 1);
  } else if (kind === "crowd") {
    const pj = ["kites", "lighthouse", "shed", "shop"];
    const names = ["Sew the tail", "Test the line", "Print the poster", "Paint the sign", "Plan the shelves", "Sort the seeds", "Price the string", "Draw the map", "Mend the reel"];
    chats = names.map((n, i) => {
      const id = "c" + i;
      return chat(id, pj[i % 4], `${n} (${i + 1})`, { tool: ["claude", "codex", "antigravity"][i % 3], since: 20 + i * 9, steps: i % 2 ? [i % 4, 5, "Step " + i] : null, per: 10 + i * 3, helpers: Array.from({ length: 2 }, (_, h) => helper(`${id}h${h}`, id, `Look into part ${h + 1}`, { since: 6 + h })) });
    });
    jobs = Array.from({ length: 3 }, (_, i) => ({ ...chat(`j${i}`, pj[i], `Nightly check ${i + 1}`, { tool: "codex", up: "c" + i, model: GPT, since: 90 }), job: true, steps: null }));
    events = quietEvents();
    asks = [{ id: "a1", p: "kites", at: ago(40), t: "Sew the tail (1)", q: "Should the tail be two metres or three?", tool: "claude", link }];
    spent = Object.fromEntries(pj.map((p, i) => spentFor(p, (5 + i) * 1e6, (40 + i * 7) * 1e6)));
  } else {
    // full, and long: six projects' worth of work in one afternoon
    const bump = (id, up, t, o) => helper(id, up, t, o);
    const kite1 = chat("kite1", "kites", "Sew the tail of the big kite", { steps: [3, 5, "Cut the ribbon"], since: 76, per: 24, tok: 12e6, helpers: [bump("kh1", "kite1", "Find the best ribbon shop", { since: 14 }), bump("kh2", "kite1", "Measure the old tail", { since: 30 }), bump("kh3", "kite1", "Check three ribbon prices", { since: 8 }), bump("kh4", "kite1", "Read the sewing guide", { state: "done", since: 50 }), bump("kh5", "kite1", "Find a knot that holds", { state: "done", since: 60 })] });
    const kite2 = chat("kite2", "kites", "Test the new kite line in wind", { steps: [1, 4, "Pick a windy hill"], since: 41, per: 13, helpers: [bump("kh6", "kite2", "Forecast for Saturday", { state: "quiet", since: 20 })] });
    const kite3 = chat("kite3", "kites", "Chart the best kite days this month", { tool: "codex", model: GPT, since: 33, per: 9, up: "kite1" });
    const light1 = chat("light1", "lighthouse", "Print the lighthouse poster", { steps: [1, 4, "Choose the paper"], since: 41, per: 36, tok: 2.3e6, helpers: [bump("lh1", "light1", "Compare three printers", { model: GPT, since: 12 }), bump("lh2", "light1", "Check the paper sizes", { model: GPT, since: 10 })] });
    const shed1 = chat("shed1", "shed", "Plan the shelves for the garden shed", { tool: "codex", model: GPT, since: 18, per: 28, steps: [2, 3, "Mark the drill holes"] });
    const ag1 = chat("ag1", "one-offs", "Sort the seed packets by month", { tool: "antigravity", model: "gemini-3-pro", since: 12, per: 6 });
    const shop1 = chat("shop1", "shop", "Write the price cards for the shop window", { run: false, ended: 47, since: 95, tok: 1.1e6 });
    const old1 = chat("one1", "one-offs", "What is a good glue for wet cloth?", { run: false, ended: 130, since: 150, tok: 800e3, tool: "codex", model: GPT });
    chats = [kite1, kite2, kite3, light1, shed1, ag1, shop1, old1];
    jobs = [{ ...chat("job1", "shop", "Nightly check of the stock list", { tool: "codex", model: GPT, since: 120, per: 4, up: null }), job: true, steps: null }];
    events = quietEvents();
    asks = [
      { id: "a1", p: "kites", at: ago(52), t: "Sew the tail of the big kite", q: "Should the tail be two metres or three? Three looks better, two is easier to carry.", tool: "claude", link },
      { id: "a2", p: "shed", at: ago(20), t: "Plan the shelves for the garden shed", q: "Do you want the shelves in pine or in painted plywood?", tool: "codex", link: null },
    ];
    spent = Object.fromEntries([spentFor("kites", 129e6, 740e6), spentFor("lighthouse", 76e6, 430e6), spentFor("shed", 54e6, 300e6), spentFor("shop", 12e6, 90e6), spentFor("one-offs", 4e6, 40e6)]);
    pins = [
      { k: "project", id: "kites", size: "big", name: "Kite lab", hue: 3 },
      { k: "chat", id: "light1", size: "big", name: "Print the lighthouse poster", hue: 5 },
      { k: "project", id: "shop", size: "small", name: "Corner shop", hue: 2 },
      { k: "project", id: "shed", size: "small", name: "Garden shed", hue: 6 },
    ];
    if (kind === "long") {
      const long = (s) => `${s} for the very long afternoon when nothing fits on one line and the words keep going well past the edge of any phone screen`;
      projects = PROJECTS.map((p) => ({ ...p, name: p.id === "one-offs" ? p.name : long(p.name) }));
      for (const c of [...chats, ...jobs, ...events, ...asks]) c.t = long(c.t);
      for (const c of events) c.line = long("One long sentence about what was done");
      for (const a of asks) a.q = long("A question that goes on and on");
      pins = pins.map((p) => ({ ...p, name: long(p.name) }));
    }
  }
  const last = (id) => events.filter((e) => e.p === id).map((e) => e.day).sort().at(-1) ?? iso(now - 3 * DAY);
  return {
    ...base,
    prefs: prefs(pins),
    live: { v: 1, at: now - 4e3, seen: true, chats, jobs, spent },
    board: { v: 1, at: now - 4e3, tz: "UTC", projects: projects.map((p) => ({ ...p, last: last(p.id) })), events, asks, tokens, priced: iso(now - 20 * DAY), tools: TOOLS },
  };
}

export function demo(now = Date.now(), kind = "full") {
  return build(now, kind);
}
