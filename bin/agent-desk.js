#!/usr/bin/env node
import { chmodSync, existsSync, lstatSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as autostart from "../src/autostart.js";
import * as cloud from "../src/cloud.js";
import { PORT, demoSource, listen, run } from "../src/server.js";
import { copyApp, ensure, foreign, home, load, log, path, wipe } from "../src/store.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO = "github:zzzejia/agent-desk#main";
const say = (s = "") => console.log(s);
const HELP = `agent-desk: a phone page for your coding agents

  agent-desk                  set up and start it (run it through npx the first time)
  agent-desk phone            put it on your phone: deploy to your Cloudflare account, show the QR code
        --domain desk.example.com   use your own domain (it must be on that Cloudflare account)
        --name my-desk              name the Worker something else (default agent-desk)
        --new-key                   lock out phones that were paired before
  agent-desk status           is it running, is the phone page reachable
  agent-desk stop | start     stop it until you next log in, or start it again
  agent-desk update           get the newest version
  agent-desk remove           take it all away, also from Cloudflare
  agent-desk run              what the start-with-the-computer entry runs (keep it open if you have none)
  agent-desk demo [kind]      the page with made-up data; nothing is read (full, empty, one, crowd, quiet, long, notools)`;

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`agent-desk needs Node 22.18 or newer (this is ${process.versions.node}). Get it at https://nodejs.org and run this again.`);
  process.exit(1);
}

const args = process.argv.slice(2);
const cmd = args[0] && !args[0].startsWith("-") ? args.shift() : "setup";
const flag = (n) => args.includes(`--${n}`);
const value = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};

// One question. A yes/no default makes it a yes/no; no keyboard means the default.
async function ask(q, def) {
  if (!process.stdin.isTTY) return def ?? "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(q)).trim().toLowerCase();
  rl.close();
  return typeof def === "boolean" ? (a ? a[0] === "y" : def) : a;
}
const deps = { say, ask, wr: cloud.wr, fetch: globalThis.fetch, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

const status = async (ms = 2000) => {
  try {
    const s = await (await fetch(`http://127.0.0.1:${PORT}/api/status`, { signal: AbortSignal.timeout(ms) })).json();
    return s.app === "agent-desk" ? s : null; // something else may be on this port
  } catch {
    return null;
  }
};
const plan = () => autostart.plan({ entry: join(path("app"), "bin", "agent-desk.js") });

async function phone() {
  const r = await cloud.phone({ name: value("name"), domain: value("domain"), newKey: flag("new-key"), yes: flag("yes") }, deps);
  if (r.ok) await cloud.show(r.address, r.key, say);
  return r.ok;
}

async function setup() {
  say("Setting up agent-desk...");
  const others = foreign();
  if (others.length) {
    say(`${home()} holds files that agent-desk did not make (${others.slice(0, 3).join(", ")}). Nothing was changed. Point AGENT_DESK_HOME at an empty folder.`);
    return (process.exitCode = 1);
  }
  ensure();
  const app = path("app");
  if (ROOT !== app) {
    let dep;
    try {
      dep = dirname(createRequire(import.meta.url).resolve("qrcode-terminal/package.json"));
    } catch {
      say("(Could not find the QR code library; the phone step will show a link only.)");
    }
    copyApp(ROOT, app, dep);
  }
  const launcher = path("agent-desk");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${join(app, "bin", "agent-desk.js")}" "$@"\n`);
  chmodSync(launcher, 0o755);
  const bin = join(homedir(), ".local", "bin");
  if (existsSync(bin) && (process.env.PATH || "").split(":").includes(bin)) {
    const link = join(bin, "agent-desk");
    if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync(launcher, link);
  }

  const p = plan();
  if (!p) say(`\nThis computer has no start-with-the-computer support here. Keep this running in a terminal: ${launcher} run`);
  const ok = p && autostart.install(p);
  if (p && !ok && (process.exitCode = 1)) say(`\nCould not start it with the computer, so nothing is running now. Run it by hand: ${launcher} run`);
  let up = null;
  for (let i = 0; i < 40 && ok && !(up = await status()); i++) await deps.sleep(500);
  const page = `http://127.0.0.1:${PORT}`;
  if (up) {
    say(`\nIt is running. Your page: ${page}`);
    if (process.stdout.isTTY)
      spawn(process.platform === "darwin" ? "open" : "xdg-open", [page], { stdio: "ignore", detached: true })
        .on("error", () => {})
        .unref();
  } else if (ok && (process.exitCode = 1)) say(`\nIt did not answer yet. Check ${path("log.txt")} or run: ${launcher} status`);

  if (load("cloud.json")) {
    say("\nUpdating your phone page too...");
    if (!(await phone())) process.exitCode = 1;
  } else if (ok && process.stdin.isTTY && (await ask("\nPut it on your phone too? It is locked on this computer first, then sent to your own Cloudflare account. [Y/n] ", true))) {
    if (!(await phone())) process.exitCode = 1;
  } else say(`\nLater: ${launcher} phone`);
  const onPath = existsSync(join(bin, "agent-desk"));
  say(`\nCommands: ${onPath ? "agent-desk" : launcher} status | phone | stop | update | remove`);
}

async function stopIt(quiet) {
  const p = plan();
  if (p) autostart.stop(p);
  const s = await status();
  if (s?.pid) process.kill(s.pid, "SIGTERM");
  if (!quiet) say(s || p ? "Stopped until you next log in. Start it again with: agent-desk start" : "It was not running.");
}

async function statusCmd() {
  const s = await status(20_000); // a stopped one refuses at once; only a very busy computer takes long
  if (!s) return say("Not running. Start it with: agent-desk start");
  say(`Running. Your page: http://127.0.0.1:${PORT}`);
  if (!s.phone) say("Phone: not set up. Run: agent-desk phone");
  else
    say(
      `Phone: https://${s.phone}${s.lastSend ? (s.lastSend.ok ? ` (sent ${Math.round((Date.now() - s.lastSend.at) / 1000)} s ago)` : `, last send failed: ${s.lastSend.error}`) : ""}`,
    );
  for (const t of s.tools || []) say(`  ${t.id}: ${t.found ? (t.error ? `found, but ${t.error}` : "found") : "not found on this computer"}`);
}

async function remove() {
  const c = load("cloud.json");
  const p = plan();
  say("This takes away:");
  if (p && existsSync(p.file)) say(`  - the start-with-the-computer entry (${p.file})`);
  say(`  - from ${home()}: the program copy, your settings, your saved totals and the phone key`);
  if (c) say(`  - on your Cloudflare account: the Worker "${c.worker}" and its database (your phone page and the data on it)`);
  say("It never touches the files of your coding agents.");
  if (!flag("yes") && !(await ask("Remove all of this? [y/N] ", false))) return say("Nothing was removed.");
  await stopIt(true);
  if (p) autostart.uninstall(p);
  const left = c ? await cloud.unphone({}, deps) : [];
  const bin = join(homedir(), ".local", "bin", "agent-desk");
  try {
    if (readlinkSync(bin) === path("agent-desk")) rmSync(bin);
  } catch {}
  wipe();
  say("\nRemoved.");
  if (left.length)
    say(`Not removed from Cloudflare: ${left.join(" and ")}. Delete them at https://dash.cloudflare.com (Workers & Pages, and Storage & Databases, D1).`);
}

async function main() {
  if (flag("help") || args.includes("-h") || cmd === "help") return say(HELP);
  if (cmd === "setup") return setup();
  if (cmd === "phone") return process.exit((await phone()) ? 0 : 1);
  if (cmd === "status") return statusCmd();
  if (cmd === "stop") return stopIt();
  if (cmd === "start") {
    const p = plan();
    return say(p && autostart.install(p) ? "Started." : `Cannot start it for you here. Keep this open: ${path("agent-desk")} run`);
  }
  if (cmd === "update") return spawn("npx", ["--yes", "--prefer-online", REPO, "setup"], { stdio: "inherit" }).on("close", (c) => process.exit(c ?? 1));
  if (cmd === "remove") return remove();
  if (cmd === "run") {
    try {
      await run();
    } catch (e) {
      const why = e.code === "EADDRINUSE" ? `Port ${PORT} is busy. agent-desk is probably already running: agent-desk status` : `Could not start: ${e.message}`;
      log(why);
      say(why);
      process.exit(1);
    }
    return;
  }
  if (cmd === "demo") {
    const { demo } = await import("../src/demo.js");
    const port = PORT + 1;
    await listen(demoSource(demo, args[0] || "full"), { port });
    return say(`The page with made-up data: http://127.0.0.1:${port}  (Ctrl-C to stop; nothing is read or saved)`);
  }
  say(`I do not know "${cmd}".\n\n${HELP}`);
  process.exit(1);
}
main().catch((e) => {
  console.error(`Something went wrong: ${e.message}`);
  process.exit(1);
});
