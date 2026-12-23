import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const sha = (text) => createHash("sha256").update(String(text)).digest("hex").slice(0, 16);
export const norm = (name) => String(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const readable = (name) => {
  const s = String(name).replace(/[-_\s]+/g, " ").trim();
  return s.slice(0, 1).toUpperCase() + s.slice(1);
};

// Cuts every ring of chats that name each other as the one that started them: the one that began first stays the parent.
export function acyclic(items) {
  const by = new Map(items.map((c) => [c.id, c]));
  for (const c of [...items].sort((a, b) => (a.start ?? 0) - (b.start ?? 0))) {
    const seen = new Set([c]);
    for (let p = by.get(c.up); p; p = by.get(p.up)) {
      if (p === c) c.up = null;
      if (seen.has(p)) break;
      seen.add(p);
    }
  }
  return items;
}

const found = new Map();
const TEMP = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const project = (path, git = false) => ({ id: "f-" + sha(path).slice(0, 10), name: readable(basename(path)), root: path, git });

// The project a folder belongs to: its git repository (a worktree belongs to its main repository), else the folder itself.
// null for the places that are no project: home, Desktop, Documents, Downloads and temporary folders.
export function where(cwd, home) {
  if (!cwd) return null;
  const key = cwd + "\n" + home;
  if (!found.has(key)) found.set(key, look(resolve(cwd), resolve(home)));
  return found.get(key);
}

function look(cwd, home) {
  const plain = new Set([home, ...["Desktop", "Documents", "Downloads"].map((d) => join(home, d))]);
  const there = cwd.replaceAll("\\", "/");
  const inside = (dir) => there === dir || there.startsWith(dir + "/");
  // a folder under home is a project even when home itself is a temporary one (a test)
  if (plain.has(cwd) || (!inside(home.replaceAll("\\", "/")) && [...TEMP, tmpdir()].some((t) => inside(t.replaceAll("\\", "/"))))) return null;
  for (let d = cwd; d !== dirname(d) && d !== home; d = dirname(d)) {
    const git = join(d, ".git");
    if (isDir(git)) return project(d, true);
    try {
      const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, "utf8"))?.[1].replaceAll("\\", "/") ?? "";
      const main = /^(.*)\/\.git\/worktrees\//.exec(gitdir)?.[1];
      return project(main && main !== home.replaceAll("\\", "/") ? main : d, true);
    } catch {
      // no .git here
    }
  }
  const claude = /^(.+?)\/\.claude\/worktrees\/[^/]+/.exec(there)?.[1];
  if (claude && claude !== home.replaceAll("\\", "/")) return project(claude, true);
  const codex = /\/\.codex\/worktrees\/[^/]+\/([^/]+)/.exec(there)?.[1];
  if (codex) return { id: "f-" + sha("name:" + norm(codex)).slice(0, 10), name: readable(codex), root: null, git: false };
  return project(cwd);
}
