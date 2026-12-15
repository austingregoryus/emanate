<p align="center">
  <img src="docs/logo.png" alt="Emanate" width="128" height="128">
</p>

<h1 align="center">Emanate</h1>

<p align="center"><strong>Browsing noise from a real browser.</strong></p>

<p align="center">Fictional personas, each with a browser profile of its own, read the web while you are away,<br>so that the advertising profile attached to your connection says less about you.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-ff8f5e"></a>
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-8d8a95"> <img alt="Linux: build from the source" src="https://img.shields.io/badge/Linux-from%20the%20source-8d8a95"> <img alt="macOS: still to be done" src="https://img.shields.io/badge/macOS-still%20to%20be%20done-8d8a95">
  <img alt="No account, no server, no telemetry" src="https://img.shields.io/badge/no%20account%20%C2%B7%20no%20server%20%C2%B7%20no%20telemetry-edebe6">
  <a href="docs/FINDINGS.md"><img alt="Findings so far" src="https://img.shields.io/badge/findings-8ad6bf"></a>
</p>

---

## The idea

Every advertising profile starts with behaviour: what a connection searches for, which pages it opens, how long it stays. Emanate adds behaviour that is not yours. While you are away from the computer, it reads the public web as one fictional persona after another — a sourdough baker, a fly fisher, someone shopping for a first car — each in a browser profile of its own, in the Chrome or Edge already installed, at a human pace.

It is noise, not a mask. Nothing about you is hidden: your address, your machine and your own browser stay exactly as they are, and nothing is blocked. What changes is that the picture built from this connection now also contains a few dozen reading lives that never happened.

Whether that makes the picture any *less accurate* is the fair question, and the app carries its own measurement of what it can see. In short: after five days, the personas' browser profiles were being treated as the people they pretend to be, beyond doubt for 8 of 34. Whether that reaches the profile attached to *you* is not something the app can measure. The details, with everything that is still unknown, are in [Findings so far](docs/FINDINGS.md).

Emanate is a window and a tray icon for one PC. It is made for Windows first; the same source builds for Linux, and a Mac build is still to be done. It has no account, no server, no telemetry and no auto-updater. It is at 0.1.1, and a one-person project: read the findings before deciding what to expect from it.

## Contents

- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [What Emanate never does](#what-emanate-never-does)
- [Findings so far](#findings-so-far)
- [Install](#install)
- [Using Emanate with a DNS ad blocker](#using-emanate-with-a-dns-ad-blocker)
- [Your own AI](#your-own-ai)
- [Command line](#command-line)
- [Settings reference](#settings-reference)
- [Where data lives](#where-data-lives)
- [The two checks, honestly](#the-two-checks-honestly)
- [Privacy and security](#privacy-and-security)
- [Known limits](#known-limits)
- [Development](#development)
- [License](#license)

## Screenshots

The pictures show the real window, filled with made-up activity.

<p align="center">
  <img src="docs/screenshots/overview.png" alt="The Overview page" width="49.4%">
  <img src="docs/screenshots/effect-check.png" alt="The Effect check page" width="49.4%">
</p>

<details>
<summary><strong>Personas, stats and the log</strong></summary>
<br>
<p align="center">
  <img src="docs/screenshots/personas.png" alt="The Personas page" width="49.4%">
  <img src="docs/screenshots/stats.png" alt="The Stats page" width="49.4%">
</p>
<p align="center">
  <img src="docs/screenshots/price-check.png" alt="The Price check page" width="49.4%">
  <img src="docs/screenshots/log.png" alt="The Log page" width="49.4%">
</p>
</details>

<details>
<summary><strong>Settings, and personas written with a local model</strong></summary>
<br>
<p align="center">
  <img src="docs/screenshots/settings.png" alt="The Settings page" width="49.4%">
  <img src="docs/screenshots/settings-browser.png" alt="The browser and DNS filter settings" width="49.4%">
</p>
<p align="center">
  <img src="docs/screenshots/settings-ai.png" alt="The AI server settings" width="49.4%">
  <img src="docs/screenshots/personas-fresh.png" alt="Writing personas and fresh searches with a local model" width="49.4%">
</p>
<p align="center">
  <img src="docs/screenshots/persona-made.png" alt="A persona written with a local model" width="49.4%">
</p>
</details>

## How it works

### A session

1. **A persona is chosen:** one that is switched on and still has a page it may read today — the one that has gone longest without a session.
2. **Its browser opens:** the Chrome or Edge already on the machine, with the persona's own profile folder. Nothing about the browser is disguised — no automation flags, no forged headers, the real user agent and client hints.
3. **It arrives at 5 to 8 sites**, never the same host twice. About a third of the arrivals go through a real search on Bing (DuckDuckGo as the fallback): the query is typed, the first ordinary result for that site is clicked, and the visit counts as a search arrival only if the site really received the search engine as its referrer. The rest are typed-in visits with no referrer at all.
4. **It reads.** Four to twelve seconds on each page, with real mouse-wheel scrolling, and up to two more pages on the same site through a link filter that never follows a cart, checkout, sign-in, account, sponsored, affiliate or download link.
5. **The browser closes.** What is written down is the site, how it was reached, and counts: pages read, and which advertising services answered.

A bot check is never solved. The page is skipped and the site earns a strike; after three, the page is set aside for that persona, with the reason shown on its card.

### When it runs

Never, until Background mode is switched on. Then, after two quiet minutes on the keyboard and mouse, one session is arranged five to forty minutes later, and the moment the computer is in use again the session is wound down. One browser activity at a time, a daily budget (24 sessions by default), a per-site daily cap (3), and optional active hours. **Run one session now** starts one by hand at any time, and it runs to its end whether or not you stay.

### Personas

32, in two packs. **Everyday** (24, six of them on by default): a sourdough baker, a backyard gardener, a road cyclist, a houseplant parent and so on. **High-value** (8, all off by default): the kinds of shopper that advertising pays most to reach. Each has 14 to 18 hand-vetted public pages and four searches of its own.

None is about health, politics, religion, sexuality, money trouble, family, age, origin, weapons, alcohol, drugs or gambling. That rule is checked in code, for the written personas and for any made later with a model.

### What it counts

A third-party request is one whose registrable domain differs from the page's, and it is counted only when it is answered. The Stats page shows, per day and per persona, pages read, how many arrived through a search, and which advertising and analytics services were there to see it.

## What Emanate never does

Enforced by policy tests in `npm test`:

- **Never reads or copies your real browser profile.** Every persona gets a profile folder of its own, created empty by Emanate.
- **Never disguises the browser.** No user-agent overrides, no forged `Referer` headers, no `--disable-blink-features`, no `--no-sandbox`, no `--headless`.
- **Never clicks an advertisement, fills a form, signs in, solves a bot check, or downloads a file.** Downloads are refused outright. A page that turns out to ask for a sign-in is left at once.
- **No telemetry, no analytics, no auto-updater, and no network access for the app's own window.** The window runs sandboxed with `contextIsolation`, no Node integration, a Content Security Policy of `default-src 'self'; connect-src 'none'`, a bundled font (Public Sans), and a network filter that cancels anything that is not local.
- **Never browses on its own until you turn Background mode on.**
- **Never talks to a language model, or lets one act, until you set one up.** Even then the model supplies words and nothing else: see [Your own AI](#your-own-ai).

## Findings so far

A snapshot from 13 December 2026: eleven runs of the effect check over five days, on one PC behind one home connection. The full write-up, with what the numbers do and do not show, is in **[docs/FINDINGS.md](docs/FINDINGS.md)**.

- **8 of 34 personas** were shown more advertising about their interest than a clean profile on the same pages, beyond doubt: ahead in 8 to 11 runs out of 10 or 11, behind in none, and still called after allowing for 34 personas being checked at once.
- **Most of that was the personas' own sites following them around:** 190 of the 219 on-topic adverts. Advertising about the interest from *other* advertisers was rare — 29 adverts, across three personas.
- **26 personas cannot be seen either way.** The ten pages the check read up to that snapshot carry almost no advertising about their interests; twelve more pages have been added since, to give it more to go on. That is "nothing to compare", not "no effect".
- **The price check has seen no stable difference.** Of 114 comparisons, 106 showed the same price to a persona's profile and to a fresh one; 4 showed the persona a higher price; none a lower one.

## Install

**Windows 10 or 11 (x64), with Google Chrome or Microsoft Edge installed.**

### Ready-made build

On the [releases page](https://github.com/AustinGregoryUS/emanate/releases/latest):

- **`Emanate-Setup-<version>.exe`** installs for your Windows account only. No administrator rights, no auto-updater.
- **`Emanate-<version>.exe`** is portable: run it from any folder.

Each release's notes give the SHA-256 of both files.

The builds are not code-signed, so Windows asks you to confirm the first time ("More info", then "Run anyway"). That is what a build from one person looks like.

### From source

Requires Node.js 22 or later.

```bash
npm install
npm run setup-electron   # puts Electron in place; needed when npm is set not to run install scripts
npm start
```

With npm's default settings, `npm install` alone puts Electron in place. `npm run setup-electron` is for machines where install scripts are switched off: it takes Electron's official download from its cache, or from Electron's own release page, and checks it against the checksum shipped inside the package.

### Linux and macOS

The same source builds for Linux, with Google Chrome or Microsoft Edge installed, and is set up to build for macOS too. Neither has a ready-made build on the releases page yet.

- **Linux:** `npm run dist` writes one file, `Emanate-<version>-<processor>.AppImage`, into `dist/`. It runs without being installed. On Ubuntu it wants `libfuse2` first (`sudo apt install libfuse2`; `libfuse2t64` on 24.04), or it can be started with `--appimage-extract-and-run` instead. Background mode from the command line needs the system's idle time, which a desktop session answers, or `xprintidle` where it is installed.
- **macOS: still to be done.** The tests pass on a Mac, but the app itself has not been built or run on one. The build is set up for it: on a Mac, `npm run dist` is meant to write two disk images into `dist/`, one for Intel and one for Apple Silicon. Neither would be signed with a developer certificate: each is signed on the spot, with no identity behind it, so the app holds together but macOS does not know who made it. A build made on the Mac itself should run as it is; one downloaded from elsewhere is stopped the first time, until it is allowed under System Settings → Privacy & Security → Open Anyway.

### First run

1. **Run one session now** on the Overview page opens a browser and reads as one persona, once. Watch what it does.
2. Look over **Personas** and switch on what you want.
3. Switch on **Background mode** — in Settings, on the Overview, or from the tray icon — when you are ready for it to run by itself.

## Using Emanate with a DNS ad blocker

If your network blocks advertising domains at the DNS level (Pi-hole, AdGuard Home, NextDNS, ControlD, a router), advertising is blocked for the personas too. There is then little for them to add, and the effect check stays at **Too few ads to tell**.

You do **not** have to open your network to advertising:

1. Open **Settings → Browser → Advertising and your DNS filter**.
2. Choose a public DNS-over-HTTPS resolver for the personas' browsers:
   - **Quad9** — blocks known malicious domains, lets advertising through.
   - **Cloudflare** or **Google** — block nothing.
3. Emanate writes the browser's own secure-DNS setting into **its persona profiles only** (`profiles/<id>/Local State` in the data folder).

Your own browser, your system, and every other device on your network stay filtered exactly as before.

## Your own AI

Optional, and off until you set it up. Emanate can write new personas, and fresh searches for the ones you have, with a language model you run yourself. One principle runs through all of it: **the model advises, the code acts.**

### How it works

| | The model | Emanate's code |
|---|---|---|
| Who the person is | Writes a name and a one-line description. | Refuses anything intimate, on the name and the description alike. |
| What they search for | Writes 8 to 20 searches. | Keeps only words a person could type. An address or a `site:` trick is dropped. |
| Which pages the persona reads | Never sees a page, and is never asked for an address. | Runs the searches on real search engines, opens every candidate once, and keeps a page only if it loads, stays on its own site, has a title, and asks for neither a bot check nor a sign-in. |
| Browsing | Never. | Opens the browser, reads, and leaves. |

### Setting it up

1. **Settings → AI server.** Enter the address of any OpenAI-compatible server on your network (Ollama, LM Studio, llama.cpp, vLLM, Open WebUI, or a router in front of them) and a model name. Most home servers need no API key.
2. Press **Check the server.** Emanate asks what the server has in memory and sends the named model one small question. It shows what is ready and, separately, what the server would have to load. Checking never loads anything: on a server that keeps large models on disk, loading one is your decision.
3. **Personas → Make a persona with your AI.** Say what the person is into, or leave it empty and let the model choose, then press **Write persona**.

### What happens

1. The model writes **who the person is** and **what they would type into a search engine**. It is shown the name and one-line description of every persona that already exists, so that it does not repeat one.
2. Emanate runs those searches on Bing and DuckDuckGo in a throwaway browser profile (deleted afterwards) and keeps only clean `https` pages on sites no persona reads yet — never advertisements, platforms, shorteners or trackers.
3. The results are opened best first: pages that share more of the searches' words, pages that several searches agreed on, and plain addresses before pages written for search engines. Three kinds are left for last and opened only if there would otherwise be too few: a page that shares no word with the searches, a copy of a page already listed, and a page that shares none of the words the persona's name is built from.
4. **Every candidate is opened once and checked.** At most 45 pages are opened, at most 3 per site.
5. Only if at least 8 sites pass is the persona made, with 8 to 14 sites. **It starts switched off**, like any new persona, and can be removed from its card along with its browser profile.

A run takes two to five minutes per persona. **Stop** ends it after the page it is on.

### What is enforced, whatever the model says

- **Nothing intimate.** Checked in code on the name, the description, each search and the brief itself.
- **Only words.** Addresses come from search engines, never from the model.
- **A model that hands back the example from its instructions** (small models do this) is caught, told why, and asked again, up to three times.
- **An answer that shares no word with your brief** is turned down and asked for again. If the third answer is still off the brief, it is kept and its card says so.
- **Made personas are validated by the same code as the written ones** before anything is saved.

### What is sent, and to whom

Nothing at all until you enter a server address. Then, only to that address: the brief, the writing instructions, the names and one-line descriptions of existing personas, and — for fresh searches — a persona's own searches and the fresh ones it has typed. Never your history, your real browser profile, or a web page. An API key, if your server asks for one, is kept in `settings.json` in plain text and is never sent back to the window.

Every answer is limited with `max_tokens`, thinking is switched off, one request is made at a time, and a model that is not already in memory is never loaded by accident.

### Which model

A mid-sized model writes good personas in a few seconds. The very smallest tend to copy the example they are given; Emanate catches that, but a larger model gives better results.

### Fresh searches for the personas you already have

Each persona owns four searches (8 to 20 for one made with a model), and a session that arrives through a search types one of them. Week after week, those are the same few queries. The same server can keep a **stock of fresh searches** for each persona instead.

**Personas → Write fresh searches** writes up to twelve for every persona that is on, one request at a time. What was written is listed on the persona's card under "Sites and searches", with **Clear** beside it.

How a session uses them:

1. An arrival through a search takes **one fresh search from the stock** in place of the persona's own.
2. Each is **typed once**. What was typed is remembered, and the model is told, so that it writes something else next time.
3. A fresh search that suits the page is typed **before** the site's own name; otherwise the order is a coin toss, as it always was. A fresh search is spent only when it is really typed.
4. When the stock is empty, the persona's own searches are used, as before.

On the real web a topical search rarely lists the exact page a session is about to read, so the session usually goes on to search the site's name and click through as before. The difference is what the search engine sees on the way: a new query each time instead of the same four for months. The activity log names every search that was typed.

**Writing more by itself** is a switch under Settings → AI server, off by default. When it is on, a persona with fewer than four fresh searches left is given up to twelve more right before one of its sessions. If the server does not answer, the session goes ahead with the persona's own searches.

A fresh search must be words a person could type, about nothing intimate, and not one typed before — nor a rewording of one that shares three or more of its subject words with an earlier search.

## Command line

The same engine runs from a terminal, against the same data folder:

```bash
node src/engine/cli.js personas                     # list the personas and their status
node src/engine/cli.js on <id|all>                  # switch a persona on (or all)
node src/engine/cli.js off <id|all>                 # switch a persona off
node src/engine/cli.js run [<id>]                   # run one session now
node src/engine/cli.js watch                        # background mode in this terminal (Ctrl+C to stop)
node src/engine/cli.js stats [--days 14] [--json]   # activity and tracker summary
node src/engine/cli.js probe [--pages 4] [--json]   # run one round of the effect check
node src/engine/cli.js price [--json]               # run one price check
node src/engine/cli.js settings [--set a.b=value]   # view or change settings
node src/engine/cli.js site <id> add|reenable|forget <url>
node src/engine/cli.js site <id> remove             # take away a persona made with your AI
node src/engine/cli.js ai                           # is a server set up; what it has ready
node src/engine/cli.js searches [--persona <id>]    # fresh searches waiting for each persona
node src/engine/cli.js searches --write [--persona <id>]
node src/engine/cli.js searches --clear --persona <id>
node src/engine/cli.js forge "<brief>" [--count 2] [--pack everyday|high-value] [--dry-run]
node src/engine/cli.js doctor                       # browser, catalog, disk space, idle probe
```

Pass `--data <folder>` to keep everything in a separate directory.

## Settings reference

| Setting | Default | Range or values | What it does |
|---|---|---|---|
| `background.enabled` | `false` | on / off | Lets sessions run by themselves |
| `background.idleMinutes` | `2` | 1–60 | Quiet time on keyboard and mouse before a session is arranged |
| `background.minDelayMinutes` | `5` | 1–180 | Shortest wait before that session starts |
| `background.maxDelayMinutes` | `40` | 1–480 | Longest wait before that session starts |
| `background.dailySessionBudget` | `24` | 1–500 | Most sessions in a local day |
| `background.perHostDailyCap` | `3` | 1–50 | Most landings on one host in a day |
| `background.activeHours` | none | none, or `{ start, end }` in local hours | When sessions may run; a span over midnight is fine |
| `search.enabled` | `true` | on / off | Arrive through a real search |
| `search.arrivalFraction` | `0.35` | 0–1 | Share of arrivals that try to go through a search |
| `browser.channel` | `auto` | `auto`, `chrome`, `msedge` | Which installed browser to drive |
| `browser.windowMode` | `normal` | `normal`, `minimized` | How the persona's browser window appears |
| `browser.resolver` | `system` | `system`, `quad9`, `cloudflare`, `google` | Secure DNS for the persona profiles only |
| `ai.baseUrl` | *(empty)* | up to 300 characters | Server for writing personas. `computer:port` is enough. Empty means no model is ever contacted |
| `ai.model` | *(empty)* | up to 200 characters | Model to ask for on that server |
| `ai.apiKey` | *(empty)* | up to 400 characters | Only if the server asks for one; never shown in the window again |
| `ai.freshSearches` | `false` | on / off | Write more fresh searches right before a session, when fewer than four are left |
| `session.minLandings` / `maxLandings` | `5` / `8` | 1–20 | Sites read in one session |
| `session.minDwellSeconds` / `maxDwellSeconds` | `4` / `12` | 1–120 / 1–180 | Time spent on a page |
| `session.minGapSeconds` / `maxGapSeconds` | `10` / `30` | 0–300 / 0–600 | Pause between sites |
| `session.maxHops` | `2` | 0–5 | Same-site links followed from one landing |
| `probe.enabled` | `false` | on / off | Run the effect check by itself (at most twice a day and six hours apart, while the computer is idle) |

## Where data lives

Everything is in one folder: `%APPDATA%\Emanate`, or the one named by `EMANATE_DATA_DIR`.

| Path | Contents |
|---|---|
| `settings.json` | Saved preferences |
| `personas.json` | Which personas are on, pages added or set aside, and any personas made with your model |
| `fresh-searches.json` | For each persona: the fresh searches waiting, the ones typed already, and which model wrote them |
| `profiles\<persona>\` | One browser profile per persona |
| `activity.jsonl` | Append-only log, one line per session: sites and counts only |
| `probe\` | Effect check readings and its summary |
| `reports\` | Price check reports |
| `emanate.log` | Timestamped activity log, the same lines the Log page shows |
| `window\` | The app window's own storage |

**Disk use.** Most of a persona's profile is the browser's own: Chrome keeps a copy of its components and built-in extensions once per profile, about 200 MB. The cache on top of that grows with every page read, and Chrome's own limit on it is generous — 700 MB for one profile in four days. So Emanate empties a profile's two cache folders before its browser starts, once they hold 64 MB or more. Cookies, site storage, history and permissions are kept. Expect about 200 to 250 MB per persona that has run, and switch off personas you would rather not pay that for.

**Settings → Delete all profiles and history** clears profiles, activity, effect check data and reports, and keeps your settings, any personas made with your model, and their stock of fresh searches. Deleting the folder removes everything.

## The two checks, honestly

### Effect check

Are the personas changing what advertisers think of this connection? Two sides are compared on the same pages. The treatment side is each persona's own browser profile. The control side is one separate profile that never reads anything but the check's pages.

Each run picks four of twenty-two general-audience pages that carry advertising (`data/probe.json`) and reads them in every profile, both sides in the same run. Advertisers are read from advert links and from the answers advertising code receives — **never clicked**. An advert is *on-topic* when its advertiser is one of the persona's own sites, or its domain, wording or address contains one of the persona's keywords.

For each persona, each run is one comparison: its on-topic share against the clean profile's on the same pages, weighed by how many adverts each side was shown. The p-value is the share of ways of swapping the two sides of whole runs that give a record at least as good (every way is tried while there are few runs; beyond that they are sampled). Each run is treated as one unit because adverts come in bunches, on a page and from run to run; an earlier version tested each advert on its own, which made differences look far more certain than they were.

- **Evidence it works** needs at least 20 adverts on each side, at least 3 days of runs, and a p-value that stands up across all the personas checked at once (Benjamini–Hochberg, 5%). With thirty personas, one or two would pass 5% by luck alone. A lead that does not stand up is reported as *"More than the clean profile, but not yet beyond doubt"*.
- **No effect seen** needs at least 7 days, and at least 20 adverts about the interest on the two sides together. Where these pages carry almost no advertising about a persona's interest, the check says so — *"cannot see this persona either way"* — rather than reporting no effect.
- Before those thresholds it reports **Too early to say**.
- The check keeps no active hours. It runs whenever the computer is idle, so that both sides are read at the same moment whatever the hour. The day's two runs are kept at least six hours apart: each run is one reading, and two runs an hour apart in the same quiet night would read the same hour's advertising twice.
- Each on-topic advert is sorted by who paid for it. **From its own sites** counts adverts from sites the persona has read: a site follows a visitor around, so those show that it remembers the visit. Adverts from other advertisers are the plainer sign that the interest itself has been taken up.
- A verdict is about the persona's own browser profile. It cannot see inside data-broker databases, and it says nothing about the profile attached to any other browser on the connection.

### Price check

Opens **15 pages** — Google Flights (ORD to LAX), Kayak Flights (ORD to LAX), Expedia Hotels (Chicago), Best Buy, Home Depot, Staples, Zappos and eight specialty shops — in a fresh temporary profile (deleted immediately afterwards) and in your active persona profiles, and compares the prices side by side. Travel addresses resolve their dates on the day (30 days out, back 4 days later), so they do not go stale. Prices move for many reasons; treat the report as a trend over time, not as proof from a single scan.

## Privacy and security

- **No network traffic from the app itself.** The window is locked to its own files with `connect-src 'none'`, a direct proxy, a denied window-open handler, and a request filter that cancels anything not local. Every IPC handler checks that the sender is the app's own page.
- **One optional exception, by your hand.** If you enter a model server under Settings, the app process (never the window) makes requests to that one address, and only when you press Check or write a persona. No address is shipped or assumed.
- **Self-audit (`npm run self-audit`).** Runs the packaged app (`Emanate.exe` on Windows, `emanate` on Linux) under Chromium's network log and an operating-system socket watcher (`tools/netwatch.ps1` on Windows, `tools/netwatch.js` on Linux). As it comes, with no server set, the app sends no HTTP request and opens no socket off the machine; only the browser it launches talks to the internet. That browser is the real Chrome or Edge and talks to Google's or Microsoft's own servers, as it does for anyone. The one thing switched off in it, on every system, is the part that would otherwise look for devices to cast to on the local network and connect to them: a persona never casts, and no page can see whether it is there.
- **Local debugging port.** While a session or a check is running, Chrome or Edge is launched with `--remote-debugging-port=<random>`, bound to `127.0.0.1`, so that Emanate can drive the real browser without modifying it. The port closes when the browser exits.
- **What is in the repository is checked too.** `npm test` fails on a tracked file that holds a key, a token, a home-network address, or a user name in a path.

## Known limits

- **Made for Windows first** (10 or 11, x64), which is the only system with a ready-made build. The Linux build has been run through both test suites, built and audited on Ubuntu, under WSL rather than on a desktop of its own: whether a desktop session reports the idle time that background mode waits for, and how its tray shows the icon, could not be seen from there. The Mac build is still to be done: its tests pass on a Mac, but the app has not been built or run on one. All three need Google Chrome or Microsoft Edge.
- **A desktop without a tray has no Emanate icon in it.** With background mode on, closing the window leaves Emanate running; start it again and the window comes back.
- **Every persona takes disk space:** about 200 MB for the browser's own files in its profile, whoever switches it on.
- **Sites change over time.** Pages that add a bot check, or start asking for a sign-in, are set aside after three strikes. You can put one back, or remove it, on the Personas page.
- **First-script window size.** For an instant after a navigation, a page's earliest inline script may see `outerWidth === 0` before layout settles.
- **Not a VPN, and not an anonymity tool.** Your ISP and the sites visited see your real address; that is how ad profiles tied to a connection are reached at all.
- **What the app cannot show.** Whether a persona's reading reaches the profile attached to *you*, as opposed to the persona's own browser profile, is not something it can measure. See [Findings so far](docs/FINDINGS.md).
- **Personas written with a model depend on two things outside Emanate:** the model (very small ones copy the example they are given; Emanate asks again, up to three times) and the search engines (if both show a bot check, nothing can be found, and the draft is reported as not made — try again later).
- **They read what the search engines return**, which includes pages written for search engines rather than people. Emanate opens those after plainer addresses and never keeps a copy of a page already listed, but it cannot tell a good page from a merely well-ranked one: look a new persona's sites over before you switch it on. With a narrow brief, the model may write fewer distinct people than you asked for; the result says which were not made and why.
- **Fresh searches are typed, not necessarily clicked through.** Half the time the site's own name is tried first and finds the page at once, and then no fresh search is spent. The model does not know where you live: it may write a search with another continent's place names in it. They are only ever typed into a search engine, and you can clear them from the persona's card.

## Development

Plain CommonJS, no build step. `src/engine/` has no Electron imports, so the same code runs from the command line and in the tests.

```
src/engine/    the engine: sessions, search, the browser, scheduling, the checks, the AI
src/desktop/   the Electron shell: window, tray, IPC
src/ui/        the window's page: one HTML file, one CSS file, one JS file, one bundled font
data/          the catalog of personas, the list of advertising services, the checks' pages
test/          offline tests and a stand-in site served over https
live/          tests that open a real browser
tools/         Electron setup, site vetting, the fingerprint check, the self-audit and its watchers, the icons
docs/          screenshots, the logo, the findings
```

```bash
npm test                  # 152 offline tests, on a fake clock and a stand-in site
npm run test:live         # 20 live tests: real Chrome, the stand-in site, the real app
npm run fingerprint       # what a page can see about the browser Emanate launches
npm run dist              # build for the system it runs on, into dist/ (never publishes); a Mac build is made on a Mac
npm run self-audit        # audit the packaged app: network log and socket watcher (Windows and Linux)
```

The live suite opens real browser windows and the real app, so its files run one at a time (about eight minutes). Nearly all of it reads only the stand-in site on the machine running it. Two tests touch the internet, briefly: one real session run from the app window, and the resolver test looking up a single name through a public resolver.

Contributing is described in [CONTRIBUTING.md](CONTRIBUTING.md), and how to report a problem in [SECURITY.md](.github/SECURITY.md).

## License

[MIT](LICENSE), Copyright (c) 2026 Austin Gregory.

The window uses [Public Sans](https://publicsans.org/) (SIL Open Font License 1.1, `src/ui/fonts/OFL.txt`). The names of advertising services in `data/adtech-domains.json` belong to their owners and are listed for identification only.
