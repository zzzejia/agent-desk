// The local page, the collecting loop, and the sending to the phone.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { link, why } from "./send.js";
import { ensure, load, loadState, log, save } from "./store.js";

export const PORT = Number(process.env.AGENT_DESK_PORT) || 4791; // the variable is for tests
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};
const HEAD = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
};
export const DEFAULT_PREFS = { v: 1, at: 0, open: "now", dollars: true, pins: [], projects: {}, chats: {} };

// A web page on another site must not be able to talk to this server (DNS rebinding).
export const hostOk = (h = "") => {
  const name = h.toLowerCase().replace(/:\d+$/, "");
  return name === "127.0.0.1" || name === "localhost" || name.endsWith(".ts.net");
};

export function prefsOk(p) {
  return (
    p &&
    typeof p === "object" &&
    Number.isFinite(p.at) &&
    (p.open === "now" || p.open === "days") &&
    typeof p.dollars === "boolean" &&
    Array.isArray(p.pins) &&
    p.pins.length <= 200 &&
    p.projects &&
    typeof p.projects === "object" &&
    p.chats &&
    typeof p.chats === "object"
  );
}

const send = (res, status, body, type = "application/json") => {
  res.writeHead(status, { ...HEAD, "Content-Type": type, "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

// source = { all(): the /api/all answer or null, putPrefs(p): {ok, prefs?}, status() }
export function listen(source, { port = PORT, pageDir = join(ROOT, "page") } = {}) {
  const server = createServer(async (req, res) => {
    try {
      if (!hostOk(req.headers.host)) return send(res, 421, { error: "wrong host" });
      const { pathname } = new URL(req.url, "http://127.0.0.1");
      if (pathname === "/api/all" && req.method === "GET") {
        const all = source.all();
        return all ? send(res, 200, all) : send(res, 503, { error: "starting" });
      }
      if (pathname === "/api/status" && req.method === "GET") return send(res, 200, source.status());
      if (pathname === "/api/prefs" && req.method === "PUT") {
        if (req.headers["x-desk"] !== "1") return send(res, 403, { error: "missing X-Desk header" });
        let size = 0;
        const chunks = [];
        for await (const c of req) {
          if ((size += c.length) > 200_000) return send(res, 413, { error: "too big" });
          chunks.push(c);
        }
        let p;
        try {
          p = JSON.parse(Buffer.concat(chunks));
        } catch {
          return send(res, 400, { error: "not json" });
        }
        if (!prefsOk(p)) return send(res, 400, { error: "bad settings" });
        const r = source.putPrefs(p);
        return send(res, r.ok ? 200 : 409, r);
      }
      if (pathname.startsWith("/api/") || (req.method !== "GET" && req.method !== "HEAD")) return send(res, 404, { error: "not found" });
      const file = normalize(join(pageDir, decodeURIComponent(pathname === "/" ? "/index.html" : pathname)));
      if (!file.startsWith(pageDir + sep)) return send(res, 404, { error: "not found" });
      send(res, 200, await readFile(file), TYPES[extname(file)] || "application/octet-stream");
    } catch (e) {
      send(res, e.code === "ENOENT" || e.code === "EISDIR" ? 404 : 500, { error: e.code === "ENOENT" ? "not found" : "failed" });
    }
  });
  return new Promise((ok, no) => {
    server.once("error", no);
    server.listen(port, "127.0.0.1", () => ok(server));
  });
}

// The page with made-up data. Nothing is read, nothing is saved.
export function demoSource(demo, kind) {
  let prefs = null;
  return {
    all: () => {
      const a = demo(Date.now(), kind);
      return prefs ? { ...a, prefs } : a;
    },
    putPrefs: (p) => ((prefs = p), { ok: true }),
    status: () => ({ demo: kind }),
  };
}

// What `agent-desk run` does: collect, serve, send.
export async function run({ port = PORT, home = homedir(), collect, pageDir, fetch } = {}) {
  collect ??= (await import("./collect.js")).collect;
  ensure();
  const state = loadState();
  let prefs = load("prefs.json", DEFAULT_PREFS);
  let doc = null,
    cloud = null,
    tie = null,
    tieId = "",
    remoteAt = 0,
    lastPull = 0,
    sent = "",
    liveAt = 0,
    boardAt = 0,
    savedState = "",
    lastSend = null;
  const started = Date.now();
  const busy = () => !!doc?.live?.chats?.some((c) => c.run);

  async function pullPrefs() {
    lastPull = Date.now();
    const remote = await tie.prefs();
    remoteAt = remote?.at ?? 0;
    if (remote && !remote.doc) {
      // nobody can open that box any more, and the Worker refuses older settings
      prefs = { ...prefs, at: Math.max(Date.now(), remote.at + 1) };
      save("prefs.json", prefs);
    } else if (remote && remote.at > prefs.at && prefsOk(remote.doc)) {
      prefs = remote.doc;
      save("prefs.json", prefs);
    }
  }

  async function pushPrefs() {
    const { at } = prefs;
    try {
      await tie.put("prefs", prefs);
      remoteAt = at;
    } catch (e) {
      if (e.message !== "409") throw e;
      await pullPrefs(); // the phone's are newer
    }
  }

  async function sync() {
    cloud = load("cloud.json");
    if (!cloud) return (tie = null);
    const id = cloud.address + cloud.key;
    if (id !== tieId) {
      tie = link(cloud, fetch);
      tieId = id;
      remoteAt = 0;
      lastPull = 0;
      sent = "";
      liveAt = 0;
    }
    // Every send is a database row, and all apps on the account share 100,000 a day. A chat that just ended is sent at once.
    if (busy() && Date.now() - liveAt < 15_000) return;
    liveAt = Date.now();
    try {
      await tie.put("live", doc.live);
      const board = JSON.stringify({ ...doc.board, at: 0 });
      if (board !== sent && (!sent || !busy() || Date.now() - boardAt >= 30_000)) {
        boardAt = Date.now();
        await tie.put("board", doc.board);
        sent = board;
      }
      if (Date.now() - lastPull >= 30_000) await pullPrefs();
      if (prefs.at > remoteAt) await pushPrefs();
      if (lastSend?.ok === false) log("sending works again");
      lastSend = { at: Date.now(), ok: true };
    } catch (e) {
      if (lastSend?.ok !== false) log(`sending failed: ${why(e)}`);
      lastSend = { at: Date.now(), ok: false, error: why(e) };
    }
  }

  async function cycle() {
    try {
      doc = await collect({ home, now: Date.now(), state, prefs });
      const s = JSON.stringify(state);
      if (s !== savedState) {
        save("state.json", state);
        savedState = s;
      }
    } catch (e) {
      log(`reading failed: ${e.message}`);
    }
    if (doc) await sync();
    timer = setTimeout(cycle, busy() ? 8_000 : 30_000);
  }
  let timer;

  const source = {
    all: () => doc && { now: Date.now(), live: doc.live, board: doc.board, prefs, plain: true, phone: cloud?.address ?? null },
    putPrefs(p) {
      if (p.at < prefs.at) return { ok: false, error: "newer settings exist", prefs };
      prefs = p;
      save("prefs.json", prefs);
      lastPull = Date.now();
      if (tie) pushPrefs().catch((e) => log(`sending settings failed: ${why(e)}`));
      return { ok: true };
    },
    status: () => ({ app: "agent-desk", pid: process.pid, started, phone: cloud?.address ?? null, lastSend, tools: doc?.board?.tools ?? null }),
  };
  cloud = load("cloud.json");
  const server = await listen(source, { port, pageDir });
  log(`running on port ${port}`);
  cycle();
  const stop = () => {
    clearTimeout(timer);
    server.close();
    try {
      save("state.json", state);
    } catch {}
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  return {
    server,
    stop: () => {
      clearTimeout(timer);
      server.close();
    },
  };
}
