import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { derive, door, lock, newKey, unlock } from "../src/crypto.js";
import { plan } from "../src/autostart.js";
import { DEFAULT_PREFS, demoSource, hostOk, listen, prefsOk, run } from "../src/server.js";
import { copyApp, foreign, load, loadState, log, path, save, wipe } from "../src/store.js";

const tmp = (n) => mkdtempSync(join(tmpdir(), `ad-${n}-`));

test("store: private folder, private key file, atomic save, small log", () => {
  process.env.AGENT_DESK_HOME = join(tmp("store"), "desk");
  assert.equal(load("x.json", "none"), "none");
  save("cloud.json", { key: "k" });
  assert.deepEqual(load("cloud.json"), { key: "k" });
  assert.equal(statSync(path()).mode & 0o777, 0o700);
  assert.equal(statSync(path("cloud.json")).mode & 0o777, 0o600);
  for (let i = 0; i < 3000; i++) log("x".repeat(50));
  assert.ok(statSync(path("log.txt")).size < 110_000);
});

test("store: a state file that does not read is kept aside, not written over", () => {
  process.env.AGENT_DESK_HOME = join(tmp("bad"), "desk");
  save("state.json", {});
  writeFileSync(path("state.json"), "null");
  assert.deepEqual(loadState(), {});
  assert.equal(load("state.json.bad"), null);
  assert.equal(statSync(path("state.json.bad")).size, 4);
  save("state.json", { a: 1 });
  assert.deepEqual(loadState(), { a: 1 });
  assert.deepEqual(foreign(), []);
});

test("store: a folder with someone else's files is noticed, and removing leaves them", () => {
  const dir = (process.env.AGENT_DESK_HOME = tmp("shared"));
  mkdirSync(join(dir, "app"));
  writeFileSync(join(dir, "app", "theirs.txt"), "keep");
  writeFileSync(join(dir, "notes.md"), "keep");
  save("state.json", {});
  assert.deepEqual(foreign().sort(), ["app", "notes.md"]);
  wipe();
  assert.ok(statSync(join(dir, "app", "theirs.txt")).isFile() && statSync(join(dir, "notes.md")).isFile());
  assert.throws(() => statSync(join(dir, "state.json")));
  const own = (process.env.AGENT_DESK_HOME = join(tmp("own"), "home"));
  save("cloud.json", {});
  assert.deepEqual(foreign(), []);
  wipe();
  assert.throws(() => statSync(own));
});

test("crypto: box round trip, tamper and wrong name fail, keys are stable and different", () => {
  const k = newKey();
  const { lockKey, word } = derive(k);
  assert.deepEqual(derive(k), { lockKey, word });
  assert.notEqual(Buffer.from(word, "base64url").toString("hex"), lockKey.toString("hex"));
  const box = lock(lockKey, "live", { a: [1, 2], t: "ö" });
  assert.deepEqual(unlock(lockKey, "live", box), { a: [1, 2], t: "ö" });
  assert.notEqual(lock(lockKey, "live", { a: 1 }), lock(lockKey, "live", { a: 1 })); // new nonce each time
  assert.throws(() => unlock(lockKey, "board", box));
  const bad = Buffer.from(box, "base64");
  bad[bad.length - 1] ^= 1;
  assert.throws(() => unlock(lockKey, "live", bad.toString("base64")));
  assert.throws(() => unlock(derive(newKey()).lockKey, "live", box));
  assert.match(door(word), /^[0-9a-f]{64}$/);
  assert.throws(() => derive("short"));
});

test("autostart: the files it would write (nothing is installed)", () => {
  const entry = "/Users/someone/.agent-desk/app/bin/agent-desk.js";
  const mac = plan({ entry, node: "/usr/local/bin/node", platform: "darwin", home: "/Users/someone", uid: 501 });
  assert.equal(mac.kind, "launchd");
  assert.equal(mac.file, "/Users/someone/Library/LaunchAgents/agent-desk.plist");
  assert.match(
    mac.text,
    /<string>\/usr\/local\/bin\/node<\/string><string>\/Users\/someone\/\.agent-desk\/app\/bin\/agent-desk\.js<\/string><string>run<\/string>/,
  );
  assert.match(mac.text, /<key>RunAtLoad<\/key><true\/>[\s\S]*<key>KeepAlive<\/key><true\/>/);
  assert.deepEqual(mac.start[1], ["launchctl", "bootstrap", "gui/501", mac.file]);
  const lin = plan({ entry, node: "/usr/bin/node", platform: "linux", home: "/home/me" });
  assert.equal(lin.file, "/home/me/.config/systemd/user/agent-desk.service");
  assert.match(lin.text, /ExecStart="\/usr\/bin\/node" "\/Users\/someone\/\.agent-desk\/app\/bin\/agent-desk\.js" "run"/);
  assert.match(lin.text, /WantedBy=default\.target/);
  assert.equal(plan({ entry, platform: "win32" }), null);
  // a folder set in the terminal reaches the program that starts with the computer; nothing else from there does
  const env = { CLAUDE_CONFIG_DIR: "/data/claude", CODEX_HOME: "/data/a&b", SECRET: "no" };
  const own = plan({ entry, platform: "darwin", home: "/h", uid: 1, env }).text;
  assert.match(own, /<key>CLAUDE_CONFIG_DIR<\/key><string>\/data\/claude<\/string><key>CODEX_HOME<\/key><string>\/data\/a&amp;b<\/string>/);
  assert.doesNotMatch(own, /SECRET|AGENT_DESK_HOME/);
  assert.match(plan({ entry, platform: "linux", home: "/h", env }).text, /\nEnvironment="CLAUDE_CONFIG_DIR=\/data\/claude"\nEnvironment="CODEX_HOME=/);
  assert.match(plan({ entry: "/a&b/<x>.js", platform: "darwin", home: "/h", uid: 1 }).text, /\/a&amp;b\/&lt;x&gt;\.js/);
});

test("server: host check, header for changes, size, settings, static files", async () => {
  const base0 = tmp("page"),
    pageDir = join(base0, "page");
  mkdirSync(pageDir);
  writeFileSync(join(pageDir, "index.html"), "<p>page</p>");
  writeFileSync(join(pageDir, "app.js"), "x");
  writeFileSync(join(base0, "secret.txt"), "no");
  let prefs = DEFAULT_PREFS;
  let ready = true;
  const src = {
    all: () => ready && { now: 1, live: {}, board: {}, prefs, plain: true, phone: null },
    putPrefs: (p) => (p.at < prefs.at ? { ok: false } : ((prefs = p), { ok: true })),
    status: () => ({ pid: 1 }),
  };
  const server = await listen(src, { port: 0, pageDir });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, h = {}) => fetch(base + p, { headers: h });
  const putp = (b, h = { "X-Desk": "1" }) => fetch(base + "/api/prefs", { method: "PUT", headers: h, body: typeof b === "string" ? b : JSON.stringify(b) });

  assert.deepEqual(Object.keys(await (await get("/api/all")).json()), ["now", "live", "board", "prefs", "plain", "phone"]);
  const page = await get("/");
  assert.equal(await page.text(), "<p>page</p>");
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal((await get("/app.js")).headers.get("content-type").split(";")[0], "text/javascript");
  assert.equal((await get("/nothing.css")).status, 404);
  assert.equal((await get("/..%2fsecret.txt")).status, 404);
  assert.equal((await get("/%2e%2e/secret.txt")).status, 404);

  // a page on another site that points its own name at this computer
  const bad = await new Promise((ok) => {
    import("node:http").then(({ request }) =>
      request({ host: "127.0.0.1", port: server.address().port, path: "/api/all", headers: { Host: "evil.example.com" } }, (r) => ok(r.statusCode)).end(),
    );
  });
  assert.equal(bad, 421);

  assert.equal((await putp(DEFAULT_PREFS, {})).status, 403);
  assert.equal((await putp({ ...DEFAULT_PREFS, at: 5 })).status, 200);
  assert.equal(prefs.at, 5);
  assert.equal((await putp({ ...DEFAULT_PREFS, at: 4 })).status, 409); // older loses
  assert.equal((await putp("not json")).status, 400);
  assert.equal((await putp({ ...DEFAULT_PREFS, at: 6, open: "week" })).status, 400);
  assert.equal((await putp("x".repeat(300_000))).status, 413);
  assert.equal((await fetch(base + "/api/all", { method: "POST" })).status, 404);
  ready = false;
  assert.equal((await get("/api/all")).status, 503);
  server.close();
});

test("server: hostOk and prefsOk", () => {
  for (const h of ["127.0.0.1:4791", "localhost", "LOCALHOST:1", "my-mac.tail1234.ts.net"]) assert.ok(hostOk(h), h);
  for (const h of ["", undefined, "evil.com", "127.0.0.1.evil.com", "ts.net.evil.com"]) assert.ok(!hostOk(h), String(h));
  assert.ok(prefsOk(DEFAULT_PREFS));
  assert.ok(!prefsOk({ ...DEFAULT_PREFS, pins: "x" }) && !prefsOk(null) && !prefsOk({ ...DEFAULT_PREFS, at: "now" }));
});

test("demo source keeps changed settings in memory only", async () => {
  process.env.AGENT_DESK_HOME = tmp("demo");
  const s = demoSource((now, kind) => ({ now, kind, prefs: DEFAULT_PREFS }), "crowd");
  assert.equal(s.all().kind, "crowd");
  s.putPrefs({ ...DEFAULT_PREFS, at: 3 });
  assert.equal(s.all().prefs.at, 3);
  assert.equal(load("prefs.json"), null);
});

test("command: help and unknown words, with nothing written", () => {
  const env = { ...process.env, AGENT_DESK_HOME: join(tmp("cli"), "never-made") };
  const bin = new URL("../bin/agent-desk.js", import.meta.url).pathname;
  const help = spawnSync("node", [bin, "help"], { env, encoding: "utf8" });
  assert.match(help.stdout, /agent-desk phone[\s\S]*--domain[\s\S]*agent-desk remove/);
  const bad = spawnSync("node", [bin, "bogus"], { env, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /do not know "bogus"/);
  assert.throws(() => statSync(env.AGENT_DESK_HOME));
});

test("command: status waits for a busy computer, and says at once when nothing runs", async (t) => {
  const bin = new URL("../bin/agent-desk.js", import.meta.url).pathname;
  const slow = createServer((_, res) => setTimeout(() => res.end(JSON.stringify({ app: "agent-desk", pid: 1, phone: null })), 3000));
  await new Promise((r) => slow.listen(0, "127.0.0.1", r));
  t.after(() => slow.close());
  const status = () => promisify(execFile)("node", [bin, "status"], { env: { ...process.env, AGENT_DESK_PORT: String(slow.address()?.port ?? 1) } });
  assert.match((await status()).stdout, /^Running/);
  await new Promise((r) => slow.close(r));
  assert.match((await status()).stdout, /^Not running/);
});

test("copyApp: the program and its one dependency move to the new place, nothing else", () => {
  const from = tmp("from"),
    to = join(tmp("to"), "app"),
    dep = tmp("dep");
  for (const d of ["bin", "src", "cloud", "page", "test"]) {
    mkdirSync(join(from, d));
    writeFileSync(join(from, d, "f.js"), d);
  }
  writeFileSync(join(from, "package.json"), "{}");
  writeFileSync(join(from, "secret.env"), "x");
  writeFileSync(join(dep, "index.js"), "qr");
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "old.js"), "old");
  copyApp(from, to, dep);
  const have = (f) => {
    try {
      return statSync(join(to, f)).isFile();
    } catch {
      return false;
    }
  };
  assert.ok(
    have("bin/f.js") && have("src/f.js") && have("cloud/f.js") && have("page/f.js") && have("package.json") && have("node_modules/qrcode-terminal/index.js"),
  );
  assert.ok(!have("test/f.js") && !have("secret.env") && !have("old.js"));
});

test("run: a chat at work all day stays far below the free plan, and its end is sent at once", async (t) => {
  process.env.AGENT_DESK_HOME = join(tmp("rate"), "desk");
  save("cloud.json", { address: "desk.test", key: newKey() });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 });
  const puts = [];
  let work = true,
    n = 0;
  const { stop } = await run({
    port: 0,
    collect: async () => ({ live: { at: Date.now(), chats: [{ run: work }] }, board: { at: Date.now(), n: work ? ++n : n } }),
    fetch: async (url, init) => {
      if (init.method === "PUT") puts.push(url.split("/").pop());
      return new Response('{"boxes":{}}');
    },
  });
  t.after(stop);
  const after = async (ms) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  await after(0);
  assert.deepEqual(puts, ["live", "board"]);
  for (let s = 0; s < 3600; s += 8) await after(8000);
  const hour = puts.length;
  assert.ok(hour * 24 < 9000 && hour * 24 > 7000, `${hour * 24} rows a day`);
  puts.length = 0;
  await after(8000);
  puts.length = 0;
  work = false;
  n++;
  await after(8000);
  assert.deepEqual(puts, ["live", "board"]);
});
