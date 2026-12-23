import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { read as readClaude } from "../src/readers/claude.js";
import { read as readCodex } from "../src/readers/codex.js";
import { acyclic, where } from "../src/projects.js";
import { dollars } from "../src/prices.js";

// Everything here is made up, in temporary folders. Nothing of the real ~/.claude or ~/.codex is read.
const MIN = 60000;
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const since = NOW - 8 * DAY;
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;

const made = [];
const house = () => made[made.push(mkdtempSync(join(tmpdir(), "ad-readers-"))) - 1];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const put = (path, text, quiet = true) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (quiet) utimesSync(path, new Date(NOW - 3 * 3600000), new Date(NOW - 3 * 3600000)); // quiet for hours unless a test says otherwise (macOS then also moves the birth time back)
};
const jl = (lines) => lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
const age = (path, ms) => utimesSync(path, new Date(NOW - ms), new Date(NOW - ms)); // the file was last written ms ago

const user = (at, text, more = {}) => ({ type: "user", isSidechain: false, timestamp: iso(at), cwd: "/work/proj", entrypoint: "cli", message: { role: "user", content: text }, ...more });
const reply = (at, id, o = {}) => ({
  type: "assistant", isSidechain: false, timestamp: iso(at), requestId: "req_" + id, cwd: "/work/proj", entrypoint: "cli",
  message: { id: "msg_" + id, role: "assistant", model: o.model ?? "claude-sonnet-5-5", stop_reason: o.stop ?? "end_turn",
    content: o.content ?? [{ type: "text", text: o.text ?? "Done." }],
    usage: { input_tokens: 10, cache_creation_input_tokens: 300, cache_read_input_tokens: 1000, output_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 100 }, ...o.usage } },
  ...o.more,
});
const tool = (at, id, name, input, o = {}) => reply(at, id, { stop: "tool_use", content: [{ type: "tool_use", id: "tu_" + id, name, input }], ...o });

const chatPath = (h, id, folder = "-work-proj") => join(h, ".claude/projects", folder, id + ".jsonl");
const program = (h, name, o) => put(join(h, ".claude/sessions", name + ".json"), JSON.stringify({ pid: process.pid, startedAt: NOW - 5 * MIN, ...o }));
const chatOf = async (h, id, now = NOW) => (await readClaude({ home: h, now, since, cache: new Map() })).chats.find((c) => c.id === id);

test("one reply written on several lines is counted once, and the kinds of tokens are split", async () => {
  const h = house();
  const id = "11111111-aaaa-4aaa-8aaa-000000000001";
  put(chatPath(h, id), jl([user(NOW - 9 * MIN, "Fix the login page"), reply(NOW - 8 * MIN, "a", { content: [{ type: "thinking", thinking: "x" }] }), reply(NOW - 8 * MIN, "a"), reply(NOW - 8 * MIN, "a"), reply(NOW - 7 * MIN, "b")]));
  const c = await chatOf(h, id);
  assert.equal(c.uses.length, 2);
  assert.deepEqual(c.uses[0].n, [10, 200, 100, 1000, 50]); // 300 saved, 100 of them for an hour or more
  assert.equal(c.uses[0].model, "claude-sonnet-5-5");
  assert.equal(c.title, "Fix the login page");
});

test("a reply whose later lines hold larger counts is counted at the largest, once", async () => {
  const h = house();
  const id = "11111111-aaaa-4aaa-8aaa-000000000002";
  const out = (n) => ({ usage: { output_tokens: n } });
  put(chatPath(h, id), jl([user(NOW - 9 * MIN, "Hi"), reply(NOW - 8 * MIN, "a", out(5)), reply(NOW - 8 * MIN, "a", out(40)), reply(NOW - 8 * MIN, "a", out(500))]));
  const c = await chatOf(h, id);
  assert.equal(c.uses.length, 1);
  assert.equal(c.uses[0].n[4], 500);
});

test("a half-written last line waits; a complete line without its newline is taken", async () => {
  const h = house();
  const id = "11111111-aaaa-4aaa-8aaa-000000000002";
  const path = chatPath(h, id);
  const whole = JSON.stringify(reply(NOW - 5 * MIN, "b"));
  put(path, jl([user(NOW - 9 * MIN, "go"), reply(NOW - 6 * MIN, "a")]) + whole.slice(0, 120));
  const cache = new Map();
  assert.equal((await readClaude({ home: h, now: NOW, since, cache })).chats[0].uses.length, 1);
  appendFileSync(path, whole.slice(120)); // now complete, still no newline
  assert.equal((await readClaude({ home: h, now: NOW, since, cache })).chats[0].uses.length, 2);
  appendFileSync(path, "\n" + JSON.stringify(reply(NOW - 4 * MIN, "c")) + "\n");
  assert.equal((await readClaude({ home: h, now: NOW, since, cache })).chats[0].uses.length, 3);
});

test("a file that grows is read from where it stopped, never again from the start", async () => {
  const h = house();
  const id = "11111111-aaaa-4aaa-8aaa-000000000003";
  const path = chatPath(h, id);
  put(path, jl([user(NOW - 9 * MIN, "go"), reply(NOW - 8 * MIN, "a", { usage: { output_tokens: 11 } })]));
  const cache = new Map();
  await readClaude({ home: h, now: NOW, since, cache });
  // Change the first reply in place, with the same number of bytes: only a read from the start would see it.
  const text = (await import("node:fs")).readFileSync(path, "utf8");
  const fd = openSync(path, "r+");
  writeSync(fd, text.replace('"output_tokens":11', '"output_tokens":99'), 0);
  closeSync(fd);
  appendFileSync(path, jl([reply(NOW - 7 * MIN, "b")]));
  const c = (await readClaude({ home: h, now: NOW, since, cache })).chats[0];
  assert.deepEqual(c.uses.map((u) => u.n[4]), [11, 50]);
});

test("a file that was replaced is read again from its start, and its replies count again", async () => {
  const h = house();
  const id = "11111111-aaaa-4aaa-8aaa-000000000004";
  const path = chatPath(h, id);
  put(path, jl([user(NOW - 9 * MIN, "first version"), reply(NOW - 8 * MIN, "a"), reply(NOW - 7 * MIN, "b")]));
  const cache = new Map();
  assert.equal((await readClaude({ home: h, now: NOW, since, cache })).chats[0].uses.length, 2);
  put(path + ".new", jl([user(NOW - 6 * MIN, "second version, longer than the first one by a lot"), reply(NOW - 5 * MIN, "a")]));
  (await import("node:fs")).renameSync(path + ".new", path);
  const c = (await readClaude({ home: h, now: NOW, since, cache })).chats[0];
  assert.equal(c.uses.length, 1);
  assert.equal(c.title, "second version, longer than the first one by a lot");
});

test("a chat resumed in a new file, repeating old lines, is paid for once", async () => {
  const h = house();
  const a = "11111111-aaaa-4aaa-8aaa-00000000000b"; // the original, born first, listed last
  const b = "11111111-aaaa-4aaa-8aaa-00000000000a"; // the resume
  const old = [user(NOW - 30 * MIN, "start"), reply(NOW - 29 * MIN, "x"), reply(NOW - 28 * MIN, "y")];
  put(chatPath(h, a), jl(old), false);
  await sleep(30);
  put(chatPath(h, b), jl([{ type: "derived-from", sessions: [{ id: a, via: "compact" }] }, ...old, reply(NOW - 5 * MIN, "z")]), false);
  const chats = (await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats;
  const n = (id) => chats.find((c) => c.id === id).uses.length;
  assert.equal(n(a) + n(b), 3);
  assert.equal(n(b), 1);
  assert.equal(chats.find((c) => c.id === b).up, null); // a resume is not "started by"
});

test("two chats naming each other as the one that started them do not loop", async () => {
  const h = house();
  const a = "11111111-aaaa-4aaa-8aaa-0000000000a1";
  const b = "11111111-aaaa-4aaa-8aaa-0000000000b1";
  put(chatPath(h, a), jl([{ type: "derived-from", sessions: [{ id: b, via: "subprocess" }] }, user(NOW - 20 * MIN, "one")]));
  await sleep(20);
  put(chatPath(h, b), jl([{ type: "derived-from", sessions: [{ id: a, via: "subprocess" }] }, user(NOW - 10 * MIN, "two")]));
  const chats = (await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats;
  assert.deepEqual([chats.find((c) => c.id === a).up, chats.find((c) => c.id === b).up], [null, a]); // the one that began first is the parent
  const ring = acyclic([{ id: "x", up: "y", start: 1 }, { id: "y", up: "z", start: 2 }, { id: "z", up: "y", start: 3 }, { id: "w", up: "x", start: 4 }]);
  assert.deepEqual(ring.map((c) => c.up), ["y", null, "y", "x"]); // the ring y-z is cut once, the chats leading into it are kept
});

test("helpers: a helper of a helper, a workflow with its agents, and their states", async () => {
  const h = house();
  const id = "11111111-aaaa-4aaa-8aaa-000000000005";
  put(chatPath(h, id), jl([user(NOW - 30 * MIN, "big job"), tool(NOW - 29 * MIN, "t1", "Agent", { prompt: "x" })]));
  const dir = join(h, ".claude/projects/-work-proj", id, "subagents");
  const helper = (name, meta, lines) => {
    put(join(dir, name + ".jsonl"), jl(lines));
    put(join(dir, name + ".meta.json"), JSON.stringify(meta));
  };
  helper("agent-A1", { agentType: "Explore", description: "Look around", model: "claude-haiku-5-5" }, [reply(NOW - 25 * MIN, "h1", { stop: "tool_use", content: [{ type: "tool_use", id: "tu_nested", name: "Agent", input: {} }] })]);
  helper("agent-B2", { agentType: "general-purpose", description: "Dig deeper", parentAgentId: "A1" }, [reply(NOW - 20 * MIN, "h2")]);
  helper("agent-C3", { agentType: "general-purpose", description: "By tool call", toolUseId: "tu_nested" }, [reply(NOW - 10 * MIN, "h3", { stop: "tool_use" })]);
  helper("agent-D4", { agentType: "general-purpose", description: "Still going", finished: false }, [reply(NOW - 1 * MIN, "h4", { stop: "tool_use" })]);
  age(join(dir, "agent-D4.jsonl"), 30000);
  put(join(dir, "workflows/wf_run1/agent-W1.jsonl"), jl([reply(NOW - 40 * MIN, "w1")]));
  put(join(dir, "workflows/wf_run1/agent-W1.meta.json"), JSON.stringify({ agentType: "workflow-subagent", description: "direction one" }));
  put(join(h, ".claude/projects/-work-proj", id, "workflows/wf_run1.json"), JSON.stringify({ workflowName: "Review", status: "completed" })); // the run ended: its agents are over
  put(join(h, ".claude/projects/-work-proj", id, "workflows/scripts/review-wf_run1.js"), "// script");
  const c = await chatOf(h, id);
  const by = Object.fromEntries(c.helpers.map((x) => [x.id, x]));
  assert.equal(by.A1.up, null);
  assert.equal(by.B2.up, "A1"); // by its meta file
  assert.equal(by.C3.up, "A1"); // by the Agent call it came from
  assert.equal(by.A1.sort, "Explore");
  assert.equal(by.A1.t, "Look around");
  assert.equal(by.A1.model, "claude-sonnet-5-5"); // the model it ran on, not the one asked for
  assert.equal(by.D4.state, "working");
  assert.equal(by.B2.state, "done"); // its last turn ended
  assert.equal(by.C3.state, "quiet"); // not ended, silent for 10 minutes
  assert.equal(by.W1.up, "wf_run1");
  assert.equal(by.wf_run1.k, "flow");
  assert.equal(by.wf_run1.t, "Review");
  assert.equal(by.wf_run1.state, "done");
  assert.equal(by.D4.uses.length, 1);
});

test("a chat with no title gets the first words typed, else null; helpers never name it", async () => {
  const h = house();
  const typed = "12345678-aaaa-4aaa-8aaa-000000000006";
  const long = "word ".repeat(40);
  put(chatPath(h, typed), jl([user(NOW - 9 * MIN, "<system-reminder>ignore</system-reminder>"), user(NOW - 9 * MIN, "meta text", { isMeta: true }), user(NOW - 9 * MIN, long), reply(NOW - 8 * MIN, "a")]));
  const quiet = "12345678-aaaa-4aaa-8aaa-000000000007";
  put(chatPath(h, quiet), jl([reply(NOW - 8 * MIN, "q")]));
  const named = "12345678-aaaa-4aaa-8aaa-000000000008";
  put(chatPath(h, named), jl([user(NOW - 9 * MIN, "typed words"), { type: "ai-title", aiTitle: "Made by the AI" }, { type: "custom-title", customTitle: "Named by the person" }]));
  const chats = (await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats;
  const t = chats.find((c) => c.id === typed).title;
  assert.ok(t.length <= 80 && t.endsWith("…") && t.startsWith("word word"));
  assert.equal(chats.find((c) => c.id === quiet).title, null);
  assert.equal(chats.find((c) => c.id === named).title, "Named by the person");
});

test("a terminal-only person: no Claude app, the chat is still there; the app adds titles, sections and who started whom", async () => {
  const h = house();
  const a = "12345678-aaaa-4aaa-8aaa-00000000000a";
  const b = "12345678-aaaa-4aaa-8aaa-00000000000b";
  put(chatPath(h, a), jl([user(NOW - 30 * MIN, "terminal chat"), reply(NOW - 29 * MIN, "a")]));
  put(chatPath(h, b), jl([user(NOW - 20 * MIN, "app chat"), reply(NOW - 19 * MIN, "b")]));
  const r = await readClaude({ home: h, now: NOW, since, cache: new Map() });
  assert.equal(r.found, true);
  assert.deepEqual(r.chats.map((c) => [c.title, c.group, c.up, c.link]).sort(), [["app chat", null, null, null], ["terminal chat", null, null, null]]);
  const app = join(h, "Library/Application Support/Claude");
  const rec = (local, cli, o) => put(join(app, "claude-code-sessions/acct/org", local + ".json"), JSON.stringify({ sessionId: local, cliSessionId: cli, createdAt: NOW - 40 * MIN, lastActivityAt: NOW - 19 * MIN, ...o }));
  rec("local_1", a, { title: "Planning" });
  rec("local_2", b, { title: "Build it", spawnedFrom: { sessionId: "local_1" }, bridgeSessionIds: ["session_abc123"], scheduledTaskId: "t" });
  put(join(app, "claude_desktop_config.json"), JSON.stringify({ preferences: { epitaxyPrefs: { "dframe-group-scopes": { s: { groups: [{ id: "g1", name: "Garden group" }], assignments: { "code:local_1": "g1" } } } } } }));
  const c = (await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats;
  const A = c.find((x) => x.id === a);
  const B = c.find((x) => x.id === b);
  assert.deepEqual([A.title, A.group, B.title, B.up, B.link, B.job], ["Planning", { id: "g1", name: "Garden group" }, "Build it", a, "https://claude.ai/code/session_abc123", true]);
});

test("missing folders, a person with only Codex, and a person with only Claude", async () => {
  const nothing = house();
  assert.deepEqual(await readClaude({ home: nothing, now: NOW, since, cache: new Map() }), { found: false, chats: [] });
  assert.deepEqual(await readCodex({ home: nothing, now: NOW, since, cache: new Map() }), { found: false, chats: [] });
  const empty = house();
  mkdirSync(join(empty, ".claude"));
  mkdirSync(join(empty, ".codex"));
  assert.deepEqual(await readClaude({ home: empty, now: NOW, since, cache: new Map() }), { found: true, chats: [] });
  assert.deepEqual(await readCodex({ home: empty, now: NOW, since, cache: new Map() }), { found: true, chats: [] });
  const only = house();
  putRollout(only, "2026/12/23", "aaaaaaaa-0000-4000-8000-000000000001", [meta("aaaaaaaa-0000-4000-8000-000000000001", NOW - 20 * MIN), event(NOW - 19 * MIN, "task_started")]);
  const claude = await readClaude({ home: only, now: NOW, since, cache: new Map() });
  const codex = await readCodex({ home: only, now: NOW, since, cache: new Map() });
  assert.equal(claude.found, false);
  assert.equal(codex.found, true);
  assert.equal(codex.chats.length, 1);
});

test("CLAUDE_CONFIG_DIR and CODEX_HOME move the folders", async () => {
  const h = house();
  const elsewhere = house();
  put(join(elsewhere, "projects/-x/22222222-aaaa-4aaa-8aaa-000000000001.jsonl"), jl([user(NOW - 5 * MIN, "elsewhere"), reply(NOW - 4 * MIN, "a")]));
  process.env.CLAUDE_CONFIG_DIR = elsewhere;
  try {
    const r = await readClaude({ home: h, now: NOW, since, cache: new Map() });
    assert.deepEqual(r.chats.map((c) => c.title), ["elsewhere"]);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
  process.env.CODEX_HOME = elsewhere;
  try {
    assert.equal((await readCodex({ home: h, now: NOW, since, cache: new Map() })).found, true);
  } finally {
    delete process.env.CODEX_HOME;
  }
});

test("running: program status first; without one, a file written in the last 2 minutes whose turn has not ended", async () => {
  const h = house();
  const mk = (n, lines, mtime, prog) => {
    const id = `33333333-aaaa-4aaa-8aaa-00000000000${n}`;
    put(chatPath(h, id), jl(lines));
    age(chatPath(h, id), mtime);
    if (prog) program(h, "p" + n, { sessionId: id, ...prog });
    return id;
  };
  const midTurn = [user(NOW - 4 * MIN, "work"), tool(NOW - 3 * MIN, "m", "Bash", { command: "ls" })];
  const ended = [user(NOW - 4 * MIN, "work"), reply(NOW - 3 * MIN, "e")];
  const crashed = spawn(process.execPath, ["-e", "0"]);
  await new Promise((r) => crashed.on("exit", r));
  const ids = {
    busy: mk(1, ended, 60 * MIN, { pid: process.pid, status: "busy" }),
    idle: mk(2, midTurn, 10000, { pid: process.pid, status: "idle" }),
    nostatus: mk(3, midTurn, 10000, { pid: process.pid }),
    noprog: mk(4, midTurn, 10000),
    endedFresh: mk(5, ended, 10000),
    stale: mk(6, midTurn, 10 * MIN),
    crashed: mk(7, midTurn, 10 * MIN, { pid: crashed.pid, status: "busy" }),
  };
  const chats = (await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats;
  const run = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, chats.find((c) => c.id === id).run]));
  assert.deepEqual(run, { busy: true, idle: false, nostatus: true, noprog: true, endedFresh: false, stale: false, crashed: false });
});

test("steps from TodoWrite, from TaskCreate and TaskUpdate, and from Codex update_plan", async () => {
  const h = house();
  const todo = "44444444-aaaa-4aaa-8aaa-000000000001";
  const list = (...s) => ({ todos: s.map(([content, status]) => ({ content, status, activeForm: content + "ing" })) });
  put(chatPath(h, todo), jl([user(NOW - 9 * MIN, "x"), tool(NOW - 8 * MIN, "1", "TodoWrite", list(["plan", "completed"], ["build", "pending"], ["test", "pending"])),
    tool(NOW - 7 * MIN, "2", "TodoWrite", list(["plan", "completed"], ["build", "in_progress"], ["test", "pending"]))]));
  const tasks = "44444444-aaaa-4aaa-8aaa-000000000002";
  put(chatPath(h, tasks), jl([user(NOW - 9 * MIN, "x"), tool(NOW - 8 * MIN, "1", "TaskCreate", { subject: "one", activeForm: "Doing one" }), tool(NOW - 8 * MIN, "2", "TaskCreate", { subject: "two" }),
    tool(NOW - 7 * MIN, "3", "TaskCreate", { subject: "three" }), tool(NOW - 6 * MIN, "4", "TaskUpdate", { taskId: "1", status: "completed" }), tool(NOW - 5 * MIN, "5", "TaskUpdate", { taskId: "2", status: "in_progress" }),
    tool(NOW - 4 * MIN, "6", "TaskUpdate", { taskId: "3", status: "deleted" })]));
  program(h, "todo", { sessionId: todo, status: "busy" });
  const chats = (await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats;
  assert.deepEqual(chats.find((c) => c.id === todo).steps, [1, 3, "building"]); // 1 of 3 done, "building" now
  assert.deepEqual(chats.find((c) => c.id === tasks).steps, [1, 2, ""]); // not running: no current step
  const id = "bbbbbbbb-0000-4000-8000-000000000001";
  const plan = (at, steps) => ({ timestamp: iso(at), type: "response_item", payload: { type: "function_call", name: "update_plan", arguments: JSON.stringify({ plan: steps.map(([step, status]) => ({ step, status })) }) } });
  putRollout(h, "2026/12/23", id, [meta(id, NOW - 20 * MIN), event(NOW - 19 * MIN, "task_started"), plan(NOW - 18 * MIN, [["a", "completed"], ["b", "in_progress"], ["c", "pending"]])]);
  const [c] = (await readCodex({ home: h, now: NOW, since, cache: new Map() })).chats;
  assert.deepEqual(c.steps, [1, 3, ""]); // its turn is old: not running
  age(rollout(h, "2026/12/23", id), 30000);
  assert.deepEqual((await readCodex({ home: h, now: NOW, since, cache: new Map() })).chats[0].steps, [1, 3, "b"]);
});

test("a chat that asks: an open question box, a waiting program, or a message ending in a question", async () => {
  const h = house();
  const box = "55555555-aaaa-4aaa-8aaa-000000000001";
  put(chatPath(h, box), jl([user(NOW - 9 * MIN, "x"), tool(NOW - 8 * MIN, "q", "AskUserQuestion", { questions: [{ question: "Which colour?" }] })]));
  program(h, "box", { sessionId: box, status: "waiting", statusUpdatedAt: NOW - 8 * MIN });
  const said = "55555555-aaaa-4aaa-8aaa-000000000002";
  put(chatPath(h, said), jl([user(NOW - 9 * MIN, "x"), reply(NOW - 8 * MIN, "s", { text: "I changed the page.\n\nShall I deploy it now?" })]));
  const done = "55555555-aaaa-4aaa-8aaa-000000000003";
  put(chatPath(h, done), jl([user(NOW - 9 * MIN, "x"), reply(NOW - 8 * MIN, "d", { text: "Shall I? Yes, done." }), user(NOW - 7 * MIN, "yes"), reply(NOW - 6 * MIN, "e", { text: "All done." })]));
  const chats = (await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats;
  const ask = (id) => chats.find((c) => c.id === id).ask;
  assert.deepEqual(ask(box), { at: NOW - 8 * MIN, q: "Which colour?" });
  assert.equal(ask(said).q, "Shall I deploy it now?");
  assert.equal(ask(done), null);
  assert.equal(chats.find((c) => c.id === said).line, "I changed the page.");
});

test("files older than the window are skipped; an unreadable folder fails only that tool", async () => {
  const h = house();
  const old = "66666666-aaaa-4aaa-8aaa-000000000001";
  put(chatPath(h, old), jl([user(NOW - 20 * DAY, "old"), reply(NOW - 20 * DAY, "o")]));
  age(chatPath(h, old), 20 * DAY);
  assert.deepEqual((await readClaude({ home: h, now: NOW, since, cache: new Map() })).chats, []);
  if (process.getuid?.() === 0) return; // root can read anything
  chmodSync(join(h, ".claude/projects"), 0);
  try {
    const r = await readClaude({ home: h, now: NOW, since, cache: new Map() });
    assert.equal(r.found, true);
    assert.deepEqual(r.chats, []);
    assert.match(r.error, /could not be read/);
  } finally {
    chmodSync(join(h, ".claude/projects"), 0o755);
  }
});

test("lines that are not JSON, or that this reader does not know, are skipped", async () => {
  const h = house();
  const id = "77777777-aaaa-4aaa-8aaa-000000000001";
  put(chatPath(h, id), "not json at all\n" + JSON.stringify(user(NOW - 9 * MIN, "hello")) + "\n{\"type\":\"assistant\",\"message\":\n" + JSON.stringify({ type: "assistant", timestamp: iso(NOW - 8 * MIN), message: { id: "m", usage: { input_tokens: "many" }, model: "claude-sonnet-5-5" } }) + "\n" + JSON.stringify(reply(NOW - 7 * MIN, "ok")) + "\n");
  const c = await chatOf(h, id);
  assert.equal(c.uses.length, 1);
  assert.equal(c.title, "hello");
});

test("prices: by kind, a model without a price is null, long requests cost more", () => {
  assert.deepEqual(dollars("claude-sonnet-5-5", [1e6, 0, 0, 0, 1e6]), [2, 0, 0, 0, 10]);
  assert.equal(dollars("claude-sonnet-5-5-20261201", [1, 0, 0, 0, 0]) !== null, true);
  assert.equal(dollars("some-new-model", [1, 1, 1, 1, 1]), null);
  assert.equal(dollars(null, [1, 1, 1, 1, 1]), null);
  assert.deepEqual(dollars("claude-haiku-5-5", [200000, 0, 0, 0, 0]), [0.1, 0, 0, 0, 0]);
});

test("projects: a repository, a worktree of it, plain folders, and the places that are no project", () => {
  const h = house();
  const repo = join(h, "code/my-app");
  mkdirSync(join(repo, ".git/worktrees/wt"), { recursive: true });
  mkdirSync(join(repo, "src"), { recursive: true });
  put(join(h, "code/wt-checkout/.git"), `gitdir: ${repo}/.git/worktrees/wt\n`);
  mkdirSync(join(h, "code/plain-folder"), { recursive: true });
  for (const d of ["Desktop", "Documents", "Downloads"]) mkdirSync(join(h, d));
  const id = (cwd) => where(cwd, h)?.id;
  assert.equal(where(join(repo, "src"), h).name, "My app");
  assert.equal(id(join(repo, "src")), id(repo));
  assert.equal(id(join(h, "code/wt-checkout")), id(repo)); // a worktree belongs to its repository
  assert.equal(id(join(repo, ".claude/worktrees/gone/sub")), id(repo)); // also after it was removed
  assert.equal(where(join(h, "code/plain-folder"), h).name, "Plain folder");
  assert.equal(where(h, h), null);
  assert.equal(where(join(h, "Documents"), h), null);
  assert.equal(where(join(h, "Downloads"), h), null);
  assert.equal(where("/tmp/some-test", h), null);
  assert.equal(where("", h), null);
  assert.notEqual(where(join(h, "Documents/notes"), h), null); // a folder inside Documents is a project
});

// ---------------------------------------------------------------- Codex
const rollout = (h, d, id) => join(h, ".codex/sessions", d, `rollout-${d.replaceAll("/", "-")}T10-00-00-${id}.jsonl`);
const putRollout = (h, d, id, lines) => put(rollout(h, d, id), jl(lines));
const meta = (id, at, o = {}) => ({ timestamp: iso(at), type: "session_meta", payload: { id, cwd: "/work/proj", timestamp: iso(at), source: "vscode", ...o } });
const event = (at, type, more = {}) => ({ timestamp: iso(at), type: "event_msg", payload: { type, ...more } });
const context = (at, model) => ({ timestamp: iso(at), type: "turn_context", payload: { model } });
const message = (at, text) => ({ timestamp: iso(at), type: "response_item", payload: { type: "message", id: "m", role: "user", content: [{ type: "input_text", text }] } });
const counts = (at, total, last) => event(at, "token_count", { info: { total_token_usage: total, last_token_usage: last } });
const tu = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output });
const record = (at, response, model, u) => ({ timestamp: iso(at), type: "token_usage_record", payload: { response_id: response, model, usage: u } });

test("codex: tokens from per-reply records, once even when a fork repeats them; from running totals when there are none", async () => {
  const h = house();
  const a = "cccccccc-0000-4000-8000-000000000001";
  const b = "cccccccc-0000-4000-8000-000000000002";
  const c = "cccccccc-0000-4000-8000-000000000003";
  const first = [meta(a, NOW - 60 * MIN), context(NOW - 59 * MIN, "gpt-6.2-sol"), message(NOW - 58 * MIN, "# AGENTS.md instructions"), message(NOW - 58 * MIN, "<environment_context>x</environment_context>"),
    message(NOW - 58 * MIN, "## My request for Codex:\nAdd a dark mode"), record(NOW - 57 * MIN, "r1", "gpt-6.2-sol", { ...tu(1000, 600, 50), cache_write_input_tokens: 100 }), record(NOW - 56 * MIN, "r2", "gpt-6.2-sol", tu(500, 0, 20))];
  putRollout(h, "2026/12/23", a, first);
  await sleep(30);
  putRollout(h, "2026/12/23", b, [meta(b, NOW - 30 * MIN), ...first.slice(1, 6), record(NOW - 5 * MIN, "r3", "gpt-6.2-sol", tu(10, 0, 1))]);
  putRollout(h, "2026/12/22", c, [meta(c, NOW - 90 * MIN), context(NOW - 89 * MIN, "gpt-6.2-sol"), counts(NOW - 88 * MIN, tu(100, 20, 10), tu(100, 20, 10)), counts(NOW - 88 * MIN + 1, tu(100, 20, 10), tu(100, 20, 10)),
    counts(NOW - 87 * MIN, tu(300, 120, 40), tu(200, 100, 30))]);
  const chats = (await readCodex({ home: h, now: NOW, since, cache: new Map() })).chats;
  const by = (id) => chats.find((x) => x.id === id);
  assert.deepEqual(by(a).uses.map((u) => u.n), [[300, 100, 0, 600, 50], [500, 0, 0, 0, 20]]);
  assert.deepEqual(by(b).uses.map((u) => u.n), [[10, 0, 0, 0, 1]]); // r1 and r2 belong to the first file
  assert.deepEqual(by(c).uses.map((u) => u.n), [[80, 0, 0, 20, 10], [100, 0, 0, 100, 30]]); // growth of the total; the repeated event adds nothing
  assert.equal(by(a).title, "Add a dark mode");
  assert.equal(by(a).model, "gpt-6.2-sol");
  assert.equal(by(a).cwd, "/work/proj");
});

test("codex: its own list of chats gives names, helpers of helpers, jobs and archived chats", async () => {
  const h = house();
  const top = "dddddddd-0000-4000-8000-000000000001";
  const kid = "dddddddd-0000-4000-8000-000000000002";
  const grand = "dddddddd-0000-4000-8000-000000000003";
  const job = "dddddddd-0000-4000-8000-000000000004";
  const guard = "dddddddd-0000-4000-8000-000000000005";
  const spawn_ = (parent) => ({ subagent: { thread_spawn: { parent_thread_id: parent } } });
  putRollout(h, "2026/12/23", top, [meta(top, NOW - 50 * MIN), event(NOW - 49 * MIN, "task_started"), event(NOW - 40 * MIN, "task_complete", { last_agent_message: "I made the change.\n\nWant me to open a pull request?" })]);
  putRollout(h, "2026/12/23", kid, [meta(kid, NOW - 45 * MIN, { source: spawn_(top) }), event(NOW - 44 * MIN, "task_started"), event(NOW - 43 * MIN, "task_complete")]);
  putRollout(h, "2026/12/23", grand, [meta(grand, NOW - 44 * MIN, { source: spawn_(kid) }), event(NOW - 44 * MIN, "task_started")]);
  age(rollout(h, "2026/12/23", grand), 30000);
  putRollout(h, "2026/12/23", job, [meta(job, NOW - 20 * MIN, { source: "exec" }), event(NOW - 20 * MIN, "task_started")]);
  age(rollout(h, "2026/12/23", job), 10000);
  putRollout(h, "2026/12/23", guard, [meta(guard, NOW - 20 * MIN, { source: { subagent: { other: "guardian" } } })]);
  const db = new DatabaseSync(join(h, ".codex/state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, cwd TEXT, name TEXT, archived INTEGER, model TEXT, agent_nickname TEXT, extra TEXT)");
  const add = db.prepare("INSERT INTO threads (id, rollout_path, created_at, updated_at, source, cwd, name, archived, model, agent_nickname) VALUES (?,?,?,?,?,?,?,?,?,?)");
  const sec = (ms) => Math.floor(ms / 1000);
  add.run(top, rollout(h, "2026/12/23", top), sec(NOW - 50 * MIN), sec(NOW - 40 * MIN), "vscode", "/work/proj", "Dark mode", 1, "gpt-6.2-sol", null);
  add.run(kid, rollout(h, "2026/12/23", kid), sec(NOW - 45 * MIN), sec(NOW - 43 * MIN), JSON.stringify(spawn_(top)), "/work/proj", null, 0, "gpt-6.1-sol", "Ada");
  db.close();
  const chats = (await readCodex({ home: h, now: NOW, since, cache: new Map() })).chats;
  assert.deepEqual(chats.map((c) => c.id).sort(), [job, top].sort()); // helpers are not chats; the guardian review is nobody's
  const t = chats.find((c) => c.id === top);
  assert.deepEqual([t.title, t.finished, t.run, t.job], ["Dark mode", true, false, false]);
  assert.equal(t.ask.q, "Want me to open a pull request?");
  const hs = Object.fromEntries(t.helpers.map((x) => [x.id, x]));
  assert.deepEqual([hs[kid].t, hs[kid].up, hs[kid].state, hs[kid].model], ["Ada", null, "done", "gpt-6.1-sol"]);
  assert.deepEqual([hs[grand].t, hs[grand].up, hs[grand].state], ["Helper", kid, "working"]);
  const j = chats.find((c) => c.id === job);
  assert.deepEqual([j.job, j.run, j.title], [true, true, null]);
});

test("codex: a turn that never ended (a crash) stops counting as running after 15 minutes", async () => {
  const h = house();
  const id = "eeeeeeee-0000-4000-8000-000000000001";
  putRollout(h, "2026/12/23", id, [meta(id, NOW - 90 * MIN), event(NOW - 80 * MIN, "task_started")]);
  age(rollout(h, "2026/12/23", id), 20 * MIN);
  assert.equal((await readCodex({ home: h, now: NOW, since, cache: new Map() })).chats[0].run, false);
  age(rollout(h, "2026/12/23", id), 5 * MIN);
  assert.equal((await readCodex({ home: h, now: NOW, since, cache: new Map() })).chats[0].run, true);
});

test("codex: a job started by a Claude chat is found through the programs above it", { skip: process.platform === "win32" }, async () => {
  const h = house();
  const id = "ffffffff-0000-4000-8000-000000000001";
  putRollout(h, "2026/12/23", id, [meta(id, NOW - 5 * MIN, { source: "exec" }), event(NOW - 5 * MIN, "task_started")]);
  age(rollout(h, "2026/12/23", id), 5000);
  const chat = "99999999-aaaa-4aaa-8aaa-000000000001";
  program(h, "mine", { sessionId: chat, status: "busy" }); // this test process plays the Claude program
  const bin = join(h, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "codex"));
  // the job holds its transcript open, as `codex exec` does while it runs
  const child = spawn(join(bin, "codex"), ["-e", `require("fs").openSync(${JSON.stringify(rollout(h, "2026/12/23", id))}, "r"); process.stdout.write("ok"); setTimeout(() => {}, 20000)`], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    await new Promise((r) => child.stdout.once("data", r));
    const [c] = (await readCodex({ home: h, now: NOW, since, cache: new Map() })).chats;
    assert.deepEqual([c.job, c.run, c.up], [true, true, chat]);
  } finally {
    child.kill();
  }
});
