// Where the program keeps its own files. It never writes anywhere else.
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const home = () => process.env.AGENT_DESK_HOME || join(homedir(), ".agent-desk");
export const path = (...p) => join(home(), ...p);

export function ensure() {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  chmodSync(home(), 0o700);
}

const OURS = ["app", "deploy", "agent-desk", "state.json", "state.json.bad", "prefs.json", "cloud.json", "log.txt"];
const mine = (f) => (f === "app" ? existsSync(path("app", "bin", "agent-desk.js")) : f === ".DS_Store" || OURS.includes(f.replace(/\.tmp$/, "")));

// What is in the folder that this program did not write. AGENT_DESK_HOME could point anywhere.
export function foreign() {
  return existsSync(home()) ? readdirSync(home()).filter((f) => !mine(f)) : [];
}

// Takes away only what this program wrote, and the folder when nothing else is in it.
export function wipe() {
  for (const f of OURS) if (mine(f)) for (const x of [f, f + ".tmp"]) rmSync(path(x), { recursive: true, force: true });
  rmSync(path(".DS_Store"), { force: true });
  if (existsSync(home()) && !readdirSync(home()).length) rmdirSync(home());
}

export function load(name, fallback = null) {
  try {
    return JSON.parse(readFileSync(path(name), "utf8"));
  } catch {
    return fallback;
  }
}

// The saved totals cannot be rebuilt (the agents delete old files), so a file that does not read is kept aside, never written over.
export function loadState() {
  const s = load("state.json", undefined);
  if (s && typeof s === "object" && !Array.isArray(s)) return s;
  if (existsSync(path("state.json"))) {
    try {
      renameSync(path("state.json"), path("state.json.bad"));
      log("state.json could not be read; kept as state.json.bad and started again");
    } catch {}
  }
  return {};
}

// Write to a side file, then rename, so a crash never leaves half a file.
export function save(name, obj, mode = 0o600) {
  ensure();
  const to = path(name),
    tmp = to + ".tmp";
  writeFileSync(tmp, JSON.stringify(obj), { mode });
  renameSync(tmp, to);
}

// Short lines, no chat text. Kept under 100 KB.
export function log(line) {
  try {
    ensure();
    const f = path("log.txt");
    try {
      if (statSync(f).size > 100_000) truncateSync(f, 0);
    } catch {}
    appendFileSync(f, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch {}
}

// npx runs the program from a temporary folder, so it copies itself (and its one
// dependency, when it can be found) to where it will live.
export function copyApp(from, to, dep) {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const f of ["bin", "src", "cloud", "page", "package.json", "LICENSE"])
    if (existsSync(join(from, f))) cpSync(join(from, f), join(to, f), { recursive: true });
  if (dep) cpSync(dep, join(to, "node_modules", "qrcode-terminal"), { recursive: true });
}
