// The lock on the boxes the computer and the phone share (docs/how-it-works.md). A plain module without the page:
// the same file runs in Node 22 and in Safari 17. Everything here is async, because WebCrypto and streams are.
// K (32 bytes) -> HKDF-SHA256 (empty salt) -> a lock key (info "agent-desk box") and a sign-in word (info "agent-desk door").
// A box is base64( nonce(12) + AES-256-GCM( gzip(JSON) ) ) with the box name as additional data.
const enc = new TextEncoder();
const dec = new TextDecoder();
const { subtle } = globalThis.crypto;

export const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const b64url = (bytes) => b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const unb64url = (s) => unb64(s.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (s.length % 4)) % 4));

const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

/** K bytes -> { box: CryptoKey, door: the sign-in word as base64url } */
export async function keys(K) {
  const base = await subtle.importKey("raw", K, "HKDF", false, ["deriveKey", "deriveBits"]);
  const how = (info) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode(info) });
  const box = await subtle.deriveKey(how("agent-desk box"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const door = b64url(new Uint8Array(await subtle.deriveBits(how("agent-desk door"), base, 256)));
  return { box, door };
}

/** An object -> the base64 text of its box. */
export async function lock({ box }, name, object) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const packed = await through(enc.encode(JSON.stringify(object)), new CompressionStream("gzip"));
  const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(name) }, box, packed));
  const out = new Uint8Array(12 + sealed.length);
  out.set(iv);
  out.set(sealed, 12);
  return b64(out);
}

/** The base64 text of a box -> the object. Throws when the key or the name is wrong. */
export async function unlock({ box }, name, text) {
  const raw = unb64(text);
  const packed = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: enc.encode(name) }, box, raw.subarray(12)));
  return JSON.parse(dec.decode(await through(packed, new DecompressionStream("gzip"))));
}
