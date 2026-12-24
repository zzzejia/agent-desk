# agent-desk

See on your phone what your coding agents (Claude Code, Codex, Antigravity) are doing, who started whom, and how many tokens they use. It runs on your computer and, if you want, on your own free Cloudflare account. Nobody else hosts anything.

![What agent-desk shows](docs/now.png)

```
npx github:zzzejia/agent-desk
```

You need a Mac with [Node](https://nodejs.org) 22.18 or newer and git (`npx` uses git to fetch the program from GitHub). The command copies the program to `~/.agent-desk`, starts it with your computer, opens the page in your browser, and asks "Put it on your phone too?". Say yes to put the page on your own Cloudflare account: a browser window opens for the login (the free plan is enough), and at the end a QR code appears. Scan it with your phone (an iPhone needs iOS 16.4 or newer).

To keep it on your iPhone's home screen: open the link in Safari, tap Copy link at the top, then Share, then Add to Home Screen. Open it from the home screen and tap Paste.

If your terminal says `agent-desk: command not found`, type `~/.agent-desk/agent-desk` instead, for example `~/.agent-desk/agent-desk status`.

## What you see

- **Now** opens first: tokens a minute right now and a 15-minute chart, your pinned projects and chats, what is at work and who started whom, and the chats that wait for an answer from you. Tokens come first and the dollars follow in small type ("2.6M ≈ $1.70"). A "≥" before the dollars means some tokens come from a model with no known price and are left out of the dollars, so the real figure is higher.
- **Days**: tokens per day for the last 14 days, and what each day finished, for the last 8 days.

Where there is no reading, the page says "no reading" or "no price". It never shows a made-up zero.

## Make it yours

Open a project or a chat on the page and use its buttons. A change made on the computer shows on the phone and the other way round.

- **Pin** a project or a chat to keep it on top of Now. A pinned chat keeps its card even when it has been quiet for days.
- **Big or small**: make a pinned card bigger or smaller, and move it up or down.
- **Rename** a project.
- **Hide** a project. The settings list the hidden ones, each with a button to show it again.
- **Move** a chat to another project ("Project: ... change").
- **Open on Now or Days**: choose in the settings (the button at the top right).
- **Dollars off**: in the settings, under "Dollars after tokens", choose Hide.

## What it reads, and what leaves your computer

It reads, and never writes to:

- Claude Code: `~/.claude` (or `CLAUDE_CONFIG_DIR`), and the Claude app's chat list when it is there.
- Codex: `~/.codex` (or `CODEX_HOME`).
- Antigravity: `~/.gemini`. This format is not documented; what cannot be read is shown as missing, not guessed.

To see which chats are running and how much code you saved, it also runs `ps` and `lsof` (on Codex processes) and `git log` in the project folders your agents worked in. All three only read. It does not open sign-in files, `.env` files or keys.

Without the phone step, nothing leaves your computer. The page is served on `127.0.0.1` only.

With the phone step, a few times a minute the program sends three things to the Worker on your Cloudflare account: what is at work now, the board (token totals per day for 14 days, and finished work for the last 8 days) and your settings. They hold project and chat names, a title (your own first words when a chat has none), one line about what a chat did, questions an agent waits on, model names, times and token counts.

**Locked on your computer, key never sent.** Everything is locked on your computer (gzip, then AES-256-GCM, with a 32-byte key) before it leaves, and the key is never sent. The Worker stores only the locked boxes and a hash of a sign-in word made from the key. Cloudflare sees the size and timing of the boxes and your IP address, not their content. Nothing goes to us or anyone else.

**What you still trust.** The page itself is delivered by your own Worker, so you trust Cloudflare (and your own account) to deliver the page unchanged. A changed page could read what your phone shows. The key reaches the phone in the part of the link after `#`, which browsers do not send anywhere, and stays on the phone. To lock out a phone, run `agent-desk phone --new-key` and scan the new QR code.

Also contacted: GitHub (`npx github:` and `update` fetch the program), npm (to fetch wrangler, Cloudflare's own tool, with its usage reports turned off) and Cloudflare (login and deploy). The first phone step downloads about 200 MB through `npx` (wrangler and its runtime).

## What it costs

Nothing, on Cloudflare's free plan. One computer and one phone, with an agent working all day, use about 22,000 of the 100,000 Worker requests and 8,000 of the 100,000 database rows allowed a day. Everything on your Cloudflare account shares these limits; when a day is used up, the phone shows old data until midnight UTC. The sums are in [docs/how-it-works.md](docs/how-it-works.md); Cloudflare's limits can change, so check them there too.

## Other commands

- `agent-desk status`, `stop` (until you next log in), `start`, `update`.
- `agent-desk phone --domain desk.example.com`: your own address (the domain must be on that Cloudflare account).
- `agent-desk phone --name my-desk`: another name for the Worker, if "agent-desk" is already used in your account by something else (it is never overwritten).
- `agent-desk demo`: the page with made-up data on `http://127.0.0.1:4792`. Nothing is read.
- After you upgrade Node, if the page goes stale, run `npx github:zzzejia/agent-desk` again: it writes the start-up entry with the new Node path.
- Everything is in `~/.agent-desk` (`AGENT_DESK_HOME` moves it). `log.txt` there holds short notes without chat text.

If the Cloudflare step fails it says why: no internet, no Cloudflare account yet, no `workers.dev` name yet (you pick it once in the dashboard), several accounts (it asks which), a name already taken.

## Remove

```
agent-desk remove
```

It lists what goes, then asks: the start-with-the-computer entry, `~/.agent-desk` (settings, saved totals, the key), and on Cloudflare the Worker and its database. It never touches your agents' files. It leaves the Cloudflare login on this computer (run `npx wrangler logout` to end it) and the `npx` download cache (delete `~/.npm/_npx` to get the space back). If Cloudflare cannot be reached it tells you what to delete by hand in the dashboard.

## Not there yet

- It shows one computer. If you run the phone step on a second computer with the same Cloudflare account, it asks first and then moves the page to that computer; the first one stops showing up.
- The phone shows what the computer last sent, so a sleeping computer shows old data.
- Made and tested on a Mac. The Linux part is written, but nobody has tried it yet. Windows is not supported.
- It only reads. It cannot start, stop or answer your agents.
- Antigravity support is best effort.

How it works inside: [docs/how-it-works.md](docs/how-it-works.md).

## How to help

Found a bug or want something changed? Open an issue on GitHub and say what you saw on the page. Pull requests are welcome: run `npm test` first, and keep the code short.

## Licence

MIT. See [LICENSE](LICENSE).
