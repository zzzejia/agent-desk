// Runs on the person's own Cloudflare account. It holds three locked boxes and
// cannot read them: the key never comes here, only a hash of the sign-in word.
// It also delivers the page itself, so whoever runs this Worker could change the page: the person trusts their own account and Cloudflare for that.
const HEAD = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
};
const MAX = 1_500_000;
const NAMES = ["live", "board", "prefs"];
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

function reply(status, obj) {
  return new Response(JSON.stringify(obj), { status, headers: { ...HEAD, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

// Both sides are SHA-256 hex of the same length, so this compares in constant time.
async function allowed(request, env) {
  const m = /^Bearer (.{1,200})$/.exec(request.headers.get("Authorization") || "");
  if (!m || !env.DOOR) return false;
  const a = await sha(m[1]),
    b = String(env.DOOR);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % b.length);
  return diff === 0;
}

// The table is made by the first write that misses it, so a normal call is one query and reading never writes.
const MAKE = "CREATE TABLE IF NOT EXISTS boxes (name TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL)";
async function query(db, stmt, write) {
  try {
    return await stmt.all();
  } catch (e) {
    if (!/no such table/i.test(String(e?.message ?? e))) throw e;
    return write ? (await db.batch([db.prepare(MAKE), stmt]))[1] : { results: [] };
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) {
      const r = await env.ASSETS.fetch(request);
      const out = new Response(r.body, r);
      for (const [k, v] of Object.entries(HEAD)) out.headers.set(k, v);
      return out;
    }
    if (!(await allowed(request, env))) return reply(401, { error: "sign in" });
    try {
      if (pathname === "/api/all" && request.method === "GET") {
        const { results } = await query(env.DB, env.DB.prepare("SELECT name, at, body FROM boxes"));
        const boxes = {};
        for (const r of results) boxes[r.name] = { at: r.at, body: r.body };
        return reply(200, { now: Date.now(), boxes });
      }
      const name = pathname.startsWith("/api/box/") ? pathname.slice(9) : "";
      if (!NAMES.includes(name)) return reply(404, { error: "not found" });
      if (request.method !== "PUT") return reply(405, { error: "use PUT" });
      if (Number(request.headers.get("Content-Length")) > MAX) return reply(413, { error: "too big" });
      const text = await request.text();
      if (text.length > MAX) return reply(413, { error: "too big" });
      let box;
      try {
        box = JSON.parse(text);
      } catch {
        return reply(400, { error: "not json" });
      }
      if (!Number.isSafeInteger(box?.at) || typeof box.body !== "string" || !/^[A-Za-z0-9+/=]*$/.test(box.body)) return reply(400, { error: "bad box" });
      // Older settings are refused, so two devices never undo each other. The same time again is a repeat after a lost answer.
      const sql =
        "INSERT INTO boxes (name, at, body) VALUES (?1, ?2, ?3) ON CONFLICT(name) DO UPDATE SET at = excluded.at, body = excluded.body" +
        (name === "prefs" ? " WHERE excluded.at >= boxes.at" : "");
      const r = await query(env.DB, env.DB.prepare(sql).bind(name, box.at, box.body), true);
      return r.meta?.changes === 0 ? reply(409, { ok: false, error: "newer settings exist" }) : reply(200, { ok: true });
    } catch (e) {
      if (/daily row/i.test(String(e?.message ?? e))) return reply(429, { error: "daily limit" }); // the free plan's day is used up
      return reply(500, { error: "database" });
    }
  },
};
