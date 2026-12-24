// The page, in headless Chrome, with made-up data and a tiny server of its own: node test/page.mjs
// Sections do not depend on each other: node test/page.mjs 1 runs one, so they can run side by side.
// Pictures go to .evidence/. Needs Playwright (installed, or PLAYWRIGHT_FROM=/path/to/its/package.json) and Chrome; nothing real is read or sent.
import { createRequire } from "node:module";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { demo } from "../src/demo.js";
import { b64url, keys, lock, unlock } from "../page/lock.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(ROOT, ".evidence");
mkdirSync(SHOTS, { recursive: true });
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)("playwright");

// ---- a tiny server: the page, and /api/all in the two shapes (plain from the computer, locked from the Worker)
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".webmanifest": "application/manifest+json", ".png": "image/png", ".woff2": "font/woff2" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sha = (s) => createHash("sha256").update(s).digest("hex");
async function serve({ kind = "full", mutate = (d) => d, K = null } = {}) {
  const st = { kind, prefs: null, puts: [], fail: false, conflict: false, K, ks: K && (await keys(K)), asked: 0 };
  const answer = async () => {
    const d = mutate(demo(Date.now(), st.kind));
    d.prefs = st.prefs ?? d.prefs;
    if (!st.K) return d;
    if (st.nothing) return { now: d.now, boxes: {} };
    const at = (x) => (x && Number.isFinite(x.at) ? x.at : 0);
    return { now: d.now, boxes: Object.fromEntries(await Promise.all(["live", "board", "prefs"].map(async (n) => [n, { at: at(d[n]), body: await lock(st.old ?? st.ks, n, d[n]) }]))) };
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (code, body, type = "application/json") => (res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }), res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)));
    const body = async () => JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString() || "null");
    if (url.pathname.startsWith("/api/")) {
      if (st.K) {
        const word = (req.headers.authorization || "").replace(/^Bearer /, "");
        if (!word || !timingSafeEqual(Buffer.from(sha(word)), Buffer.from(sha(st.ks.door)))) return send(401, { error: "no" });
      }
      if (req.method === "GET" && url.pathname === "/api/all") return st.starting ? send(503, { error: "starting" }) : (st.asked++, send(200, await answer()));
      if (req.headers["x-desk"] !== "1") return send(403, { error: "header" });
      if (st.fail) return send(500, { error: "broken" });
      if (st.conflict) return send(409, { ok: false, error: "newer settings exist", prefs: { ...st.prefs, v: 1, at: Date.now() + 1e6, open: "days", dollars: true, pins: [], projects: {}, chats: {} } });
      if (req.method === "PUT" && url.pathname === "/api/prefs") return (st.prefs = await body()), st.puts.push(st.prefs), send(200, { ok: true });
      if (req.method === "PUT" && url.pathname === "/api/box/prefs") {
        const { at, body: text } = await body();
        st.prefs = await unlock(st.ks, "prefs", text); // the Worker would keep text; the test opens it to see what the phone sent
        st.puts.push({ ...st.prefs, boxAt: at, locked: text });
        return send(200, { ok: true });
      }
      return send(404, { error: "none" });
    }
    try {
      const file = join(ROOT, "page", url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
      if (!file.startsWith(join(ROOT, "page"))) throw 0;
      send(200, readFileSync(file), TYPES[extname(file)] || "application/octet-stream");
    } catch {
      send(404, "not found", "text/plain");
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return Object.assign(st, { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() });
}

// ---- what is measured in the page
const AUDIT = () => {
  const bad = { overflowX: document.documentElement.scrollWidth > innerWidth, small: [], target: [], contrast: [] };
  const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const rgba = (s) => (s.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number);
  const mix = (top, under) => { const a = top[3] ?? 1; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode()); ) {
    if (!n.nodeValue.trim()) continue;
    const el = n.parentElement;
    if (el.closest("script,style,noscript") || !el.checkVisibility()) continue;
    const cs = getComputedStyle(el),
      fs = parseFloat(cs.fontSize),
      what = `${el.tagName.toLowerCase()}.${el.className && el.className.baseVal === undefined ? el.className : ""} "${n.nodeValue.trim().slice(0, 24)}"`;
    if (fs < 12.99) bad.small.push(`${what} ${fs}px`);
    // contrast: the text colour over what is behind it, with the opacity of every ancestor
    let op = 1, bg = [128, 128, 128, 1];
    const chain = [];
    for (let e = el; e; e = e.parentElement) chain.push(e);
    for (const e of chain) op *= parseFloat(getComputedStyle(e).opacity);
    for (const e of chain) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] === undefined || c[3] > 0) { bg = chain.slice(chain.indexOf(e)).reverse().reduce((under, x) => { const c2 = rgba(getComputedStyle(x).backgroundColor); return c2[3] === 0 ? under : mix(c2, under); }, [0, 0, 0, 1]); break; } }
    const fg = mix(rgba(el instanceof SVGElement ? cs.fill : cs.color), bg), eff = mix([...fg.slice(0, 3), op], bg);
    const [a, b] = [lum(eff), lum(bg)].sort((x, y) => y - x), ratio = (a + 0.05) / (b + 0.05);
    const big = fs >= 24 || (fs >= 18.66 && parseInt(cs.fontWeight) >= 700);
    if (ratio < (big ? 3 : 4.5) - 0.02) bad.contrast.push(`${what} ${ratio.toFixed(2)}`);
  }
  for (const el of document.querySelectorAll("button, a[href], summary, input, select, textarea")) {
    if (!el.checkVisibility()) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) bad.target.push(`${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 24)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return bad;
};

// ---- bookkeeping
const want = (n) => process.argv.length < 3 || process.argv.slice(2).includes(String(n));
const results = [];
let failures = 0;
const check = (name, ok, detail = "") => {
  results.push([ok, name, detail]);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? "  " + detail : ""}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const SIZES = { phone: [390, 844], narrow: [320, 640], wide: [1200, 900] };
async function open(srv, { size = "phone", scheme = "dark", path = "/", sw = false, quiet = /^$/, ctxOpts = {}, init } = {}) {
  const [width, height] = SIZES[size];
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: size === "wide" ? 1 : 2, isMobile: size !== "wide", hasTouch: size !== "wide", serviceWorkers: sw ? "allow" : "block", ...ctxOpts });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.errors = [];
  const note = (t) => !quiet.test(t) && page.errors.push(t);
  page.on("pageerror", (e) => note("pageerror: " + e.message));
  page.on("console", (m) => m.type() === "error" && note("console: " + m.text()));
  await page.goto(srv.origin + path);
  await page.waitForSelector(".top, .first:not(:has(.wait))", { timeout: 8000 });
  page.ctx = ctx;
  return page;
}
const shot = (page, name) => page.screenshot({ path: join(SHOTS, name + ".png"), fullPage: false });
const settle = (page, ms = 1700) => page.waitForTimeout(ms); // the tree grows for 1.5 s
async function audit(page, label) {
  await page.waitForFunction(() => !document.querySelector("main.grow")); // the tree grows for 1.5 s, and its words are not there yet
  const bad = await page.evaluate(AUDIT);
  check(`${label}: no sideways scroll`, !bad.overflowX);
  check(`${label}: no text under 13 px`, !bad.small.length, bad.small.slice(0, 4).join("; "));
  check(`${label}: no target under 44 px`, !bad.target.length, bad.target.slice(0, 4).join("; "));
  check(`${label}: contrast AA`, !bad.contrast.length, bad.contrast.slice(0, 4).join("; "));
  check(`${label}: no console errors`, !page.errors.length, page.errors.slice(0, 2).join("; "));
}
const text = (page) => page.evaluate(() => document.body.innerText);

// ---- 1. every size and both colour schemes: Now, Days, a sheet
if (want(1)) for (const scheme of ["dark", "light"]) {
  for (const size of ["phone", "narrow", "wide"]) {
    const srv = await serve();
    const page = await open(srv, { size, scheme });
    const tag = `${size} ${scheme}`;
    await settle(page);
    await shot(page, `now-${size}-${scheme}`);
    await audit(page, `${tag} Now`);
    await page.click('[data-view="days"]');
    await settle(page, 300);
    await shot(page, `days-${size}-${scheme}`);
    await audit(page, `${tag} Days`);
    await page.click('[data-view="now"]');
    await page.click('[data-sheet="settings"]');
    await settle(page, 400);
    await shot(page, `settings-${size}-${scheme}`);
    await audit(page, `${tag} settings`);
    await page.keyboard.press("Escape");
    await page.click('.proj > .phead[data-sheet="project"]');
    await settle(page, 400);
    await shot(page, `project-${size}-${scheme}`);
    await audit(page, `${tag} project sheet`);
    await page.ctx.close();
    srv.close();
  }
}

// ---- 2. every demo kind draws
const SAYS = { full: "at work", empty: "Nothing has run in the last 8 days", notools: "No coding agent found", one: "Sew the tail of the big kite", crowd: "at work", quiet: "Nobody at work", long: "for the very long afternoon" };
if (want(2)) for (const kind of Object.keys(SAYS)) {
  for (const size of ["phone", "narrow", "wide"]) {
    const srv = await serve({ kind });
    const page = await open(srv, { size });
    await settle(page);
    check(`kind ${kind} ${size}: says "${SAYS[kind]}"`, (await text(page)).includes(SAYS[kind]));
    if (size === "phone") await shot(page, `kind-${kind}-now`);
    await audit(page, `kind ${kind} ${size} Now`);
    await page.click('[data-view="days"]');
    if (size === "phone") await shot(page, `kind-${kind}-days`);
    await audit(page, `kind ${kind} ${size} Days`);
    await page.ctx.close();
    srv.close();
  }
}

// ---- 3. a person shapes the page: pin, big, rename, hide, show, move, "opens on", and see it kept after a reload
if (want(3)) {
  const srv = await serve();
  const page = await open(srv);
  await settle(page);
  const pinned = () => page.locator(".pins .card").evaluateAll((l) => l.map((c) => ({ big: c.classList.contains("big"), t: c.querySelector(".cname, .phead b, .lbody b").textContent })));
  const names = async () => (await pinned()).map((c) => c.t);
  check("starts with the demo's pins", (await names()).join("|").includes("Kite lab") && (await names()).join("|").includes("Corner shop"), (await names()).join("|"));
  check("a pinned project, small or big, is not in the tree again", (await page.locator('.trees > .proj[data-p="kites"], .trees > .proj[data-p="shed"], .trees > .proj[data-p="shop"]').count()) === 0);

  // pin a project (One-offs), make it big
  await page.click('.trees .proj[data-p="one-offs"] > .phead');
  await page.click('.sheet [data-do="pin"]');
  check("pin a project: it shows at once", (await names()).some((t) => t.startsWith("One-offs")));
  check("pin a project: the sheet now offers Unpin", (await page.locator('.sheet [data-do="unpin"]').count()) === 1);
  await page.click('.sheet [data-do="size"]');
  check("make big: the card takes both columns", (await pinned()).find((c) => c.t.startsWith("One-offs"))?.big === true);
  await shot(page, "flow-project-big");
  // rename
  await page.click('.sheet [data-do="renaming"]');
  await page.fill("#rn", "Beacon \"north\" <b>");
  await page.press("#rn", "Enter");
  await page.waitForFunction(() => [...document.querySelectorAll(".pins .card")].some((c) => c.innerText.startsWith("Beacon")));
  check("rename: the new name shows, as text", (await names()).some((t) => t === 'Beacon "north" <b>') && (await page.locator("main b:text-is('north')").count()) === 0);
  // move it up and down
  await page.click('.sheet [data-do="up"]');
  const order = (await names()).map((t) => t.split(" ")[0]);
  check("move up: it stands one place earlier", order.indexOf("Beacon") === order.indexOf("Choose") - 1 && order.indexOf("Beacon") === 4, order.join(","));
  await page.keyboard.press("Escape");
  // pin a chat from its opened row, make it big
  await page.click('summary[data-f="n:ag1"]');
  await page.click('.ninfo [data-do="pin"][data-id="ag1"]');
  check("pin a chat from its opened row", (await names()).some((t) => t.startsWith("Sort the seed packets")));
  await page.click('.pins .card:has-text("Sort the seed packets") .lrow, .pins .card:has-text("Sort the seed packets") .cardb');
  await page.click('.sheet [data-do="size"]');
  check("make a chat big: it holds a ring or a plain mark and its numbers", (await page.locator('.pins .card.big:has-text("Sort the seed packets") .lrow').count()) === 1);
  await page.keyboard.press("Escape");
  // hide, then show again from settings
  await page.click('.pins .card:has-text("Garden shed") button');
  await page.click('.sheet [data-do="hide"]');
  check("hide: gone from Pinned and from the tree", !(await names()).some((t) => t.startsWith("Garden shed")) && (await page.locator('main .proj[data-p="shed"]').count()) === 0);
  check("hide: a line says where it went", /Hid Garden shed\. Show it again in Settings/.test(await page.innerText(".banner")));
  check("the drawn page has one h1", (await page.locator("h1").count()) === 1);
  await page.click('[data-sheet="settings"]');
  check("tools found carry their mark", (await page.locator('.sheet .plain .mono').count()) > 0);
  check("hidden projects are listed in settings", (await page.locator('.sheet .plain:near(h4:text-is("Hidden projects")) li:has-text("Garden shed")').count()) === 1);
  await page.click('.sheet [data-do="show"]');
  await page.keyboard.press("Escape");
  check("show again: it is back in Pinned", (await names()).some((t) => t.startsWith("Garden shed")));
  // move a chat to another project
  await page.click('.pins .card:has-text("Garden shed") .cardb');
  await page.click('.sheet summary[data-f="n:shed1"]');
  await page.click('.sheet [data-do="moving"][data-id="shed1"]');
  await page.click('.sheet .pick [data-do="to"][data-id="shed1"][data-p="shop"]');
  await page.waitForFunction(() => !document.querySelector('.sheet details[data-k="n:shed1"]'));
  await page.keyboard.press("Escape");
  await page.click('.pins .card:has-text("Corner shop") .cardb');
  check("move a chat: it stands under its new project", (await page.locator('.sheet details[data-k="n:shed1"]').count()) === 1);
  await page.keyboard.press("Escape");
  // dollars off, opens on days
  await page.click('[data-sheet="settings"]');
  await page.click('.sheet [data-do="dollars"][data-v="false"]');
  check("dollars off: no ≈ sign on the page", !(await text(page)).includes("≈"));
  await page.click('.sheet [data-do="dollars"][data-v="true"]');
  await page.click('.sheet [data-do="open"][data-v="days"]');
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const before = srv.puts.at(-1);
  check("everything was sent to the computer", before && before.pins.length >= 5 && before.open === "days" && before.projects["one-offs"]?.name?.startsWith("Beacon") && before.chats.shed1?.p === "shop", JSON.stringify(before).slice(0, 200));
  await page.reload();
  await page.waitForSelector(".top");
  check("opens on: Days after a reload", (await page.getAttribute('[data-view="days"]', "aria-pressed")) === "true");
  await page.click('[data-view="now"]');
  await settle(page, 300);
  check("kept after a reload: the pins, the name, the move", (await names()).some((t) => t.startsWith("Beacon")) && (await names()).some((t) => t.startsWith("Sort the seed")) && true);
  await page.click('.pins .card:has-text("Corner shop") .cardb');
  check("kept after a reload: the moved chat", (await page.locator('.sheet details[data-k="n:shed1"]').count()) === 1);
  await page.keyboard.press("Escape");
  await shot(page, "flow-kept-after-reload");
  await audit(page, "after the changes");

  // a failed save says so, keeps the change on screen, and can be tried again
  srv.fail = true;
  await page.click('.pins .card:has-text("Corner shop") button');
  await page.click('.sheet [data-do="size"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector(".banner");
  const said = await page.innerText(".banner");
  check("a failed save says so, in plain words", /Not saved/.test(said) && /Try again/.test(said), said);
  check("a failed save: the change still shows", (await pinned()).find((c) => c.t.startsWith("Corner shop"))?.big === true);
  await shot(page, "flow-save-failed");
  await page.waitForTimeout(5600); // the next answer must not undo it
  check("a failed save: the next answer does not undo the change", (await pinned()).find((c) => c.t.startsWith("Corner shop"))?.big === true);
  srv.fail = false;
  await page.click('.banner [data-do="retry"]');
  await page.waitForFunction(() => !document.querySelector(".banner"));
  check("try again: saved, the notice goes", srv.puts.at(-1).pins.find((p) => p.id === "shop")?.size === "big");
  // settings changed on another device
  srv.conflict = true;
  await page.click('.pins .card:has-text("Corner shop") button');
  await page.click('.sheet [data-do="size"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector(".banner");
  check("a conflict says so", /another device/.test(await page.innerText(".banner")));
  await page.ctx.close();
  srv.close();
}

// ---- 4. hostile words stay words
if (want(4)) {
  const bad = ['<img src=x onerror="window.__pwned=1">', '"><script>window.__pwned=2</script>', "A".repeat(400), "שלום עולם مرحبا بالعالم", "Fix the 🦄🔥 emoji ‮reversed", "Tom & Jerry's <b>bold</b> &amp; 'quotes'"];
  const mutate = (d) => {
    d.board.projects[0].name = bad[0];
    d.live.chats[0].t = bad[1];
    d.live.chats[1].t = bad[2];
    d.live.chats[2].t = bad[3];
    d.live.chats[3].t = bad[4];
    d.board.events[0].t = bad[5];
    d.board.events[1].t = bad[1];
    d.board.events[1].line = bad[0];
    d.board.asks[0].q = bad[0] + bad[5];
    d.prefs.pins[0].name = bad[0];
    return d;
  };
  for (const size of ["phone", "narrow"]) {
    const srv = await serve({ mutate });
    const page = await open(srv, { size });
    await settle(page);
    const t1 = await text(page);
    check(`hostile ${size}: nothing was made into markup`, await page.evaluate(() => !window.__pwned && !document.querySelector("main img, main script, dialog img, main [onerror]")));
    check(`hostile ${size}: the words are there as text`, t1.includes("onerror=") && t1.includes("<script>") && t1.includes("שלום") && t1.includes("🦄"));
    await audit(page, `hostile ${size} Now`);
    await page.click('[data-view="days"]');
    await settle(page, 300);
    check(`hostile ${size}: a title with & and tags reads as typed`, (await text(page)).includes("Tom & Jerry's <b>bold</b> &amp; 'quotes'"));
    await audit(page, `hostile ${size} Days`);
    await page.click('.chips button[data-chip="kites"]');
    await page.click('[data-view="now"]');
    await page.click('.pins .card:has-text("onerror") button').catch(() => {});
    await settle(page, 400);
    await shot(page, `hostile-${size}`);
    await audit(page, `hostile ${size} sheet`);
    check(`hostile ${size}: still nothing run`, await page.evaluate(() => !window.__pwned));
    await page.ctx.close();
    srv.close();
  }
}

// ---- 5. the locked page: the key from the address, a wrong key, no key, a pasted link, the saved copy
if (want(5)) {
  const K = randomBytes(32);
  const link = `#k=${b64url(K)}`;
  const srv = await serve({ K });
  const page = await open(srv, { path: "/" + link });
  await settle(page, 600);
  check("locked: unlocks with the right key", (await text(page)).includes("at work") && (await text(page)).includes("Kite lab"));
  check("locked: the key is gone from the address bar", await page.evaluate(() => location.hash === "" && !location.href.includes("k=")));
  check("locked: the key stays on the phone for next time", await page.evaluate(() => !!localStorage.getItem("desk.k")));
  check("locked: the key is in no cookie, because a cookie is sent to the Worker", !(await page.ctx.cookies()).length && (await page.evaluate(() => document.cookie)) === "");
  await audit(page, "locked Now");
  await shot(page, "locked-now");
  await page.click('[data-sheet="settings"]');
  const st = await page.innerText("#sheet");
  check("locked: settings says where the key is, and where the page comes from", /never sent to your Worker/.test(st) && /delivered by your own Worker at Cloudflare/.test(st) && !/hour/.test(st), st.slice(-300));
  await page.keyboard.press("Escape");
  // a change is locked again for the Worker
  await page.click('.trees .proj[data-p="one-offs"] > .phead');
  await page.click('.sheet [data-do="pin"]');
  await page.waitForTimeout(400);
  const put = srv.puts.at(-1);
  check("locked: a change goes to the Worker as a locked box the key opens", put && put.pins.some((p) => p.id === "one-offs") && typeof put.locked === "string" && !put.locked.includes("one-offs"), JSON.stringify(put).slice(0, 120));
  await page.keyboard.press("Escape");
  // the saved copy: the server goes away, the page still opens with the last answer
  await page.route("**/api/all", (r) => r.abort());
  await page.reload();
  await page.waitForSelector(".top");
  await page.waitForSelector(".banner");
  check("locked: the saved copy shows at once, and says it is a copy", (await text(page)).includes("Kite lab") && /copy from/.test(await page.innerText(".banner")), await page.innerText(".banner"));
  await shot(page, "locked-copy");
  await page.ctx.close();

  // a key that does not belong to this computer
  const wrong = await open(srv, { path: `/#k=${b64url(randomBytes(32))}`, quiet: /status of 401/ });
  const w = await text(wrong);
  check("wrong key: says so plainly and shows no data", /does not open your data/.test(w) && !w.includes("Kite lab") && /agent-desk phone/.test(w), w.slice(0, 160));
  await shot(wrong, "locked-wrong-key");
  await audit(wrong, "wrong key");
  // paste the right link into it
  await wrong.fill("#link", "https://phone.example.com/" + link);
  await wrong.press("#link", "Enter");
  await wrong.waitForSelector(".top");
  check("a pasted link pairs the phone", (await text(wrong)).includes("Kite lab"));
  await wrong.ctx.close();
  // no key at all
  const none = await open(srv, { quiet: /status of 401/ });
  check("no key: says the phone is not paired, and what to do", /not paired yet/.test(await text(none)) && /agent-desk phone/.test(await text(none)));
  await shot(none, "locked-not-paired");
  await audit(none, "not paired");
  await none.fill("#link", "not a link");
  await none.press("#link", "Enter");
  check("a bad paste is refused in plain words", /does not look like a link/.test(await text(none)));
  await none.ctx.close();
  // paired, but nothing this key opens yet: before the first send, and just after --new-key
  for (const [name, set] of [["before the first send", { nothing: true }], ["after a new key", { old: await keys(randomBytes(32)) }]]) {
    Object.assign(srv, set);
    const early = await open(srv, { path: "/" + link });
    const e = await text(early);
    check(`${name}: says it waits for the computer, not that the key is wrong`, /Waiting for your computer/.test(e) && !/does not open/.test(e), e.slice(0, 120));
    await shot(early, "waiting");
    await audit(early, name);
    Object.assign(srv, { nothing: false, old: null });
    await early.waitForSelector(".top", { timeout: 12000 }).catch(() => {});
    check(`${name}: fills in by itself`, (await text(early)).includes("Kite lab"));
    await early.ctx.close();
  }
  srv.close();
}

// ---- 6. the page's files are kept by a service worker, and still draw
if (want(6)) {
  const srv = await serve();
  const page = await open(srv, { sw: true });
  await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active));
  check("the service worker is active", true);
  await page.reload();
  await page.waitForSelector(".top");
  check("a repeat visit through the service worker draws", (await text(page)).includes("Kite lab"));
  await audit(page, "service worker");
  await page.ctx.close();
  srv.close();
}

// ---- 7. the program is up but has not finished its first read: the page says so, then fills in by itself
if (want(7)) {
  const srv = await serve();
  srv.starting = true;
  const page = await open(srv, { quiet: /503/ });
  const t = await text(page);
  check("starting: says it is reading, not that it cannot be reached", /Reading your agents/.test(t) && /Keep this page open/.test(t) && !/can’t be reached/.test(t), t.slice(0, 120));
  await shot(page, "starting");
  srv.starting = false;
  await page.waitForSelector(".top", { timeout: 6000 }).catch(() => {});
  check("starting: fills in by itself when the first read is done", (await text(page)).includes("Kite lab"));
  await page.ctx.close();
  srv.close();
}

// ---- 8. the refinements: one place for a pin, a clear heading, today named, one baseline, numbers that add up, whole rows, project from a chat
if (want(8)) {
  const d = demo(Date.now(), "full"), sum = (l) => l.reduce((x, y) => x + y, 0);
  const rows = (n) => d.board.tokens.slice(-3 * n);
  const spent = Object.values(d.live.spent);
  check("the demo's projects add up to today", sum(spent.map((x) => x.today[0])) === sum(rows(1).map((r) => r[2])) && Math.abs(sum(spent.map((x) => x.today[1])) - sum(rows(1).map((r) => r[3]))) < 0.01);
  check("the demo's projects add up to the week", sum(spent.map((x) => x.week[0])) === sum(rows(7).map((r) => r[2])));
  check("no chat of the demo used more than its project did today", d.live.chats.filter((c) => c.run).every((c) => c.tok <= d.live.spent[c.p].today[0]));

  const srv = await serve();
  const page = await open(srv);
  await settle(page);
  const heads = () => page.locator(".trees").first().evaluate((t) => t.previousElementSibling.innerText);
  check("with pins the heading says it is everything else, and how many work", /Everything else/.test(await heads()) && /\d+ at work/.test(await heads()), await heads());
  check("a tree's right-hand number says today", /today/.test(await page.innerText('.trees .proj .sums')));
  check("a small pinned project is in Pinned only", (await page.locator('.pins .card:not(.big):has-text("Garden shed")').count()) === 1 && (await page.locator('main .proj[data-p="shed"]').count()) === 0);
  await page.click('.pins .card:has-text("Garden shed") .cardb');
  await settle(page, 500);
  const order = await page.evaluate(() => { const s = document.querySelector("#sheet"), t = s.querySelector(".proj .node"), l = s.querySelector(".day, .lines"); return { tree: !!t, wires: s.querySelectorAll(".proj .wire").length, above: !l || !!(t && t.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING) }; });
  check("a small card opens a sheet with the live tree, above what it finished", order.tree && order.above && order.wires > 0, JSON.stringify(order));
  await audit(page, "small project sheet");
  await shot(page, "project-small-sheet");
  // the same line in a sheet and in Days: name, time and tool mark on one baseline
  const level = () => page.evaluate(() => {
    const base = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().bottom; };
    const out = [];
    for (const line of document.querySelectorAll(".lines .small:has(.mono)")) {
      if (!line.checkVisibility()) continue;
      const mono = line.querySelector(".mono"), text = [...line.childNodes].find((n) => n.nodeType === 3 && /\d\d:\d\d/.test(n.nodeValue)), pn = line.querySelector(".pn");
      const m = base(mono.firstChild);
      out.push([pn && Math.abs(base(pn.firstChild) - m), text && Math.abs(base(text) - m)].filter((x) => x !== null).every((x) => x < 1.5));
    }
    return out;
  });
  const inSheet = await level();
  check("a sheet's small lines share a baseline", inSheet.length > 0 && inSheet.every(Boolean), String(inSheet));
  await page.keyboard.press("Escape");
  await page.click('[data-view="days"]');
  const inDays = await level();
  check("Days' small lines share a baseline", inDays.length > 0 && inDays.every(Boolean), String(inDays));
  await page.click('[data-view="now"]');
  // buttons: a lone last one takes its row
  await page.click('.pins .card.big:has-text("Kite lab") .phead');
  const acts = await page.evaluate(() => { const a = document.querySelector(".sheet .acts"), b = [...a.children], last = b.at(-1).getBoundingClientRect(); return { n: b.length, full: Math.abs(last.width - a.getBoundingClientRect().width) < 1.5 }; });
  check("a lone last button fills its row", acts.n % 2 === 0 || acts.full, JSON.stringify(acts));
  await page.keyboard.press("Escape");
  // the project of a pinned chat opens from its card, so it can be pinned when it has no other chat
  check("the lighthouse has no tree of its own: its only chat is pinned", (await page.locator('.trees .proj[data-p="lighthouse"]').count()) === 0);
  await page.click('.pins .card:has-text("Print the lighthouse") .pnb');
  check("a pinned chat's project name opens that project's sheet", /Lighthouse/.test(await page.innerText("#sheet")) && (await page.locator('.sheet [data-do="pin"][data-k="project"]').count()) === 1);
  await page.click('.sheet [data-do="pin"]');
  check("so that project can be pinned", (await page.locator('.pins .card:has-text("Lighthouse")').count()) >= 2);
  await page.ctx.close();
  srv.close();

  // no pins: the heading is the plain count; everything pinned: no empty heading
  const bare = await serve({ mutate: (x) => ((x.prefs.pins = []), x) });
  const p2 = await open(bare);
  await settle(p2);
  check("without pins the heading is the plain count", /^\d+ at work$/.test((await p2.innerText(".dh h2")).trim()), await p2.innerText(".dh h2"));
  await p2.ctx.close();
  bare.close();
  const all = await serve({ mutate: (x) => ((x.prefs.pins = x.board.projects.map((q) => ({ k: "project", id: q.id, size: "small", name: q.name, hue: q.hue }))), x) });
  const p3 = await open(all);
  await settle(p3);
  check("when everything at work is pinned there is no heading over nothing", (await p3.locator("main .trees > .proj").count()) === 0 && (await p3.locator(".trees").first().evaluate((t) => !t.previousElementSibling || !/Everything else/.test(t.previousElementSibling.innerText))) );
  await shot(p3, "now-all-pinned");
  await p3.ctx.close();
  all.close();
}


// ---- 9. the home screen on iPhone and iPad: the key goes there by hand, never in a cookie
const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
const CLIP = ["clipboard-read", "clipboard-write"];
if (want(9)) {
  const K = randomBytes(32), key = b64url(K), link = `#k=${key}`;
  const srv = await serve({ K });
  const strip = (page) => page.locator(".tip").count();
  for (const [size, scheme] of [["phone", "dark"], ["phone", "light"], ["narrow", "dark"]]) {
    const page = await open(srv, { size, scheme, path: "/" + link, ctxOpts: { userAgent: IOS, permissions: CLIP } });
    await settle(page, 700);
    const tag = `iPhone ${size} ${scheme}`;
    const t = await page.innerText(".tip").catch(() => "");
    check(`${tag}: a paired browser tab shows the home-screen strip on Now`, /Put it on your home screen/.test(t) && /Copy link/.test(t) && /Share/.test(t) && /Add to Home Screen/.test(t) && /tap Paste/.test(t), t);
    check(`${tag}: no word about an hour`, !/hour/.test(await text(page)));
    await shot(page, `tip-now-${size}-${scheme}`);
    await audit(page, `${tag} strip on Now`);
    await page.click('[data-view="days"]');
    check(`${tag}: the strip is on Days too`, (await strip(page)) === 1);
    await shot(page, `tip-days-${size}-${scheme}`);
    await audit(page, `${tag} strip on Days`);
    await page.ctx.close();
  }
  // Copy link copies the pairing link, and says so
  const a = await open(srv, { path: "/" + link, ctxOpts: { userAgent: IOS, permissions: CLIP } });
  await settle(a, 500);
  await a.click('.tip [data-do="copylink"]');
  await a.waitForSelector(".tip:has-text('Link copied')");
  const copied = await a.evaluate(() => navigator.clipboard.readText());
  check("Copy link: the clipboard holds the address and #k=key", copied === `${srv.origin}/${link}`, copied.replace(key, "<key>"));
  check("Copy link: it says the link is copied, and the key is not shown on the page", /Link copied/.test(await text(a)) && !(await a.content()).includes(key));
  check("the key is in no cookie", !(await a.ctx.cookies()).length && (await a.evaluate(() => document.cookie)) === "");
  await shot(a, "tip-copied");
  // closed for good, and the steps stay in Settings
  await a.click('.tip [data-do="hidetip"]');
  check("the strip closes", (await strip(a)) === 0);
  await a.reload();
  await a.waitForSelector(".top");
  check("closed for good: still gone after a reload", (await strip(a)) === 0);
  await a.click('[data-sheet="settings"]');
  const st = await a.innerText("#sheet");
  check("Settings keeps the steps and the button", /Tap Copy link/.test(st) && /Add to Home Screen/.test(st) && /tap Paste/.test(st) && (await a.locator('#sheet [data-do="copylink"]').count()) === 1, st.slice(-420));
  check("Settings is true about where the page comes from", /never sent to your Worker/.test(st) && /delivered by your own Worker at Cloudflare/.test(st) && !/hour/.test(st));
  await shot(a, "tip-settings");
  await audit(a, "iPhone settings with the steps");
  await a.ctx.close();
  // copying refused: the link is in a selected read-only field
  const r = await open(srv, { path: "/" + link, ctxOpts: { userAgent: IOS } });
  await r.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new DOMException("no", "NotAllowedError")); });
  await r.click('.tip [data-do="copylink"]');
  await r.waitForSelector(".tip .lk");
  const f = await r.evaluate(() => { const i = document.querySelector(".tip .lk"); return { ro: i.readOnly, v: i.value, sel: i.selectionEnd - i.selectionStart === i.value.length && i.value.length > 0 }; });
  check("copy refused: the link shows in a read-only field, selected", f.ro && f.sel && f.v === `${srv.origin}/${link}`, f.v.replace(key, "<key>"));
  check("copy refused: it says so in plain words", /did not allow copying/.test(await r.innerText(".tip")));
  await shot(r, "tip-refused");
  await audit(r, "iPhone copy refused");
  await r.ctx.close();
  // no strip: Android, a computer, the home-screen app, and a page that is not locked
  const none = [["Android", { userAgent: ANDROID }, srv], ["a computer", {}, srv], ["the home-screen app", { userAgent: IOS }, srv, () => Object.defineProperty(navigator, "standalone", { value: true })]];
  for (const [name, o, sv, init] of none) {
    const p = await open(sv, { path: "/" + link, ctxOpts: o, init });
    check(`${name}: no home-screen strip`, (await strip(p)) === 0);
    await p.click('[data-sheet="settings"]');
    const s2 = await p.innerText("#sheet");
    check(`${name}: Settings has no iPhone steps`, !/Tap Copy link/.test(s2) && /never sent to your Worker/.test(s2), s2.slice(-200));
    if (init) check(`${name}: Settings says it is on the home screen`, /from the home screen/.test(s2));
    await p.ctx.close();
  }
  const plainSrv = await serve();
  const pl = await open(plainSrv, { ctxOpts: { userAgent: IOS } });
  check("a page from the computer itself: no strip", (await strip(pl)) === 0);
  await pl.ctx.close();
  plainSrv.close();

  // the not-paired screen: Paste link above the field
  const np = await open(srv, { size: "phone", ctxOpts: { userAgent: IOS, permissions: CLIP }, quiet: /status of 401/ });
  const order = await np.evaluate(() => { const b = document.querySelector('[data-do="paste"]'), i = document.querySelector("#link"); return b && i && b.getBoundingClientRect().bottom <= i.getBoundingClientRect().top; });
  check("not paired: a Paste link button stands above the field", order === true);
  check("not paired: it does not tell a browser tab to go to Safari", !/Open this page in Safari/.test(await text(np)));
  await shot(np, "paste-screen");
  await audit(np, "not paired with Paste link");
  await np.evaluate((l) => { navigator.clipboard.readText = () => Promise.resolve(l); }, `https://phone.example.com/${link}`);
  await np.click('[data-do="paste"]');
  await np.waitForSelector(".top");
  check("Paste link: the copied link pairs the phone, and no cookie is made", (await text(np)).includes("Kite lab") && !(await np.ctx.cookies()).length);
  await np.ctx.close();
  // pasting refused, empty, or something else
  for (const [name, read, says] of [["refused", () => Promise.reject(new DOMException("no", "NotAllowedError")), /did not let Desk read what you copied/], ["empty", () => Promise.resolve("  "), /Nothing was pasted/], ["not a link", () => Promise.resolve("hello"), /does not look like a link/]]) {
    const q = await open(srv, { ctxOpts: { userAgent: IOS }, quiet: /status of 401/ });
    await q.evaluate((src) => { navigator.clipboard.readText = new Function("return (" + src + ")")(); }, read.toString());
    await q.click('[data-do="paste"]');
    await q.waitForSelector(".err");
    check(`Paste link ${name}: plain words, and the field is there to use`, says.test(await q.innerText(".err")) && (await q.locator("#link").count()) === 1, await q.innerText(".err"));
    if (name === "refused") check("Paste link refused: the field has the focus", await q.evaluate(() => document.activeElement.id === "link"));
    await q.ctx.close();
  }
  // opened from the home screen without a key: go to Safari
  const hs = await open(srv, { ctxOpts: { userAgent: IOS }, init: () => Object.defineProperty(navigator, "standalone", { value: true }), quiet: /status of 401/ });
  const h = await text(hs);
  check("home screen, not paired: says open in Safari, tap Copy link, come back and tap Paste", /Open this page in Safari, tap Copy link, then come back here and tap Paste link/.test(h) && !/hour/.test(h), h.slice(0, 260));
  await shot(hs, "paste-home-screen");
  await audit(hs, "home screen not paired");
  await hs.ctx.close();
  srv.close();
}

// ---- 10. pins on Days, quiet pinned chats, ≥ and < $0.01, "7 days" on folded rows, the demo that adds up
if (want(10)) {
  const names = (page, root) => page.locator(`${root} .pins .card`).evaluateAll((l) => l.map((c) => c.querySelector(".cname, .phead b, .lbody b").textContent));
  for (const [size, scheme] of [["phone", "dark"], ["phone", "light"], ["narrow", "dark"], ["narrow", "light"], ["wide", "dark"], ["wide", "light"]]) {
    const srv = await serve();
    const page = await open(srv, { size, scheme });
    await settle(page);
    const now = await names(page, ".v-now");
    await page.click('[data-view="days"]');
    await settle(page, 300);
    const days = await names(page, ".v-days");
    check(`Days ${size} ${scheme}: the same pins, in the same order`, now.length >= 5 && now.join("|") === days.join("|"), `${now} / ${days}`);
    check(`Days ${size} ${scheme}: all small cards, and Pinned comes first`, (await page.locator(".v-days .card.big").count()) === 0 && (await page.locator(".v-days h2").first().innerText()) === "Pinned");
    await shot(page, `days-pins-${size}-${scheme}`);
    await audit(page, `Days ${size} ${scheme} with pins`);
    if (size === "phone" && scheme === "dark") {
      await page.click('.v-days .card:has-text("Kite lab") .cardb');
      const a = await page.innerText("#sheet");
      await page.keyboard.press("Escape");
      await page.click('[data-view="now"]');
      await page.click('.v-now .card.big:has-text("Kite lab") .phead');
      check("a tap on Days opens the same sheet as on Now", a === (await page.innerText("#sheet")) && /Kite lab/.test(a));
      await page.keyboard.press("Escape");
    }
    await page.ctx.close();
    srv.close();
  }
  const bare = await serve({ mutate: (x) => ((x.prefs.pins = []), x) });
  const b = await open(bare);
  await b.click('[data-view="days"]');
  check("Days without pins: nothing extra", (await b.locator(".v-days .pins, .v-days h2:text-is('Pinned')").count()) === 0 && (await b.locator(".v-days h2").first().innerText()) === "Tokens per day");
  await b.ctx.close();
  bare.close();

  // a pinned chat that is not at work: a quiet card; one the computer has no record of: its stored name, and it can be unpinned
  const gone = await serve({ mutate: (x) => (x.prefs.pins.push({ k: "chat", id: "gone", size: "small", name: "A chat from last spring", hue: 4 }), x) });
  const q = await open(gone);
  await settle(q);
  const card = q.locator('.pins .card:has-text("Choose the lighthouse colours")');
  const c = await card.innerText();
  check("a quiet pinned chat: title, project, tokens, and when it last ran", /Choose the lighthouse colours/.test(c) && /Lighthouse/.test(c) && /1\.4M/.test(c) && /≈ \$1\.02/.test(c) && /Last ran \w{3} \d+ \w{3} \d\d:\d\d/.test(c), c);
  check("a quiet pinned chat is not a live row", (await q.locator('summary[data-f="n:old2"]').count()) === 0);
  await card.scrollIntoViewIfNeeded();
  await q.evaluate(() => scrollBy(0, -140));
  await shot(q, "quiet-card");
  await audit(q, "quiet pinned chat");
  await card.locator(".cardb").click();
  const sq = await q.innerText("#sheet");
  check("its sheet says it is not at work, and can unpin it", /Not at work\. Last ran/.test(sq) && /Lighthouse/.test(sq) && (await q.locator('#sheet [data-do="unpin"]').count()) === 1, sq);
  await settle(q, 400);
  await shot(q, "quiet-sheet");
  await audit(q, "quiet chat sheet");
  await q.keyboard.press("Escape");
  const unknown = q.locator('.pins .card:has-text("A chat from last spring")');
  check("a pin that is in neither list shows its stored name", (await unknown.count()) === 1 && /No work in the last 8 days/.test(await unknown.innerText()));
  await unknown.locator(".cardb").click();
  await q.click('#sheet [data-do="unpin"]');
  await q.keyboard.press("Escape");
  await q.waitForTimeout(300);
  check("it can still be unpinned", (await q.locator('.pins .card:has-text("A chat from last spring")').count()) === 0 && gone.puts.length === 1 && !gone.puts[0].pins.some((p) => p.id === "gone"));
  await q.ctx.close();
  gone.close();

  // money: ≥ for a partly priced figure, < $0.01 under a cent, no price for none
  const srv = await serve({ mutate: (x) => ((x.live.spent.shop.today = [5000, 0.0003]), (x.live.spent.shed.today = [7000, 0.0004, 1]), (x.live.spent.kites.today = [9000, null]), x) });
  const m = await open(srv);
  await settle(m);
  const t = await text(m);
  check("a partly priced project reads ≥, not ≈ or +", /≥ \$0\.78/.test(t) && !/\$\d[\d.,]*\+/.test(t), (t.match(/≥[^\n]*/g) || []).join(" | "));
  check("the hero's dollars read ≥ when a working chat has no price", /≥ \$[\d.]+ a minute/.test(t));
  check("under one cent reads < $0.01, never $0.00", /< \$0\.01/.test(t) && !/\$0\.00/.test(t) && !/<\$/.test(t));
  check("under a cent and partly priced reads > $0, not a false amount", /> \$0/.test(t));
  check("no price at all still says so", /no price/.test(t));
  // a minute whose dollars leave out some tokens (minpart) reads ≥ though every minute has some price; the same data without it reads ≈
  for (const [part, want] of [[1, /≥ \$[\d.]+ a minute/], [0, /≈ \$[\d.]+ a minute/]]) {
    const mp = await serve({ mutate: (x) => (x.live.chats.concat(x.live.jobs).forEach((c) => c.min && ((c.minusd = c.min.map((v) => v * 1e-6 + 0.01)), (c.minpart = c.min.map(() => part)))), x) });
    const w = await open(mp);
    await settle(w);
    check(`a minute's dollars with minpart ${part} read ${part ? "≥" : "≈"}`, want.test(await text(w)), ((await text(w)).match(/.{0,12}a minute/g) || []).join(" | "));
    await w.ctx.close();
    mp.close();
  }
  await m.click('[data-sheet="money"]');
  const ms = await m.innerText("#sheet");
  check("the money sheet says what ≥ means, and what < $0.01 is", /≥ means at least/.test(ms) && /some of the tokens are from a model with no known price/.test(ms) && /under one cent/.test(ms), ms);
  check("the money sheet marks the partly priced project's totals", /≥ \$/.test(ms));
  await settle(m, 400);
  await shot(m, "money-sheet");
  await audit(m, "money sheet");
  await m.keyboard.press("Escape");
  await m.click('[data-view="days"]');
  check("Days says ≥ for a day with unpriced tokens", /≥ \$/.test(await text(m)));
  await m.ctx.close();
  srv.close();

  // the folded Earlier rows say what their number is
  for (const size of ["phone", "narrow", "wide"]) {
    const e = await serve({ kind: "quiet" });
    const p = await open(e, { size });
    await settle(p);
    await p.click('summary[data-f="earlier"]');
    await settle(p, 300);
    const rows = (await p.locator(".fold.proj > summary").allInnerTexts()).filter((r) => /≈/.test(r)); // a project with no numbers has no figure to name
    check(`Earlier ${size}: each row with a number says 7 days`, rows.length === 3 && rows.every((r) => /7 days/.test(r)), rows.join(" | "));
    if (size !== "wide") await shot(p, `earlier-${size}`);
    await audit(p, `Earlier ${size}`);
    await p.ctx.close();
    e.close();
  }

  // a row that stands for many chats: counted in Days, never drawn as one chat
  const many = await serve({ mutate: (d) => {
    const e = d.board.events.find((x) => x.tool && x.k === "work" && x.day < d.board.events[0].day);
    d.board.events.push({ ...e, id: "more1", at: e.at - 1, t: "Chats started by another chat", line: null, link: null, up: "nobody", more: 144, old: 144, tok: 9e6, usd: 3 });
    return d;
  } });
  const y = await open(many);
  await settle(y);
  const boxes = await y.locator(".node b").allInnerTexts();
  check("many chats in one row: the tree counts them and draws no chat for them", !boxes.some((t) => /another chat/.test(t)) && /and 144 older/.test(await y.evaluate(() => document.body.textContent)));
  await y.click('[data-view="days"]');
  await settle(y, 300);
  const folds = await y.locator('summary[data-f^="rest:"]').allInnerTexts();
  check("many chats in one row: the day counts them", folds.some((t) => /\b145 more chats/.test(t)), folds.join(" | "));
  await y.evaluate(() => document.querySelectorAll('details[data-k^="rest:"]').forEach((x) => (x.open = true)));
  check("many chats in one row: the row says how many", /144 more, started by another chat/.test(await text(y)));
  await audit(y, "Many chats in one row");
  await y.ctx.close();
  many.close();

  // the demo: one partly priced project, one pinned quiet chat, and rows that still add up
  const d = demo(Date.now(), "full"), sum = (l) => l.reduce((x, y) => x + y, 0);
  const spent = Object.entries(d.live.spent), rows = (n) => d.board.tokens.slice(-3 * n);
  check("the demo has exactly one partly priced project", spent.filter(([, x]) => x.week[2]).map(([id]) => id).join() === "one-offs" && spent.filter(([, x]) => x.today[2] && x.all[2]).length === 1);
  check("its models include one with tokens and no price", d.live.spent["one-offs"].models.some((x) => x[2] === null && x[1] > 0));
  check("the demo has a pinned chat that is not at work", d.board.pinned.length === 1 && d.prefs.pins.some((x) => x.k === "chat" && x.id === d.board.pinned[0].id) && !d.live.chats.some((c) => c.id === d.board.pinned[0].id));
  const ok = (a, b) => Math.abs(a - b) < 0.001;
  check("rows still add up: today, in tokens and dollars", sum(spent.map(([, x]) => x.today[0])) === sum(rows(1).map((r) => r[2])) && ok(sum(spent.map(([, x]) => x.today[1])), sum(rows(1).map((r) => r[3]))));
  check("rows still add up: the week, in tokens and dollars", sum(spent.map(([, x]) => x.week[0])) === sum(rows(7).map((r) => r[2])) && ok(sum(spent.map(([, x]) => x.week[1])), sum(rows(7).map((r) => r[3]))));
  check("a day with unpriced tokens carries the mark in its row", rows(1).some((r) => r[4] === 1) && rows(1).every((r) => r[4] === undefined || r[4] === 1));
}

await browser.close();
console.log(`\n${results.length - failures} of ${results.length} checks passed; pictures in ${SHOTS}`);
process.exit(failures ? 1 : 0);
