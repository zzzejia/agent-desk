// Talks to the person's own Worker. Everything that leaves is a locked box.
import { derive, lock, unlock } from "./crypto.js";

export function link({ address, key }, f = globalThis.fetch) {
  const { lockKey, word } = derive(key);
  const base = /^https?:\/\//.test(address) ? address : `https://${address}`;
  const call = async (path, init) => {
    const r = await f(base + path, {
      ...init,
      headers: { Authorization: `Bearer ${word}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };
  return {
    put: (name, doc) => call(`/api/box/${name}`, { method: "PUT", body: JSON.stringify({ at: doc.at, body: lock(lockKey, name, doc) }) }),
    // The settings as the phone last left them, or null when it never wrote any.
    // doc is null when they were locked with the key from before --new-key.
    async prefs() {
      const { boxes } = await call("/api/all");
      if (!boxes.prefs) return null;
      let doc = null;
      try {
        doc = unlock(lockKey, "prefs", boxes.prefs.body);
      } catch {}
      return { at: boxes.prefs.at, doc };
    },
  };
}

// Words for the number a failed send ends with.
export const why = (e) =>
  ({
    401: "the phone link no longer fits this computer (it was made with a new key)",
    413: "the data is too big for the Worker",
    429: "today's free database use of your Cloudflare account is used up (all its apps share it); it starts again at midnight UTC",
    500: "the Worker could not use its database",
  })[e.message] || (/^\d+$/.test(e.message) ? `the Worker answered ${e.message}` : "no network, or the Worker is not answering");
