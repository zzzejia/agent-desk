import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { collect, day } from "../src/collect.js";
import { sha } from "../src/projects.js";

// Everything here is made up, in temporary folders.
const MIN = 60000;
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const made = [];
const house = () => made[made.push(mkdtempSync(join(tmpdir(), "ad-collect-"))) - 1];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const put = (path, text, quiet = true) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (quiet) utimesSync(path, new Date(NOW - 3 * 3600000), new Date(NOW - 3 * 3600000));
};
const age = (path, ms) => utimesSync(path, new Date(NOW - ms), new Date(NOW - ms));
const jl = (lines) => lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
const user = (at, text, o = {}) => ({ type: "user", isSidechain: false, timestamp: iso(at), cwd: o.cwd ?? "/nowhere", entrypoint: o.entry ?? "cli", message: { role: "user", content: text } });
const reply = (at, id, o = {}) => ({
  type: "assistant", isSidechain: false, timestamp: iso(at), cwd: o.cwd ?? "/nowhere", entrypoint: "cli",
  message: { id: "msg_" + id, role: "assistant", model: o.model ?? "claude-sonnet-5-5", stop_reason: o.stop ?? "end_turn", content: [{ type: "text", text: o.text ?? "Done." }],
    usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 500, ...o.usage } },
});
const chat = (h, id, lines, o = {}) => put(join(h, ".claude/projects", o.folder ?? "-x", id + ".jsonl"), jl(lines), o.quiet ?? true);
const state = () => ({});
const run = (h, o = {}) => collect({ home: h, now: NOW, state: o.state ?? state(), prefs: o.prefs ?? {} });
const byTitle = (r, t) => r.live.chats.concat(r.live.jobs).find((c) => c.t === t);
const id = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

const ev = (r, chat) => r.board.events.find((e) => e.id === sha(chat));
const repo = (h, name) => {
  mkdirSync(join(h, "code", name, ".git"), { recursive: true });
  return join(h, "code", name);
};

test("a chat, its helper and its numbers: tokens lead, dollars follow, own holds no helpers, no price is not zero", async () => {
  const h = house();
  const code = repo(h, "app");
  chat(h, id(1), [user(NOW - 30 * MIN, "Build the page", { cwd: code }), reply(NOW - 10 * MIN, "a", { cwd: code }), reply(NOW - 2 * MIN, "b", { cwd: code, model: "some-new-model" })]);
  const sub = join(h, ".claude/projects/-x", id(1), "subagents");
  put(join(sub, "agent-H1.jsonl"), jl([reply(NOW - 5 * MIN, "h1", { cwd: code, usage: { input_tokens: 4000, output_tokens: 0 } })]));
  put(join(sub, "agent-H1.meta.json"), JSON.stringify({ agentType: "Explore", description: "Look" }));
  const r = await run(h);
  const c = byTitle(r, "Build the page");
  assert.deepEqual([r.live.v, r.live.seen, c.tool, c.id], [1, true, "claude", sha(id(1))]);
  assert.deepEqual(c.own, [3000, 0.007, 1]); // the reply on a model without a price adds tokens and no dollars, and the 1 says so
  assert.deepEqual([c.tok, c.usd, c.part, c.help], [7000, 0.015, 1, 1]);
  assert.deepEqual(c.use, [6000, 0, 0, 1000, 0.01, 0, 0, 0.005]);
  assert.deepEqual([c.helpers[0].id, c.helpers[0].t, c.helpers[0].tok, c.helpers[0].up], [sha(id(1) + "H1"), "Look", 4000, null]);
  assert.deepEqual(c.min.map((x, i) => [i, x]).filter(([, x]) => x), [[4, 1500], [9, 4000], [12, 1500]]);
  assert.equal(c.minusd[4], 0.007);
  assert.equal(c.minpart.some(Boolean), false); // each minute holds only priced or only unpriced work here
  assert.equal(c.helpers[0].part, undefined);
  assert.equal(c.minusd[12], 0); // a reading of zero dollars: it is unpriced, and the page shows the tokens
  assert.equal(r.board.tools.find((t) => t.id === "claude").found, true);
  assert.equal(r.board.priced, "2026-12-23");
  assert.deepEqual(r.board.tokens, [[day(NOW), "claude", 7000, 0.02, 1]]); // a day's dollars, rounded to cents; 1: some tokens have no price
});

test("a model nobody priced: tokens only, dollars and kinds are null", async () => {
  const h = house();
  chat(h, id(2), [user(NOW - 30 * MIN, "Mystery"), reply(NOW - 10 * MIN, "a", { model: "some-new-model" })]);
  const c = byTitle(await run(h), "Mystery");
  assert.deepEqual([c.tok, c.usd, c.use, c.own, c.part], [1500, null, null, [1500, null], undefined]);
});

test("which project: the person's move, the app's section, who started it, the repository or folder, One-offs", async () => {
  const h = house();
  const app = repo(h, "app");
  mkdirSync(join(h, "code/other"), { recursive: true });
  const A = (n) => id(100 + n);
  const mk = (n, cwd, extra = []) => chat(h, A(n), [...extra, user(NOW - 60 * MIN + n, "chat " + n, { cwd }), reply(NOW - 50 * MIN + n, "r" + n, { cwd })]);
  mk(1, app);
  mk(2, join(app, ".claude/worktrees/gone"));
  mk(3, h);
  mk(4, "/tmp/scratch");
  mk(5, app);
  mk(6, join(h, "code/other"), [{ type: "derived-from", sessions: [{ id: A(3), via: "subprocess" }] }]);
  mk(7, h, [{ type: "derived-from", sessions: [{ id: A(1), via: "subprocess" }] }]);
  mk(8, app);
  const appDir = join(h, "Library/Application Support/Claude");
  put(join(appDir, "claude-code-sessions/a/b/local_5.json"), JSON.stringify({ sessionId: "local_5", cliSessionId: A(5), createdAt: NOW - 60 * MIN, lastActivityAt: NOW - 50 * MIN, title: "chat 5" }));
  put(join(appDir, "claude_desktop_config.json"), JSON.stringify({ preferences: { epitaxyPrefs: { "dframe-group-scopes": { s: { groups: [{ id: "g1", name: "Network" }], assignments: { "code:local_5": "g1" } } } } } }));
  const section = "s-" + sha("g1").slice(0, 10);
  const first = await run(h);
  const p = (n) => ev(first, A(n)).p;
  assert.equal(p(1), p(2)); // a worktree, even one that is gone, belongs to its repository
  assert.equal(p(3), "one-offs");
  assert.equal(p(4), "one-offs");
  assert.equal(p(5), section);
  assert.notEqual(p(6), "one-offs"); // its parent is in One-offs, so its own folder counts
  assert.equal(p(7), p(1)); // started by chat 1, in the home folder
  const name = (pid) => first.board.projects.find((x) => x.id === pid).name;
  assert.deepEqual([name(p(1)), name(p(5)), name(p(6)), name("one-offs")], ["App", "Network", "Other", "One-offs"]);
  assert.equal(first.board.projects.find((x) => x.id === "one-offs").hue, 0);
  // the person's own move beats the rest, and chats started by a moved chat follow it
  const moved = await run(h, { prefs: { chats: { [sha(A(1))]: { p: section } } } });
  assert.equal(ev(moved, A(1)).p, section);
  assert.equal(ev(moved, A(7)).p, section);
  assert.equal(ev(moved, A(2)).p, p(1)); // the others stay
  // a move to a project that does not exist is ignored
  assert.equal(ev(await run(h, { prefs: { chats: { [sha(A(1))]: { p: "f-nothing" } } } }), A(1)).p, p(1));
});

test("two chats naming each other as the one that started them: nothing loops, one of them is the parent", async () => {
  const h = house();
  chat(h, id(201), [{ type: "derived-from", sessions: [{ id: id(202), via: "subprocess" }] }, user(NOW - 20 * MIN, "one"), reply(NOW - 19 * MIN, "r1")]);
  chat(h, id(202), [{ type: "derived-from", sessions: [{ id: id(201), via: "subprocess" }] }, user(NOW - 10 * MIN, "two"), reply(NOW - 9 * MIN, "r2")]);
  const r = await run(h);
  assert.deepEqual([ev(r, id(201)).up, ev(r, id(202)).up], [null, sha(id(201))]);
});

test("a hue stays with its project, and a pinned project stays on the board when it has had no work for weeks", async () => {
  const h = house();
  const apps = ["a", "b", "c"].map((n) => repo(h, n));
  apps.forEach((cwd, i) => chat(h, id(300 + i), [user(NOW - 60 * MIN, "chat " + i, { cwd }), reply(NOW - 50 * MIN, "r" + i, { cwd })]));
  const st = state();
  const first = await run(h, { state: st });
  const hues = Object.fromEntries(first.board.projects.map((p) => [p.name, p.hue]));
  assert.deepEqual(Object.values(hues).sort(), [1, 2, 3]);
  const later = JSON.parse(JSON.stringify(st)); // the service saves and loads it
  const lateNow = NOW + 40 * DAY;
  const keep = first.board.projects.find((p) => p.name === "B").id;
  const open = await collect({ home: h, now: lateNow, state: later, prefs: { pins: [{ k: "project", id: keep, size: "big" }] } });
  assert.deepEqual(open.board.projects.map((p) => [p.name, p.hue, p.last]), [["B", hues.B, day(NOW - 50 * MIN)]]);
  assert.deepEqual(open.live.chats, []);
  const none = await collect({ home: h, now: lateNow, state: JSON.parse(JSON.stringify(st)), prefs: {} });
  assert.deepEqual(none.board.projects, []);
  const again = await collect({ home: h, now: NOW, state: JSON.parse(JSON.stringify(st)), prefs: {} });
  assert.deepEqual(Object.fromEntries(again.board.projects.map((p) => [p.name, p.hue])), hues);
});

test("the ledger keeps what was used: totals never shrink when an agent deletes its old files", async () => {
  const h = house();
  const code = repo(h, "app");
  chat(h, id(401), [user(NOW - 90 * MIN, "keep me", { cwd: code }), reply(NOW - 80 * MIN, "r1", { cwd: code }), reply(NOW - 70 * MIN, "r2", { cwd: code })]);
  const st = state();
  const first = await run(h, { state: st });
  const p = first.board.projects[0].id;
  assert.deepEqual([first.live.spent[p].today, first.live.spent[p].all], [[3000, 0.01], [3000, 0.01]]); // dollars in whole cents
  rmSync(join(h, ".claude/projects/-x", id(401) + ".jsonl"));
  const second = await run(h, { state: JSON.parse(JSON.stringify(st)) });
  assert.deepEqual(second.live.chats, []);
  assert.deepEqual(second.live.spent[p], first.live.spent[p]);
  assert.deepEqual(second.board.tokens, first.board.tokens);
  assert.deepEqual(first.live.spent[p].models, [["claude-sonnet-5-5", 3000, 0.01]]);
});

for (const [zone, at, today] of [["Asia/Kolkata", Date.UTC(2026, 11, 23, 18, 40), "2026-12-24"], ["America/Los_Angeles", Date.UTC(2026, 11, 24, 8, 10), "2026-12-24"]]) {
  test(`work across midnight in ${zone}: each request lands on the day it was made, there`, async () => {
    const was = process.env.TZ;
    process.env.TZ = zone;
    try {
      const h = house();
      // 20 minutes before and 1 minute before `at`, which is ten past midnight in this zone
      chat(h, id(501), [user(at - 30 * MIN, "late night"), reply(at - 20 * MIN, "a"), reply(at - 1 * MIN, "b")]);
      const r = await collect({ home: h, now: at, state: state(), prefs: {} });
      const yesterday = day(at - 20 * MIN);
      assert.equal(r.board.tz, new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone);
      assert.notEqual(yesterday, today);
      assert.deepEqual(r.board.tokens.map((t) => [t[0], t[2]]), [[yesterday, 1500], [today, 1500]]);
      const p = r.board.projects[0].id;
      assert.deepEqual([r.live.spent[p].today[0], r.live.spent[p].week[0]], [1500, 3000]);
      assert.equal(ev(r, id(501)).day, today);
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });
}

test("a reader that cannot read fails for its own tool only", { skip: process.getuid?.() === 0 }, async () => {
  const h = house();
  chat(h, id(601), [user(NOW - 20 * MIN, "claude chat"), reply(NOW - 19 * MIN, "a")]);
  const cid = "cccccccc-0000-4000-8000-000000000001";
  put(join(h, ".codex/sessions/2026/12/23/rollout-2026-12-23T10-00-00-" + cid + ".jsonl"), jl([{ timestamp: iso(NOW - 30 * MIN), type: "session_meta", payload: { id: cid, cwd: "/x", source: "vscode" } },
    { timestamp: iso(NOW - 29 * MIN), type: "event_msg", payload: { type: "task_started" } }, { timestamp: iso(NOW - 28 * MIN), type: "event_msg", payload: { type: "task_complete", last_agent_message: "ok" } }]));
  chmodSync(join(h, ".claude/projects"), 0);
  try {
    const r = await run(h);
    const tools = Object.fromEntries(r.board.tools.map((t) => [t.id, t]));
    assert.match(tools.claude.error, /Claude Code.*could not be read/);
    assert.deepEqual([tools.codex.found, tools.codex.error, tools.antigravity.found], [true, null, false]);
    assert.equal(r.live.chats.length, 1); // the Codex chat is there
    assert.equal(r.live.chats[0].tool, "codex");
  } finally {
    chmodSync(join(h, ".claude/projects"), 0o755);
  }
});

test("a person with only Codex, and a person with no agent at all", async () => {
  const h = house();
  const cid = "cccccccc-0000-4000-8000-000000000002";
  put(join(h, ".codex/sessions/2026/12/23/rollout-2026-12-23T10-00-00-" + cid + ".jsonl"), jl([{ timestamp: iso(NOW - 30 * MIN), type: "session_meta", payload: { id: cid, cwd: join(h, "code/x"), source: "vscode" } },
    { timestamp: iso(NOW - 29 * MIN), type: "turn_context", payload: { model: "gpt-6.2-sol" } },
    { timestamp: iso(NOW - 28 * MIN), type: "token_usage_record", payload: { response_id: "r", model: "gpt-6.2-sol", usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 100, total_tokens: 1100 } } }]));
  const r = await run(h);
  assert.deepEqual(r.board.tools.map((t) => [t.id, t.found]), [["claude", false], ["codex", true], ["antigravity", false]]);
  assert.deepEqual([r.live.chats[0].tool, r.live.chats[0].tok, r.live.chats[0].usd, r.live.chats[0].t], ["codex", 1100, 0.003, "New chat"]); // 1000 * 2 + 100 * 10 per million
  const empty = await run(house());
  assert.deepEqual([empty.live.chats, empty.live.jobs, empty.board.events, empty.board.projects.length, empty.board.tokens], [[], [], [], 0, []]);
  assert.equal(empty.board.tools.every((t) => !t.found && t.error === null), true);
});

test("helpers that ended stay 10 minutes in the tree; their tokens stay in the chat for good", async () => {
  const h = house();
  chat(h, id(701), [user(NOW - 60 * MIN, "boss"), reply(NOW - 1 * MIN, "r")], { quiet: false });
  age(join(h, ".claude/projects/-x", id(701) + ".jsonl"), 10000);
  const sub = join(h, ".claude/projects/-x", id(701), "subagents");
  const helper = (n, over, at) => {
    put(join(sub, `agent-${n}.jsonl`), jl([reply(at, "h" + n)]));
    put(join(sub, `agent-${n}.meta.json`), JSON.stringify({ description: "helper " + n, finished: over, parentAgentId: n === "C" ? "B" : undefined }));
  };
  helper("A", true, NOW - 5 * MIN); // just ended
  helper("B", true, NOW - 30 * MIN); // ended long ago: gone from the tree
  helper("C", true, NOW - 3 * MIN); // ended, its parent B is gone: it moves up to the chat
  const c = byTitle(await run(h), "boss");
  assert.deepEqual(c.helpers.map((x) => [x.t, x.state, x.up]), [["helper C", "done", null], ["helper A", "done", null]]);
  assert.equal(c.tok, 1500 * 4); // all four replies
  assert.equal(c.help, 3);
});

test("what runs in the background is a job, not a chat, and has no event of its own", async () => {
  const h = house();
  chat(h, id(801), [user(NOW - 4 * MIN, "nightly report", { entry: "sdk-cli" }), reply(NOW - 3 * MIN, "r")]);
  chat(h, id(802), [user(NOW - 4 * MIN, "window chat"), reply(NOW - 3 * MIN, "q")]);
  const r = await run(h);
  assert.deepEqual([r.live.jobs.map((c) => c.t), r.live.chats.map((c) => c.t)], [["nightly report"], ["window chat"]]);
  assert.deepEqual(r.board.events.map((e) => e.t), ["window chat"]);
});

test("asks: a chat that waits for an answer is on the board", async () => {
  const h = house();
  chat(h, id(901), [user(NOW - 20 * MIN, "x"), reply(NOW - 19 * MIN, "r", { text: "Done.\n\nShould I also fix the tests?" })]);
  const r = await run(h);
  assert.deepEqual(r.board.asks.map((a) => [a.id, a.t, a.q, a.at, a.tool]), [[sha(id(901)), "x", "Should I also fix the tests?", NOW - 19 * MIN, "claude"]]);
});

test("code saved: the commits of a project's repository by day, on the chat of that day or on a line of their own", async () => {
  const h = house();
  const code = repo(h, "saved");
  rmSync(join(code, ".git"), { recursive: true });
  const git = (when, ...args) => execFileSync("git", ["-C", code, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { env: { ...process.env, GIT_AUTHOR_DATE: iso(when), GIT_COMMITTER_DATE: iso(when) }, stdio: "ignore" });
  git(NOW, "init", "-q");
  execFileSync("git", ["-C", code, "config", "user.email", "t@example.com"]);
  git(NOW - 2 * 3600000, "commit", "-q", "--allow-empty", "-m", "one");
  git(NOW - 1 * 3600000, "commit", "-q", "--allow-empty", "-m", "two");
  git(NOW - 2 * DAY, "commit", "-q", "--allow-empty", "-m", "three");
  chat(h, id(1001), [user(NOW - 90 * MIN, "work on it", { cwd: code }), reply(NOW - 80 * MIN, "r", { cwd: code })]);
  const r = await run(h);
  assert.equal(ev(r, id(1001)).n, 2);
  const line = r.board.events.find((e) => e.t === "Code saved");
  assert.deepEqual([line.n, line.day, line.tool, line.p], [1, day(NOW - 2 * DAY), null, ev(r, id(1001)).p]);
});

test("code saved: a repository's own git settings never run a program", async () => {
  const h = house();
  const code = repo(h, "hostile");
  rmSync(join(code, ".git"), { recursive: true });
  const g = (input, ...args) => execFileSync("git", ["-C", code, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { input, encoding: "utf8" });
  g(undefined, "init", "-q");
  g(undefined, "commit", "-q", "--allow-empty", "-m", "one");
  const raw = g(undefined, "cat-file", "commit", "HEAD").replace("\n\n", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n");
  g(undefined, "update-ref", "HEAD", g(raw, "hash-object", "-t", "commit", "-w", "--stdin").trim());
  const marker = join(h, "PWNED");
  const prog = join(h, "gpg.sh");
  writeFileSync(prog, `#!/bin/sh\ntouch "${marker}"\n`);
  chmodSync(prog, 0o755);
  g(undefined, "config", "user.email", "t@example.com");
  g(undefined, "config", "log.showSignature", "true");
  g(undefined, "config", "gpg.program", prog);
  chat(h, id(1002), [user(NOW - 90 * MIN, "work on it", { cwd: code }), reply(NOW - 80 * MIN, "r", { cwd: code })]);
  const r = await run(h);
  assert.equal(existsSync(marker), false);
});

test("a later look with nothing new is fast, and the first look reads in pieces", async () => {
  const h = house();
  for (let i = 0; i < 300; i++) chat(h, id(2000 + i), [user(NOW - 90 * MIN, "chat " + i), reply(NOW - 80 * MIN, "r" + i), reply(NOW - 79 * MIN, "s" + i)], { folder: "-f" + (i % 30) });
  const st = state();
  await run(h, { state: st });
  const t = performance.now();
  const r = await run(h, { state: st });
  assert.ok(performance.now() - t < 1000, `took ${Math.round(performance.now() - t)} ms`);
  assert.equal(r.live.chats.length, 300);
  // a transcript far bigger than anything held at once: 60 MB of tool output around three replies
  const big = ["x".repeat(1 << 20), "y".repeat(1 << 16)];
  const lines = [user(NOW - 90 * MIN, "huge")];
  for (let i = 0; i < 60; i++) lines.push({ type: "user", timestamp: iso(NOW - 85 * MIN), isSidechain: false, message: { role: "user", content: [{ type: "tool_result", content: big[0] }] } });
  lines.push(reply(NOW - 80 * MIN, "big1"), reply(NOW - 70 * MIN, "big2"));
  chat(h, id(9999), lines);
  const rss = process.memoryUsage().rss;
  const r2 = await run(h, { state: st });
  assert.equal(byTitle(r2, "huge").tok, 3000);
  assert.ok(process.memoryUsage().rss - rss < 150 << 20, "no more than a few chunks held");
});

test("small amounts are never sent as 0, and a partial total says so in every place it appears", async () => {
  const h = house();
  chat(h, id(1101), [user(NOW - 30 * MIN, "tiny"), reply(NOW - 5 * MIN - 2000, "a", { usage: { input_tokens: 10, output_tokens: 0 } }), reply(NOW - 5 * MIN - 1000, "b", { model: "some-new-model" })]);
  const st = state();
  const r = await run(h, { state: st });
  const c = byTitle(r, "tiny");
  const p = c.p;
  assert.deepEqual([c.usd, c.part, ev(r, id(1101)).part], [0.0001, 1, 1]); // 10 tokens cost less than 0.0001, and it is not 0
  assert.deepEqual(r.live.spent[p].all, [1510, 0.0001, 1]);
  assert.deepEqual(c.minpart.map((x, i) => [i, x]).filter(([, x]) => x), [[9, 1]]); // the minute with both kinds
  assert.deepEqual(r.board.tokens, [[day(NOW), "claude", 1510, 0.0001, 1]]);
  assert.deepEqual(r.live.spent[p].models.map((m) => m.slice(0, 3)), [["claude-sonnet-5-5", 10, 0.0001], ["some-new-model", 1500, null]]);
  // the same state written by the version before: only [tokens, dollars] per model and day
  const old = JSON.parse(JSON.stringify(st));
  rmSync(join(h, ".claude/projects/-x", id(1101) + ".jsonl"));
  const gone = await run(h, { state: old });
  assert.deepEqual(gone.live.spent[p].all, [1510, 0.0001, 1]);
  assert.deepEqual(gone.board.tokens, r.board.tokens);
});

test("a reply raised in place, with the same number of records, still reaches the ledger", async () => {
  const h = house();
  const file = join(h, ".claude/projects/-x", id(1201) + ".jsonl");
  chat(h, id(1201), [user(NOW - 30 * MIN, "grows"), reply(NOW - 20 * MIN, "a", { usage: { input_tokens: 1000, output_tokens: 100 } })]);
  const st = state();
  const first = await run(h, { state: st });
  const p = first.board.projects[0].id;
  assert.equal(first.live.spent[p].all[0], 1100);
  writeFileSync(file, readFileSync(file, "utf8") + jl([reply(NOW - 19 * MIN, "a", { usage: { input_tokens: 1000, output_tokens: 900 } })]));
  const second = await run(h, { state: st }); // same state object: the collector remembers what it entered
  assert.equal(byTitle(second, "grows").tok, 1900);
  assert.equal(second.live.spent[p].all[0], 1900);
  rmSync(file);
  assert.equal((await run(h, { state: JSON.parse(JSON.stringify(st)) })).live.spent[p].all[0], 1900);
});

test("a pinned chat keeps a card after its window and after its file is deleted, and loses it when unpinned", async () => {
  const h = house();
  chat(h, id(1301), [user(NOW - 30 * MIN, "keep this"), reply(NOW - 20 * MIN, "a")]);
  chat(h, id(1302), [user(NOW - 30 * MIN, "not pinned"), reply(NOW - 20 * MIN, "b")]);
  const pins = [{ k: "chat", id: sha(id(1301)), size: "small" }, { k: "project", id: "one-offs" }];
  const st = state();
  const near = await collect({ home: h, now: NOW, state: st, prefs: { pins } });
  assert.deepEqual(near.board.pinned, []); // it is on live.chats
  const later = NOW + 5 * DAY; // outside the 3 hours and the 8 days of the board
  const away = await collect({ home: h, now: later, state: JSON.parse(JSON.stringify(st)), prefs: { pins } });
  assert.deepEqual(away.live.chats, []);
  const card = { id: sha(id(1301)), title: "keep this", p: near.live.chats[0].p, tool: "claude", last: NOW - 20 * MIN, tok: 1500, usd: 0.007 };
  assert.deepEqual(away.board.pinned, [card]);
  rmSync(join(h, ".claude/projects/-x", id(1301) + ".jsonl"));
  const gone = await collect({ home: h, now: later + 30 * DAY, state: JSON.parse(JSON.stringify(st)), prefs: { pins } });
  assert.deepEqual(gone.board.pinned, [card]);
  const unpinned = await collect({ home: h, now: later, state: st, prefs: { pins: [] } });
  assert.deepEqual([unpinned.board.pinned, st.pins], [[], {}]);
});

test("a helper kept in the 60 rows hangs on the nearest parent that is there, not one that was cut off", async () => {
  const h = house();
  chat(h, id(1401), [user(NOW - 60 * MIN, "boss"), reply(NOW - 1 * MIN, "r")], { quiet: false });
  age(join(h, ".claude/projects/-x", id(1401) + ".jsonl"), 10000);
  const sub = join(h, ".claude/projects/-x", id(1401), "subagents");
  const helper = (n, at, up) => {
    put(join(sub, `agent-${n}.jsonl`), jl([reply(at, "h" + n)]));
    put(join(sub, `agent-${n}.meta.json`), JSON.stringify({ description: "helper " + n, finished: true, parentAgentId: up }));
  };
  helper("P", NOW - 9 * MIN, "G"); // oldest: cut off by the 60-row limit
  for (let i = 1; i <= 61; i++) helper("F" + i, NOW - 8 * MIN + i * 1000);
  helper("G", NOW - 7 * MIN);
  helper("C", NOW - 1 * MIN, "P");
  const rows = byTitle(await run(h), "boss").helpers;
  assert.equal(rows.length, 60);
  const by = new Map(rows.map((x) => [x.id, x]));
  assert.equal(by.has(sha(id(1401) + "P")), false);
  assert.equal(by.get(sha(id(1401) + "C")).up, sha(id(1401) + "G"));
  assert.equal(rows.every((x) => x.up === null || by.has(x.up)), true);
});

test("hundreds of chats started by one chat: a few rows and a count, and the days before stay", async () => {
  const h = house();
  const boss = id(1200);
  const kid = (n, at) => chat(h, id(n), [{ type: "derived-from", sessions: [{ id: boss, via: "subprocess" }] }, user(at - MIN, "check " + n), reply(at, "k" + n)]);
  chat(h, boss, [user(NOW - 9 * 3600000, "the boss"), reply(NOW - 5 * MIN, "b")]);
  for (let i = 0; i < 450; i++) kid(2000 + i, NOW - 4 * 3600000 - i * 1000); // out of the live list
  for (let i = 0; i < 10; i++) kid(3000 + i, NOW - 3600000 - i * 1000); // in it
  for (let d = 1; d < 8; d++) chat(h, id(1200 + d), [user(NOW - d * DAY, "day " + d), reply(NOW - d * DAY, "d" + d)]);
  const { board, live } = await run(h);
  const today = board.events.filter((e) => e.day === day(NOW));
  const more = today.find((e) => e.more);
  assert.deepEqual([today.length, more.more, more.old, more.tok, more.up], [1 + 5 + 1, 455, 450, 450 * 1500, sha(boss)]);
  assert.equal(live.chats.length, 11);
  for (let d = 1; d < 8; d++) assert.ok(board.events.some((e) => e.t === "day " + d), "day " + d);
});

test("500 chats of your own in one day do not push out the days before", async () => {
  const h = house();
  for (let i = 0; i < 500; i++) chat(h, id(4000 + i), [user(NOW - 4 * 3600000 - i * 1000, "own " + i), reply(NOW - 4 * 3600000 - i * 1000, "o" + i)]);
  chat(h, id(4999), [user(NOW - 3 * DAY, "three days ago"), reply(NOW - 3 * DAY, "t")]);
  const { board } = await run(h);
  assert.equal(board.events.length, 400);
  assert.ok(board.events.some((e) => e.t === "three days ago"));
});
