# How agent-desk works

## Pieces

- `bin/agent-desk.js`: the command. Sets up, starts, stops, removes.
- `src/server.js`: the loop that reads your agents' files (`collect`), serves the page on `127.0.0.1:4791`, and sends to the phone.
- `src/send.js`, `src/crypto.js`: locked boxes and the calls to the Worker.
- `src/cloud.js`: puts the Worker on your Cloudflare account through wrangler (pinned version, run with `npx`).
- `src/autostart.js`: a launchd entry on a Mac, a systemd user unit on Linux.
- `cloud/worker.js`, `cloud/wrangler.json`: the Worker and its settings. `page/` is copied into the Worker as its static files.
- `src/store.js`: `~/.agent-desk` (mode 700): `app/` (the program), `state.json` (the saved totals), `prefs.json`, `cloud.json` (address and key, mode 600), `log.txt`, `deploy/` (what wrangler deploys from).

## The loop

Every 8 seconds while a chat runs, else every 30 seconds: `collect` gives `{ live, board }`. The page on the computer shows each one. To the phone, `live` goes every second time (about every 16 seconds) while a chat runs, and `board` at most every 30 seconds and only when it changed (its `at` ignored). When the last chat stops, both go at once. Settings come back from the phone at most every 30 seconds (one `GET /api/all`); a newer `at` wins and is saved. A settings change made on the computer is sent at once. A failed send is noted in `log.txt` once and shown by `agent-desk status`; the loop carries on.

Local API (loopback only; any `Host` except `127.0.0.1`, `localhost` and `*.ts.net` is refused):

- `GET /api/all` gives `{ now, live, board, prefs, plain: true, phone: address or null }`. 503 `{error:"starting"}` until the first read is done.
- `PUT /api/prefs` needs the header `X-Desk: 1`. Answers `{ok:true}`; an older `at` than the saved one gets 409 `{ok:false, prefs}`.
- `GET /api/status` gives the process, the phone address, the last send and the tools found.

## Locked boxes

K is 32 random bytes, shown as base64url. From K, HKDF-SHA256 (empty salt, 32 bytes out):

- lock key: info `agent-desk box`
- sign-in word: info `agent-desk door`, written as base64url

A box is `base64( nonce(12 random bytes) + AES-256-GCM( gzip( JSON ) ) + tag(16) )`. The box name (`live`, `board` or `prefs`) is the additional data. The `at` of a box is the `at` of the document in it.

The Worker keeps `DOOR`, the lowercase hex SHA-256 of the sign-in word (UTF-8), as a variable. K and the lock key are never sent to it: a phone keeps K in the part of the link after `#`, which a browser does not send. The Worker does deliver the page that handles K in the phone, so whoever runs it (your account, on Cloudflare) could in principle serve a changed page. That is the trust the README names.

## The Worker

All `/api/*` calls need `Authorization: Bearer <sign-in word>`, compared as a hash in constant time. Everything else is the page, served from the static files, so every answer can carry the same headers.

- `GET /api/all` gives `{ now, boxes: { live: {at, body}, board: {at, body}, prefs: {at, body} } }`; a box nobody has written yet is left out.
- `PUT /api/box/live|board|prefs` takes `{ at, body }` (body is base64, 1.5 MB at most). `prefs` is only taken when `at` is not older than the saved one; an older one gets 409, and the sender fetches the newer settings.
- One D1 table, `boxes(name, at, body)`, made by the first write. When the free plan's day is used up (all apps of the account share it), the answer is 429 until midnight UTC. At most three rows ever.

The free plan allows 10 ms of CPU per request. A normal box is tens of KB, which is far below that; a box near the 1.5 MB limit may not fit.

## Putting it on Cloudflare

`agent-desk phone`:

1. `wrangler whoami --json`. Not logged in: `wrangler login` opens the browser. More than one account: it asks and remembers the answer.
2. `wrangler versions list --name <name> --json`. A Worker of that name that does not carry the tag `agent-desk` is never touched. One that does, but was made from another computer (no `cloud.json` here), is only moved after a yes.
3. Writes `~/.agent-desk/deploy` (the Worker, the page as `public/`, `wrangler.json` with `DOOR`). The D1 binding has no id; wrangler (4.45 or newer) makes the database by itself and finds it again on the next deploy. A database of that name that this computer did not make is never used.
4. `wrangler deploy --tag agent-desk`, with `WRANGLER_OUTPUT_FILE_PATH` set so the address is read from wrangler's own result file and not from its text.
5. Waits until `https://<address>/api/all` answers 200 to the new sign-in word (after a new key, Cloudflare serves the old version for up to a minute), saves `cloud.json`, shows the QR code of `https://<address>/#k=<K>`.

`agent-desk remove` runs `wrangler delete` and `wrangler d1 delete` for the same names.

## Limits (Cloudflare free plan, read on 23 December 2026)

Workers: 100,000 requests a day, 10 ms CPU a request. D1: 100,000 rows written and 5 million rows read a day, 5 GB. Static page files are served through the Worker, so they count as requests too; the page should cache them in its service worker.

The page must ask for `/api/all` no more often than every 8 seconds, or the sums below no longer hold.

## What it costs on the free plan

The limits that matter are 100,000 Worker requests a day and 100,000 D1 rows written a day. In the worst case, an agent working all day:

| | per day |
|---|---|
| computer sends "now" every 16 s | 5,400 requests, 5,400 rows written |
| computer sends the last 8 days when it changed (every 32 s at worst) | 2,700 requests, 2,700 rows written |
| computer checks for settings from the phone, every 30 s | 2,880 requests |
| a phone with the page open all day, asking every 8 s | 10,800 requests |
| **one computer and one phone** | **about 22,000 requests, 8,100 rows written** |

Four phones open all day still stay under 60,000 requests. When nothing runs, the computer sends every 30 s. If a limit is passed, Cloudflare refuses calls until midnight UTC; the page then shows old data.
