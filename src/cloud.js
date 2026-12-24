// Puts the Worker on the person's own Cloudflare account, through wrangler.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { door, derive, newKey } from "./crypto.js";
import { load, path, save } from "./store.js";

export const WRANGLER = "wrangler@4.177.0"; // 4.45 or newer makes the D1 database by itself
export const TAG = "agent-desk"; // marks Workers that this program made
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DASH = "https://dash.cloudflare.com";

// Runs wrangler through npx. capture: read its answer. Otherwise the person sees it
// (so its own login and questions work) and only its error text is kept for us.
export function wr(args, { cwd, env = {}, capture = false } = {}) {
  return new Promise((done) => {
    const c = spawn("npx", ["--yes", WRANGLER, ...args], {
      cwd,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", ...env },
      stdio: capture ? ["ignore", "pipe", "pipe"] : ["inherit", "inherit", "pipe"],
    });
    let out = "",
      err = "";
    c.stdout?.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => {
      err += d;
      if (!capture) process.stderr.write(d);
    });
    c.on("error", (e) => done({ code: 127, out, err: err + e.message }));
    c.on("close", (code) => done({ code, out, err }));
  });
}

// Plain words for the usual ways wrangler fails.
export function explain(text) {
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network|getaddrinfo/i.test(text))
    return "Cannot reach Cloudflare. Check your internet connection and run this again.";
  if (/npm (error|ERR!)/.test(text))
    return "npm could not fetch Cloudflare's own tool (an earlier download may have been cut off). Delete the folder ~/.npm/_npx, which only holds downloaded copies, and run this again.";
  if (/workers\.dev subdomain/i.test(text))
    return `Your Cloudflare account has no workers.dev name yet. Pick one at ${DASH}/?to=/:account/workers/onboarding (free), then run this again.`;
  if (/domain|zone/i.test(text))
    return "Cloudflare did not accept that domain. It must be added to this Cloudflare account first. Leave out --domain to use the free workers.dev address.";
  if (/verify.{0,20}email|email.{0,20}verif/i.test(text))
    return "Cloudflare wants you to verify your email address first. Check your inbox, then run this again.";
  if (/authenticat|not logged in|10000|API token/i.test(text)) return "Cloudflare did not accept the login. Run `npx wrangler login` and then this again.";
  return "Cloudflare stopped with the message above. Run this again; if it keeps failing, open an issue and paste that message (it holds no key).";
}

const UNREADABLE = "Cloudflare's tool gave an answer that agent-desk cannot read, so nothing was changed. Run `agent-desk update` and try again.";

const tried = (dir, name) => {
  try {
    return JSON.parse(readFileSync(join(dir, "wrangler.json"), "utf8")).name === name;
  } catch {
    return false;
  }
};

// Writes the folder wrangler deploys from. Keeps the database id wrangler wrote last time.
export function prepare({ dir, name, word, domain = null, root = ROOT }) {
  mkdirSync(dir, { recursive: true });
  let was = null;
  try {
    was = JSON.parse(readFileSync(join(dir, "wrangler.json"), "utf8"));
  } catch {}
  const conf = JSON.parse(readFileSync(join(root, "cloud", "wrangler.json"), "utf8"));
  conf.name = name;
  conf.vars.DOOR = door(word);
  conf.d1_databases[0].database_name = name;
  const kept = was?.d1_databases?.[0];
  if (kept?.database_name === name && kept.database_id) conf.d1_databases[0].database_id = kept.database_id;
  if (domain) conf.routes = [{ pattern: domain, custom_domain: true }];
  cpSync(join(root, "cloud", "worker.js"), join(dir, "worker.js"));
  rmSync(join(dir, "public"), { recursive: true, force: true });
  cpSync(join(root, "page"), join(dir, "public"), { recursive: true });
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify(conf, null, 2));
}

// wrangler may print a notice before its JSON
const jsonOf = (s) => {
  const i = s.search(/[{[]/);
  try {
    return JSON.parse(i < 0 ? s : s.slice(i));
  } catch {
    return null;
  }
};

// Ready means it takes this key: after an update the old version still answers for a minute or so.
async function waitFor(address, word, d, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await d.fetch(`https://${address}/api/all`, { headers: { Authorization: `Bearer ${word}` }, signal: AbortSignal.timeout(8000) });
      if (r.status === 200) return true;
    } catch {}
    await d.sleep(3000);
  }
  return false;
}

export async function qr(url, say) {
  try {
    const { default: q } = await import("qrcode-terminal");
    q.generate(url, { small: true }, (s) => say(s));
  } catch {
    say("(The QR code could not be drawn here. Use the link below.)");
  }
}

export function show(address, key, say) {
  const url = `https://${address}/#k=${key}`;
  return qr(url, say).then(() =>
    say(`
Scan that with your phone camera, or open this link on your phone:
${url}

Treat the link like a password: whoever has it can read what your agents are doing.
iPhone: open it in Safari, tap Copy link at the top, then Share, then Add to Home Screen. Open it from the home screen and tap Paste.`),
  );
}

// Returns { ok, address?, key? }. d: say, ask (yes/no), wr, fetch, sleep (swapped in tests).
export async function phone({ name, domain, newKey: fresh, yes, dir = path("deploy"), root = ROOT }, d) {
  const say = d.say;
  const was = load("cloud.json");
  const worker = name || was?.worker || "agent-desk";
  const key = fresh || !was ? newKey() : was.key;
  const { word } = derive(key);
  if (!domain && worker === was?.worker) domain = was.domain; // an update keeps the person's own address
  const env = {};
  if (was?.account) env.CLOUDFLARE_ACCOUNT_ID = was.account;

  const who = async () => {
    const r = await d.wr(["whoami", "--json"], { env, capture: true });
    return r.code === 0 ? jsonOf(r.out) : r;
  };
  say("Checking your Cloudflare login. The first time this downloads Cloudflare's own tool (about 200 MB, several minutes on a slow connection)...");
  const still = setInterval(() => say("Still downloading. Leave this window open."), 60000);
  let me = await who();
  clearInterval(still);
  if (me?.err !== undefined && /network|ENOTFOUND|fetch failed|EAI_AGAIN|npm (error|ERR!)/i.test(me.err + me.out)) return fail(say, explain(me.err));
  if (!me?.loggedIn) {
    say(`\nYou are not logged in to Cloudflare yet. A browser window will open.
No Cloudflare account? You can make one there. It is free. Come back here when it says you are logged in.\n`);
    const r = await d.wr(["login"], { env });
    if (r.code !== 0) return fail(say, explain(r.err));
    me = await who();
    if (!me?.loggedIn) return fail(say, "The login did not finish. Run this again.");
  }
  const accounts = me.accounts || [];
  if (!accounts.length) return fail(say, `Your login has no Cloudflare account. Make one at ${DASH} (free), then run this again.`);
  let account = env.CLOUDFLARE_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accounts.some((a) => a.id === account)) {
    account = accounts[0].id;
    if (accounts.length > 1) {
      say("\nYou have more than one Cloudflare account:");
      accounts.forEach((a, i) => say(`  ${i + 1}. ${a.name}`));
      const n = Number(await d.ask(`Which one should hold your phone page? [1-${accounts.length}] `));
      if (!(n >= 1 && n <= accounts.length)) return fail(say, "No account chosen. Run this again.");
      account = accounts[n - 1].id;
    }
  }
  env.CLOUDFLARE_ACCOUNT_ID = account;

  // Never write over a Worker that is not ours.
  const v = await d.wr(["versions", "list", "--name", worker, "--json"], { env, capture: true });
  if (v.code !== 0 && !/10007|does not exist/i.test(v.err + v.out)) return fail(say, explain(v.err + v.out));
  const versions = v.code === 0 ? jsonOf(v.out) : [];
  if (!Array.isArray(versions)) return fail(say, UNREADABLE);
  const exists = versions.length > 0;
  if (exists && !versions.some((x) => x.annotations?.["workers/tag"] === TAG)) {
    return fail(
      say,
      `A Worker called "${worker}" already exists in this Cloudflare account and agent-desk did not make it. Nothing was changed.
Pick another name: agent-desk phone --name my-desk`,
    );
  }
  if (exists && !was && !yes) {
    say(`\nThis Cloudflare account already has an agent-desk phone page, so it was probably made from another computer.
Version 1 shows one computer: carrying on moves the page to this one, and the other computer stops showing up.`);
    if (!(await d.ask("Move it to this computer? [y/N] ", false))) return { ok: false };
  }

  // wrangler would use a database of that name that is already there. Ours is only there when an earlier try got this far.
  if (!exists && !tried(dir, worker)) {
    const l = await d.wr(["d1", "list", "--json"], { env, capture: true });
    const dbs = l.code === 0 ? jsonOf(l.out) : null;
    if (!Array.isArray(dbs)) return fail(say, l.code === 0 ? UNREADABLE : explain(l.err + l.out));
    if (dbs.some((x) => x.name === worker))
      return fail(
        say,
        `A database called "${worker}" already exists in this Cloudflare account and this computer did not make it. Nothing was changed.
Pick another name: agent-desk phone --name my-desk`,
      );
  }

  prepare({ dir, name: worker, word, domain, root });
  const out = join(tmpdir(), `agent-desk-deploy-${process.pid}.json`);
  rmSync(out, { force: true });
  say("\nPutting the page on your Cloudflare account. If it asks to create a database, say yes.\n");
  const r = await d.wr(["deploy", "--message", TAG, "--tag", TAG], { cwd: dir, env: { ...env, WRANGLER_OUTPUT_FILE_PATH: out } });
  if (r.code !== 0) return fail(say, explain(r.err));
  let targets = [];
  try {
    targets =
      readFileSync(out, "utf8")
        .split("\n")
        .map(jsonOf)
        .find((e) => e?.type === "deploy")?.targets ?? [];
  } catch {}
  rmSync(out, { force: true });
  const hosts = targets.map((t) => t.replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
  const address = domain && hosts.includes(domain) ? domain : hosts[0];
  if (!address)
    return fail(
      say,
      "The deploy finished but wrangler did not say where. Open the Workers page of your Cloudflare dashboard, copy the address, and run: agent-desk phone",
    );

  say(`\nWaiting for ${address} to answer (a new address can take a minute)...`);
  save("cloud.json", { address, key, worker, account, domain, at: Date.now() }); // before the wait: a closed terminal must not lose the key
  const up = await waitFor(address, word, d);
  if (!up) {
    say(`It does not answer yet. Everything is saved. Run \`agent-desk phone\` again in a minute to see the QR code.`);
    return { ok: false, address, key };
  }
  return { ok: true, address, key };
}

const fail = (say, msg) => (say(`\n${msg}`), { ok: false });

// Takes the Worker and its database off the account. Returns what could not be removed.
export async function unphone({ dir = path("deploy") }, d) {
  const c = load("cloud.json");
  if (!c) return [];
  const env = c.account ? { CLOUDFLARE_ACCOUNT_ID: c.account } : {};
  const left = [];
  if (existsSync(dir)) {
    if ((await d.wr(["delete", "--name", c.worker], { cwd: dir, env })).code !== 0) left.push(`the Worker "${c.worker}"`);
    if ((await d.wr(["d1", "delete", c.worker, "--skip-confirmation"], { cwd: dir, env })).code !== 0) left.push(`the database "${c.worker}"`);
  } else left.push(`the Worker and database "${c.worker}"`);
  return left;
}
