// The locked boxes. Same recipe as the page (docs/how-it-works.md):
// K (32 bytes) -> HKDF-SHA256 -> a lock key and a sign-in word. A box is
// base64( nonce(12) + AES-256-GCM( gzip(JSON) ) ), the box name as additional data.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

export const b64u = (buf) => Buffer.from(buf).toString("base64url");
export const newKey = () => b64u(randomBytes(32));

export function derive(k) {
  const raw = Buffer.from(k, "base64url");
  if (raw.length !== 32) throw new Error("The key is not 32 bytes");
  const h = (info) => Buffer.from(hkdfSync("sha256", raw, Buffer.alloc(0), info, 32));
  return { lockKey: h("agent-desk box"), word: b64u(h("agent-desk door")) };
}

// What the Worker keeps: a hash of the sign-in word, never the word.
export const door = (word) => createHash("sha256").update(word).digest("hex");

export function lock(lockKey, name, obj) {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", lockKey, nonce).setAAD(Buffer.from(name));
  const body = Buffer.concat([c.update(gzipSync(JSON.stringify(obj))), c.final(), c.getAuthTag()]);
  return Buffer.concat([nonce, body]).toString("base64");
}

export function unlock(lockKey, name, text) {
  const raw = Buffer.from(text, "base64");
  const d = createDecipheriv("aes-256-gcm", lockKey, raw.subarray(0, 12)).setAAD(Buffer.from(name));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(gunzipSync(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()])));
}
