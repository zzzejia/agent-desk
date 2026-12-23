import { open, readdir } from "node:fs/promises";

const CHUNK = 1 << 20;

// Feeds every whole line added to a file since the last call to `onLine(state, line)`, line a Buffer.
// `mark` is the caller's note on the file ({at, ino, head, state}); it starts empty and is updated in place.
// A file that is new, shorter or replaced starts again from its first line with a fresh `state` from `make()`.
// A last line without its newline is left for the next call, unless it is already complete JSON.
export async function follow(path, mark, make, onLine) {
  const fh = await open(path, "r");
  try {
    const { size, ino } = await fh.stat();
    const head = Buffer.alloc(Math.min(64, size));
    await fh.read(head, 0, head.length, 0);
    const first = head.toString("latin1");
    if (!mark.state || mark.ino !== ino || size < mark.at || mark.head !== first) {
      Object.assign(mark, { state: make(), at: 0, ino, head: first });
    }
    let pos = mark.at;
    let rest = Buffer.alloc(0);
    for (;;) {
      const want = Math.min(CHUNK, size - pos - rest.length); // what the file held when we looked; the rest is for next time
      if (want <= 0) break;
      const buf = Buffer.allocUnsafe(want);
      const { bytesRead } = await fh.read(buf, 0, want, pos + rest.length);
      if (!bytesRead) break;
      const chunk = rest.length ? Buffer.concat([rest, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      let from = 0;
      for (let nl; (nl = chunk.indexOf(10, from)) >= 0; from = nl + 1) feed(mark.state, chunk.subarray(from, nl), onLine);
      pos += from;
      rest = chunk.subarray(from);
      if (rest.length < chunk.length) rest = Buffer.from(rest); // let the big chunk go
    }
    if (rest.length && rest[rest.length - 1] === 125 && complete(rest)) {
      feed(mark.state, rest, onLine);
      pos += rest.length;
    }
    mark.at = pos;
  } finally {
    await fh.close();
  }
}

function feed(state, line, onLine) {
  if (!line.length) return;
  try {
    onLine(state, line);
  } catch {
    // a line this reader does not know is skipped, never fatal
  }
}

function complete(buf) {
  try {
    JSON.parse(buf.toString());
    return true;
  } catch {
    return false;
  }
}

// Runs fn over items, at most n at a time.
export async function each(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

// ---- small text helpers the readers share
export const one = (text, max) => {
  const s = String(text ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
};

export const plain = (text) =>
  one(String(text ?? "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/```[\s\S]*?```|<[^>\n]{1,80}>|[*`#>|]|^\s*(?:[-•]|\d+[.)])\s+/gm, " "), 1e6);

export const sentence = (text, max = 200) => {
  const first = plain(text).split(/(?<=[.!?。！？])\s+|(?<=[。！？])/)[0];
  return one(first, max) || null;
};

// The question a message ends with, else "".
export const question = (text) => {
  const last = plain(String(text ?? "").trim().split(/\n\s*\n/).pop());
  return /[?？]["”’)*_\s]*$/.test(last) ? last.split(/(?<=[.!。！])\s*/).pop() || last : "";
};

// [finished steps, all steps, the current one] from [{text, status}], or null when the chat keeps no list.
export const stepsOf = (list, run) => {
  if (!list.length) return null;
  const now = run ? list.find((s) => s.status === "in_progress") : null;
  return [list.filter((s) => s.status === "completed").length, list.length, one(now?.text, 160)];
};

// A directory listing; a missing folder is an empty one, anything else (no permission) is an error.
export const ls = (path, opt) => readdir(path, { withFileTypes: true, ...opt }).catch((e) => (e.code === "ENOENT" || e.code === "ENOTDIR" ? [] : Promise.reject(e)));

// The first words a person typed, from the content of a user line. null when it is something an app wrote.
export const typed = (content) => {
  let text = typeof content === "string" ? content : (content ?? []).filter((b) => b?.type === "text" || b?.type === "input_text").map((b) => b.text).join("\n");
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  text = /^<channel [^>]*>([\s\S]*?)<\/channel>/.exec(text)?.[1].trim() ?? text.split("## My request for Codex:").pop().trim();
  return !text || /^(<|Caveat:|This session is being continued|# AGENTS\.md|Base directory for this skill|\[Request interrupted)/.test(text) ? null : one(text, 80);
};
