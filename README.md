# agent-desk

A phone page that shows what your coding agents (Claude Code, Codex, Antigravity) are doing right now, who started whom, and how many tokens they use. It runs on your computer and, if you want, on your own free Cloudflare account. Nobody else hosts anything.

![What agent-desk shows](docs/now.png)

## Install

You need a Mac or Linux computer with [Node](https://nodejs.org) 22.18 or newer, and git (`git --version` shows whether you have it; `npx` fetches the program from GitHub with it).

```
npx github:zzzejia/agent-desk
```

That one command copies the program to `~/.agent-desk`, starts it with your computer, opens the page in your browser, and asks "Put it on your phone too?". Say yes to put the page on your own Cloudflare account. A browser window opens for the Cloudflare login (make an account there if you have none; the free plan is enough). At the end you get a QR code: scan it with your phone.

On iPhone, open it in Safari and use Share, then Add to Home Screen.

## What you see

- **Now** opens first: tokens a minute right now and a 15-minute chart, then your pinned projects and chats, what is at work and who started whom, and the chats that wait for an answer from you. Tokens come first and the dollars follow in small type ("2.6M ≈ $1.70").
- **Days**: tokens per day for the last 14 days, and what each day produced.
- You can pin projects and chats, make some of them bigger, rename or hide projects, and move a chat to another project. Changes made on the computer show on the phone and the other way round.

Where there is no reading, the page says "no reading" or "no price". It never shows a made-up zero.

## What it reads, and what leaves your computer

It reads, and never writes to:

- Claude Code: `~/.claude` (or `CLAUDE_CONFIG_DIR`), and the Claude app's chat list when it is there.
- Codex: `~/.codex` (or `CODEX_HOME`).
- Antigravity: `~/.gemini`. This format is not documented; what cannot be read is shown as missing, not guessed.

To see which chats are running and how much code you saved, it also runs `ps`, `lsof` (on Codex processes) and `git log` in the project folders your agents worked in. All three only read. It does not open sign-in files, `.env` files or keys.

Without the phone step, nothing leaves your computer. The page is served on `127.0.0.1` only.

With the phone step, every few seconds the program sends three things to the Worker on your Cloudflare account: what is at work now, the last 8 days, and your settings. These hold project and chat names, a title (your own first words when a chat has none), one line about what a chat did, questions an agent waits on, model names, times and token counts. They are locked on your computer with a 32-byte key before they leave (gzip, then AES-256-GCM). The Worker stores only the locked boxes and a hash of a sign-in word made from the key. Cloudflare sees the size and timing of the boxes and your IP address, not their content. Nothing goes to us or anyone else.

One honest limit: your phone needs the key too. The QR code holds it in the part of the link after `#`, which browsers do not send anywhere. But in a browser tab the page also keeps it for one hour in a cookie so that the home-screen app can pick it up (iPhone does not share storage between Safari and a home-screen app). During that hour the key is sent to your Worker with each request. The Worker's code (`cloud/worker.js`) does not store or log it, and it runs on your account, but while a phone is being paired the key does pass through your own Worker, and Cloudflare runs that Worker. If you do not like that, pair in the home-screen app only, or use "Paste your link" in the page. To lock out a phone, run `agent-desk phone --new-key`.

Also contacted: GitHub (`npx github:` and `update` fetch the program), npm (to fetch wrangler, Cloudflare's own tool, with its usage reports turned off) and Cloudflare (login and deploy). The first phone step downloads about 200 MB through `npx` (wrangler and its runtime).

## What it costs

Nothing, on Cloudflare's free plan. The limits that matter are 100,000 Worker requests a day and 100,000 D1 rows written a day. In the worst case, an agent working all day:

| | per day |
|---|---|
| computer sends "now" every 8 s | 10,800 requests, 10,800 rows written |
| computer sends the last 8 days when it changed (every 8 s at worst) | 10,800 requests, 10,800 rows written |
| computer checks for settings from the phone, every 30 s | 2,880 requests |
| a phone with the page open all day, asking every 8 s | 10,800 requests |
| **one computer and one phone** | **about 35,000 requests, 21,600 rows written** |

Four phones open all day still stay under 70,000 requests. When nothing runs, the computer sends every 30 s. If a limit is passed, Cloudflare refuses calls until midnight UTC; the page then shows old data. Check the numbers yourself in Cloudflare's docs ("Workers limits", "D1 pricing"), they can change.

## Change things

- Pin, resize, rename, hide, move: in the page.
- `agent-desk phone --domain desk.example.com`: your own address (the domain must be on that Cloudflare account).
- `agent-desk phone --name my-desk`: another name for the Worker, if "agent-desk" is already used in your account by something else (it is never overwritten).
- `agent-desk phone --new-key`: all phones paired before are locked out; scan the new QR code.
- `agent-desk status`, `stop` (until you next log in), `start`, `update`.
- After you upgrade Node, if the page goes stale, run `npx github:zzzejia/agent-desk` again: it writes the start-up entry with the new Node path.
- `agent-desk demo`: the page with made-up data on `http://127.0.0.1:4792`. Nothing is read.
- Everything is in `~/.agent-desk` (`AGENT_DESK_HOME` moves it). `log.txt` there holds short notes without chat text.

If the Cloudflare step fails it says why: no internet, no Cloudflare account yet, no `workers.dev` name yet (you pick it once in the dashboard), several accounts (it asks which), a name already taken.

## Remove

```
agent-desk remove
```

It lists what goes, then asks: the start-with-the-computer entry, `~/.agent-desk` (settings, saved totals, the key), and on Cloudflare the Worker and its database. It never touches your agents' files. It leaves the Cloudflare login on this computer (run `npx wrangler logout` to end it) and the `npx` download cache (delete `~/.npm/_npx` to get the space back). If Cloudflare cannot be reached it tells you what to delete by hand in the dashboard.

## Not there yet

- Version 1 shows one computer. If you run the phone step on a second computer with the same Cloudflare account, it asks first and then moves the page to that computer; the first one stops showing up.
- The phone shows what the computer last sent, so a sleeping computer shows old data.
- Mac and Linux only. Windows is not supported.
- It only reads. It cannot start, stop or answer your agents.
- Antigravity support is best effort.

How it works inside: [docs/how-it-works.md](docs/how-it-works.md).

## Licence

MIT. See [LICENSE](LICENSE).
