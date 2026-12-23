// Desk in the browser: shows the last copy at once, then asks /api/all every 8 seconds while the page is visible. view.js draws; this file fetches, unlocks and listens.
// Two kinds of answer: { plain: true, live, board, prefs } from the person's own computer, and { boxes } from their Worker, locked with a key that never leaves the phone.
import { keys, lock, unlock, unb64url } from "./lock.js";
import { M, blank, chartPaths, esc, fixPrefs, flowing, liveKey, liveText, mainHTML, model, setCut, sheetHTML, sparkPaths } from "./view.js";

const $ = (s, r = document) => r.querySelector(s);
const KEY = "desk.k", // the key K, base64url: only on this phone
  COPY = "desk.copy", // the last answer, for an instant start; dropped after 14 days
  NOHINT = "desk.nohint", // the home-screen tip was closed for good
  KEEP = 14 * 864e5;
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const ui = { view: null, conn: "loading", copyAt: 0, sheet: null, chip: "", moving: null, renaming: null, saveErr: null, note: "", retry: false, pasteErr: "", copy: "", link: "", tab: false, app: false, nohint: false };
let D = null, // the newest answer: { plain, now, live, board, prefs, phone }
  got = 0, // this device's clock when D.now was right
  K = null, // { box, door }
  timer = 0,
  busy = false,
  drawn = "",
  edition = 0, // goes up when the board or the phone address changes
  unsent = false, // a change that is not saved yet: the screen keeps it, the next answer does not overwrite it
  saving = false,
  again = false;
const boxes = {}; // the last box of each name that was unlocked, so an unchanged one is not unlocked again

class Unpaired extends Error {}
class WrongKey extends Error {}
class Starting extends Error {}
class Waiting extends Error {}

// ---- the key: from the address, or what this device kept. It never goes into a cookie: a cookie is sent to the Worker.
const standalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
/** Takes the key out of a pasted link or a bare key. Returns false when it is not a key of 32 bytes. */
async function setKey(text) {
  const raw = (/[#&?]k=([\w-]+)/.exec(String(text)) || [null, String(text).trim()])[1];
  try {
    const bytes = unb64url(raw);
    if (bytes.length !== 32) return false;
    K = await keys(bytes);
    localStorage.setItem(KEY, raw);
    return true;
  } catch {
    return false;
  }
}
async function takeKey() {
  const frag = new URLSearchParams(location.hash.slice(1)).get("k");
  if (frag) history.replaceState(null, "", location.pathname + location.search); // the key does not stay in the address bar
  const text = frag || localStorage.getItem(KEY);
  if (text) await setKey(text);
}

// ---- the saved copy
function readCopy() {
  try {
    const c = JSON.parse(localStorage.getItem(COPY));
    if (c && Date.now() - c.saved < KEEP && c.d && Number.isFinite(c.d.now)) return c;
    localStorage.removeItem(COPY);
  } catch {}
  return null;
}
const saveCopy = () => {
  try {
    localStorage.setItem(COPY, JSON.stringify({ saved: got, d: D }));
  } catch {} // a full or closed store only costs the instant start
};

// ---- asking
async function ask() {
  const res = await fetch("/api/all", { headers: { "X-Desk": "1", ...(K && { Authorization: "Bearer " + K.door }) }, cache: "no-store", signal: AbortSignal.timeout(20000) });
  if (res.status === 401 || res.status === 403) throw K ? new WrongKey() : new Unpaired();
  if (res.status === 503) throw new Starting(); // the program is up but has not finished its first read
  const a = await res.json().catch(() => null);
  if (!res.ok || !a) throw new Error("no answer");
  if (a.plain) return { plain: true, now: a.now, live: a.live ?? null, board: a.board ?? null, prefs: a.prefs, phone: a.phone ?? null };
  if (!K) throw new Unpaired();
  const out = { plain: false, now: a.now, phone: null };
  for (const name of ["live", "board", "prefs"]) {
    const box = a.boxes && a.boxes[name];
    if (!box || typeof box.body !== "string") {
      out[name] = null;
      continue;
    }
    if (boxes[name]?.body !== box.body)
      try {
        boxes[name] = { body: box.body, doc: await unlock(K, name, box.body) };
      } catch {
        out[name] = null; // the sign-in word fitted, so the key is right: this box is from before --new-key and is about to be replaced
        continue;
      }
    out[name] = boxes[name].doc;
  }
  if (!out.live) throw new Waiting(); // paired, but the computer has not sent anything for this key yet
  return out;
}
async function fetchOnce() {
  const r = await ask();
  const mine = D ? D.prefs : blank();
  const theirs = fixPrefs(r.prefs);
  r.prefs = D && (unsent || saving || theirs.at <= mine.at) ? mine : theirs; // the newest change wins, on any device
  if (D && !unsent && !saving && mine.at > theirs.at) save(); // a change that was never saved, from an earlier visit
  const sig = (x) => JSON.stringify([x && { ...x.board, at: 0 }, x && x.phone]);
  if (!D || sig(r) !== sig(D)) edition++;
  D = r;
  got = Date.now();
  ui.conn = "ok";
  ui.copyAt = D.now;
  saveCopy();
}
async function cycle() {
  clearTimeout(timer);
  if (document.hidden) return;
  if (!busy) {
    busy = true;
    try {
      await fetchOnce();
    } catch (e) {
      if (e instanceof Unpaired || e instanceof WrongKey) {
        ui.conn = e instanceof WrongKey ? "wrongkey" : "unpaired";
        if (e instanceof WrongKey) localStorage.removeItem(COPY);
        D = null;
      } else ui.conn = e instanceof Starting ? "starting" : e instanceof Waiting ? "waiting" : "offline";
    }
    busy = false;
  }
  update();
  clearTimeout(timer);
  if (!document.hidden) timer = setTimeout(cycle, ui.conn === "starting" ? 2000 : 8000);
}

// ---- drawing
/** Replaces what is inside el, and keeps the focus and the rows that were opened. */
function put(el, html) {
  const open = [...el.querySelectorAll("details[open][data-k]")].filter((d) => d.checkVisibility?.() ?? true).map((d) => d.dataset.k),
    focus = el.contains(document.activeElement) && document.activeElement.dataset.f,
    top = el.scrollTop;
  el.innerHTML = html;
  for (const d of el.querySelectorAll("details[data-k]"))
    if (open.includes(d.dataset.k)) for (let up = d; up; up = up.parentElement.closest("details")) up.open = true; // what is being read stays open, also when it has just finished and moved into a bunch
  if (focus) el.querySelector(`[data-f="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  el.scrollTop = top;
}
/** Only numbers and marks change here, never the layout. A number that changed is tinted for a moment. */
function paint(tint) {
  for (const n of document.querySelectorAll("[data-live]")) {
    if (n.dataset.live === "stat") n.classList.toggle("on", flowing());
    const t = liveText(n.dataset.live);
    if (n.textContent === t) continue;
    n.textContent = t;
    if (tint && n.classList.contains("lnum") && !calm.matches) {
      n.classList.remove("fresh");
      void n.offsetWidth;
      n.classList.add("fresh");
    }
  }
  for (const s of document.querySelectorAll("[data-spark]")) if (M.nodes.get(s.dataset.spark)?.min) s.innerHTML = sparkPaths(M.nodes.get(s.dataset.spark));
  const chart = $("#lchart");
  if (chart) chart.innerHTML = chartPaths();
}
/** A wire from each circle to the ones it started, light along those that work. Measured, because names and opened rows push them apart. */
function wires() {
  for (const tree of document.querySelectorAll(".proj")) {
    const box = tree.getBoundingClientRect();
    let html = "",
      light = "";
    for (const li of tree.querySelectorAll(".node, .rest")) {
      const to = li.querySelector(".orb, .bunch"),
        from = li.parentElement.closest(".node, .rest")?.querySelector(".orb, .bunch") || tree.querySelector(".disc, .ring, .noplan");
      if (!from || !(to.checkVisibility?.() ?? true)) continue;
      const a = from.getBoundingClientRect(),
        b = to.getBoundingClientRect(),
        x = a.left + Math.min(a.width, a.height) / 2 - box.left,
        y = b.top + b.height / 2 - box.top,
        end = b.left - box.left,
        r = Math.min(14, end - x);
      const d = `M${x} ${a.bottom - box.top}V${y - r}Q${x} ${y} ${x + r} ${y}H${end}`,
        long = Math.round(y - a.bottom + box.top + end - x);
      html += `<path class="wire" pathLength="100" d="${d}"/>`;
      // the light keeps its size and about its speed, however long the wire is
      if (li.classList.contains("run")) light += `<path class="flow" style="--l:${long};--t:${Math.min(4.5, 1.6 + long / 260).toFixed(2)}s" d="${d}"/>`;
    }
    let svg = tree.querySelector(":scope > .wires");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "wires");
      svg.setAttribute("aria-hidden", "true");
      tree.append(svg);
      grown.observe(tree);
    }
    html += light;
    if (svg.dataset.was !== html) svg.innerHTML = svg.dataset.was = html; // the same wires keep their light running
  }
}
const grown = new ResizeObserver(wires);
/** The tree grows once, from the projects down, when Now opens. */
function grow() {
  document.querySelectorAll(".proj .node, .proj .rest").forEach((n, i) => n.style.setProperty("--i", Math.min(i, 14)));
  $("main").classList.add("grow");
  setTimeout(() => $("main").classList.remove("grow"), 1500);
}
// A redraw swaps every row. Under a finger it waits, or the tap would hit a row that is gone.
let held = false,
  late = false,
  lift;
addEventListener("pointerdown", () => (clearTimeout(lift), (held = true)), true);
addEventListener("click", () => (held = false), true); // first of all, so what the tap changes is drawn at once
for (const up of ["pointerup", "pointercancel"]) addEventListener(up, () => (lift = setTimeout(() => ((held = false), late && update()), 300)), true); // iOS sends the click a little after
const say = (h, p, extra = "") => ((drawn = ""), ($("main").innerHTML = `<div class="first"><h1>${h}</h1><p class="dim" role="status">${p}</p>${extra}</div>`));
function pairScreen() {
  const wrong = ui.conn === "wrongkey";
  say(
    wrong ? "This phone’s key does not open your data." : "This phone is not paired yet.",
    `${wrong ? "The key was changed or is wrong. " : ""}${ui.app && iOS ? "Open this page in Safari, tap Copy link, then come back here and tap Paste link. If Safari is not paired either, run <code>agent-desk phone</code> on your computer and scan the code it shows." : "On your computer run <code>agent-desk phone</code> and scan the code it shows with this phone’s camera. Or paste your link here."}`,
    `<form class="paste" data-paste><button type="button" class="btn primary" data-do="paste" data-f="paste">Paste link</button><label class="small" for="link">Or put the link in here</label><input id="link" name="link" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…/#k=…"><button class="btn">Pair this phone</button>${ui.pasteErr ? `<p class="err" role="alert">${esc(ui.pasteErr)}</p>` : ""}</form>`,
  );
}
function update() {
  if (ui.conn === "unpaired" || ui.conn === "wrongkey") {
    $("#sheet").open && $("#sheet").close();
    if (!$("[data-paste]")) pairScreen();
    return;
  }
  if (!D && ui.conn === "starting") return say("Reading your agents’ files…", "Keep this page open. The first read can take a minute when there is a lot of history, and then this page fills in by itself.");
  if (!D && ui.conn === "waiting") return say("Waiting for your computer…", "This phone is paired. Your computer sends its first data within a minute; keep it awake and keep this page open.");
  if (!D) return ui.conn === "offline" ? say("Desk can’t be reached.", "Check that your computer is on and agent-desk is running, then try again.", `<button class="btn primary" data-do="retry">Try again</button>`) : 0;
  ui.view ??= D.prefs.open === "days" ? "days" : "now";
  setCut(ui.conn !== "ok");
  model(D, D.now + Date.now() - got, ui);
  const key = JSON.stringify([ui, edition, liveKey(), D.prefs.at]);
  if (key === drawn) return paint(true);
  if ((late = held)) return; // drawn when the finger is up
  const first = !drawn;
  drawn = key;
  put($("main"), mainHTML(ui));
  const sheet = $("#sheet");
  if (sheet.open && document.activeElement?.tagName !== "INPUT") put(sheet, sheetHTML(ui.sheet)); // not under a name being typed
  grown.disconnect();
  wires();
  paint(false);
  if (first && ui.view === "now") grow();
}

// ---- what a person changes. It shows at once, then it is saved; a failed save says so.
function change(fn) {
  const p = structuredClone(D.prefs);
  ui.note = "";
  fn(p);
  p.at = Math.max(Date.now(), D.prefs.at + 1);
  D.prefs = fixPrefs(p);
  ui.saveErr = null;
  update();
  save();
}
async function save() {
  if (saving) return (again = true);
  saving = true;
  unsent = true;
  do {
    again = false;
    const p = D.prefs;
    try {
      const res = D.plain
        ? await fetch("/api/prefs", { method: "PUT", headers: { "Content-Type": "application/json", "X-Desk": "1" }, body: JSON.stringify(p), signal: AbortSignal.timeout(20000) })
        : await fetch("/api/box/prefs", { method: "PUT", headers: { "Content-Type": "application/json", "X-Desk": "1", Authorization: "Bearer " + K.door }, body: JSON.stringify({ at: p.at, body: await lock(K, "prefs", p) }), signal: AbortSignal.timeout(20000) });
      if (res.status === 409) {
        unsent = false; // somewhere else the settings are newer: the next answer shows them
        ui.saveErr = "Not saved: the settings were changed on another device. This screen now shows those.";
        ui.retry = false;
      } else if (!res.ok) throw new Error("answer " + res.status);
      else if (!again) (unsent = false), (ui.saveErr = null);
    } catch (e) {
      ui.saveErr = e instanceof TypeError || e.name === "TimeoutError" ? "Not saved. Desk can’t be reached, so this change shows on this screen only." : "Not saved. Desk answered with an error. Try again.";
      ui.retry = true;
      again = false;
    }
  } while (again);
  saving = false;
  update();
  if (!unsent) cycle();
}
const mine = (p, k, id) => p.pins.find((x) => x.k === k && x.id === id);
const hueOfPin = (k, id) => (k === "project" ? M.P(id).hue : M.P(M.nodes.get(id)?.p).hue);
const nameOfPin = (k, id) => (k === "project" ? M.P(id).name : M.nodes.get(id)?.t || "Chat");
const DO = {
  pin: (p, { k, id }) => mine(p, k, id) || p.pins.push({ k, id, size: "small", name: nameOfPin(k, id), hue: hueOfPin(k, id) }),
  unpin: (p, { k, id }) => (p.pins = p.pins.filter((x) => !(x.k === k && x.id === id))),
  size: (p, { k, id }) => (mine(p, k, id).size = mine(p, k, id).size === "big" ? "small" : "big"),
  up: (p, { k, id }) => move(p, k, id, -1),
  down: (p, { k, id }) => move(p, k, id, 1),
  hide: (p, { id }) => ((p.projects[id] = { ...p.projects[id], hide: true }), $("#sheet").close(), (ui.note = `Hid ${M.P(id).name}. Show it again in Settings.`)),
  show: (p, { id }) => delete p.projects[id]?.hide,
  to: (p, { id, p: to }) => ((p.chats[id] = { ...p.chats[id], p: to }), (ui.moving = null)),
  open: (p, { v }) => (p.open = v === "days" ? "days" : "now"),
  dollars: (p, { v }) => (p.dollars = v === "true"),
};
function move(p, k, id, by) {
  const i = p.pins.findIndex((x) => x.k === k && x.id === id),
    j = i + by;
  if (j >= 0 && j < p.pins.length) [p.pins[i], p.pins[j]] = [p.pins[j], p.pins[i]];
}
function openSheet(kind, id) {
  const s = $("#sheet");
  ui.sheet = { kind, id };
  s.innerHTML = sheetHTML(ui.sheet);
  if (!s.open) s.showModal();
  s.focus(); // the sheet, not its first button: iPhone Safari draws a ring around that one after a tap
  s.scrollTop = 0;
  update();
}
$("#sheet").addEventListener("close", () => {
  Object.assign(ui, { sheet: null, moving: null, renaming: null });
  update();
});
// A swipe on the dimmed page above a sheet does not scroll that page. iPhone Safari ignores overflow and touch-action here, and
// it also ignores this answer when the listener is only added as the sheet opens.
document.addEventListener("touchmove", (e) => $("#sheet").open && e.cancelable && e.touches[0].clientY < $("#sheet").getBoundingClientRect().top && e.preventDefault(), { passive: false });
document.addEventListener("click", (ev) => {
  const row = ev.target.closest("summary");
  if (row && row.closest(".proj")) {
    // one circle opens and the one before it closes: the row pressed stays under his finger
    const top = row.getBoundingClientRect().top;
    requestAnimationFrame(() => scrollBy(0, row.getBoundingClientRect().top - top));
  }
  if (ev.target.id === "sheet") return ev.target.close(); // a tap outside the sheet
  const b = ev.target.closest("[data-view],[data-chip],[data-sheet],[data-do],[data-close]");
  if (!b || b.disabled) return;
  const d = b.dataset;
  if ("close" in d) $("#sheet").close();
  else if (d.view) {
    ui.view = d.view;
    update();
    if (d.view === "now") grow();
    scrollTo(0, 0);
  } else if ("chip" in d) (ui.chip = d.chip), update();
  else if (d.sheet) openSheet(d.sheet, d.id);
  else if (d.do === "copylink") copyLink();
  else if (d.do === "hidetip") (ui.nohint = true), store(NOHINT, "1"), update();
  else if (d.do === "paste") pasteLink();
  else if (d.do === "retry") (ui.saveErr = null), (ui.retry = false), D && D.prefs.at ? save() : cycle();
  else if (d.do === "moving" || d.do === "renaming") {
    const key = d.do;
    ui[key] = ui[key] === d.id ? null : d.id;
    update();
    if (ui.renaming) $("#rn")?.select();
  } else if (DO[d.do]) change((p) => DO[d.do](p, d));
});
const store = (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch {} // a closed store only means the tip comes back
};
/** The link that pairs another copy of this page, with the key after the #. It goes to the clipboard, never to the Worker. */
async function copyLink() {
  const link = location.origin + location.pathname + "#k=" + localStorage.getItem(KEY);
  try {
    await navigator.clipboard.writeText(link);
    Object.assign(ui, { copy: "ok", link: "" });
  } catch {
    Object.assign(ui, { copy: "fail", link }); // refused: the link is shown in a field to copy by hand
  }
  update();
  if (ui.copy === "fail") ($("#sheet").open ? $("#sheet") : $("main")).querySelector(".lk")?.select();
}
/** Pairs with a link, and says in plain words when it cannot. */
async function tryLink(text) {
  if (await setKey(text)) return (ui.pasteErr = ""), (ui.conn = "loading"), cycle();
  ui.pasteErr = text.trim() ? "That does not look like a link from agent-desk phone. Scan the code again, or copy the whole link." : "Nothing was pasted. Copy your link first, then tap Paste link. Or press and hold in the field and tap Paste.";
  showErr();
}
function showErr() {
  const f = $("[data-paste]");
  f.querySelector(".err")?.remove();
  f.insertAdjacentHTML("beforeend", `<p class="err" role="alert">${esc(ui.pasteErr)}</p>`);
}
async function pasteLink() {
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    ui.pasteErr = "Your phone did not let Desk read what you copied. Press and hold in the field below, tap Paste, then tap Pair this phone.";
    showErr();
    return $("#link").focus();
  }
  tryLink(text);
}
document.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  if ("rename" in f.dataset) {
    const name = new FormData(f).get("n").trim().slice(0, 80);
    ui.renaming = null;
    change((p) => {
      const o = (p.projects[f.dataset.rename] = { ...p.projects[f.dataset.rename] });
      name ? (o.name = name) : delete o.name; // empty puts the first name back
    });
  } else if ("paste" in f.dataset) {
    tryLink(new FormData(f).get("link"));
  }
});
document.addEventListener("visibilitychange", () => (document.hidden ? clearTimeout(timer) : cycle()));
addEventListener("online", cycle);
addEventListener("pageshow", (e) => e.persisted && cycle());

// ---- start: the key, the saved copy, then the network
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); // iPadOS says it is a Mac
ui.app = standalone();
ui.tab = iOS && !ui.app; // a browser tab on iPhone or iPad: the home-screen app will not get this key by itself
try {
  ui.nohint = localStorage.getItem(NOHINT) === "1";
} catch {}
await takeKey();
const copy = readCopy();
if (copy && (copy.d.plain || K)) {
  D = copy.d;
  got = copy.saved;
  ui.conn = "copy";
  ui.copyAt = D.now;
  update();
}
cycle();
