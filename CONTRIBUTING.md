# Contributing

Emanate is small on purpose: plain CommonJS, no build step, no framework, one runtime dependency. A change that keeps it that way is the easiest to take.

## Before changing anything

```bash
npm install
npm run setup-electron   # only where npm is set not to run install scripts
npm test                 # offline; about a minute
npm run test:live        # real browsers; about eight minutes; run it on its own
```

The offline suite runs on a fake clock and on a stand-in site served over https on the machine running it. The live suite opens real browser windows. A new test goes wherever it can stay offline, and in `live/` only if it needs a real browser.

The offline suite runs on all three systems (the CI runs it on each push); the live suite has been run on Windows and on Linux only. Linux without a screen of its own needs one for the browser the tests open: `xvfb-run -a npm test`. A test that only holds on one system (what a refused address looks like there, say) says so in its code and in a comment.

## What must hold

These are not preferences. Each is checked by a test in `test/policy.test.js` or `test/release.test.js`, which read the source itself, and a change that breaks one is not taken:

- The promises listed in the README under "What Emanate never does".
- Only the app's own page, in the app's own window, may ask the app for anything; the page is given a fixed, small set of functions and nothing else.
- The window loads nothing from the network and runs no inline code.
- The app's own process opens nothing off the machine, the engine behind the window included: the spell checker's dictionary is looked for on the machine and never fetched.
- The browser a session starts is the one installed on the machine, started undisguised, and the code that starts it never names the browser profile you really use. The features of it that are switched off are written down in one place in `src/engine/browser.js`, each with its reason, and none of them may be something a page can see.
- That code has no way to write or delete a file of its own. The one file written inside a persona's profile is the resolver choice, and the one thing taken out of one is its cache.
- The window and the command line share one rule for choosing the next persona and one set of limits for the effect check, rather than each keeping a copy.
- Nothing private is in the repository: no key or token, no address from anyone's home network, no user name in a path.

A new rule needs its own test, in the same files.

## How the code is written

- `'use strict'`, `require`, two spaces, single quotes, semicolons.
- A comment at the top of each file says what it is for. A comment above a function says why it is there, not what the next lines obviously do.
- `src/engine/` imports nothing from Electron, so that the same code runs from the command line and in the tests.
- A question put to the system (which browser is installed, how long the keyboard has been quiet, which processes are running) is asked per system, in one place: `src/engine/browser.js`, `src/engine/idle.js`, `test/helpers.js`. Nothing else checks `process.platform` for them.
- The window's page is one HTML file, one CSS file, one JS file and one bundled font.
- No new dependency without a discussion first. Every one is something that runs on the machines of people who trust the app.

## Commit messages

One line, in the [Conventional Commits](https://www.conventionalcommits.org) shape: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`. For example:

```
fix: empty a profile's cache before its browser starts
```

## Pictures

The screenshots in `docs/screenshots/` show the real window filled with **made-up activity**, never with anyone's own. They are taken with the app's own capture aid, which is built in for exactly this:

1. Fill a throwaway data folder with made-up activity, or start from an empty one.
2. Set `EMANATE_DATA_DIR` to that folder and `EMANATE_CAPTURE` to the picture's file name.
3. Optionally set `EMANATE_ROUTE` (such as `#/stats`), `EMANATE_SCROLL` (a selector to bring into the middle of the picture), `EMANATE_OPEN` (a persona's id, to unfold its list of sites) or `EMANATE_CLICK` (a selector to press first).
4. Run `npm start`. The app opens, waits for the page, saves a picture of its window and closes.

Before a picture goes in, look at it for:

- a user name anywhere in a path, on any system;
- the name of a machine, or the address of a server on someone's network;
- the name of a model in use there;
- real dates and times of someone's own activity;
- a server key, however it is shown.

The icons and the logo are drawn by `node tools/make-icon.js`, which needs nothing but Node. The picture shown beside a link to the project is drawn by `node tools/make-social-preview.js`, which needs Electron in place; GitHub takes it under Settings, then Social preview.

## Pull requests

One idea per pull request. Say what it does and how you checked it: the offline suite must pass, and the live suite too when a browser is involved. Keep the README true: if a change alters what the app does, the README changes with it.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
