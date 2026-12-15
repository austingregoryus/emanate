# Changelog

Changes are noted here in plain words. Emanate has no auto-updater: a new version is a new download.

## Unreleased

- **Linux, and the ground laid for macOS.** The app finds Chrome and Edge on each system, asks each for its idle time in its own way, and `npm run dist` builds for the system it runs on: on Windows the installer and the portable exe as before, on Linux one AppImage, on macOS disk images for Intel and for Apple Silicon. The Linux build has been run through both test suites, built and audited on Ubuntu, under WSL and not on a desktop of its own; its tests pass on a plain Ubuntu machine too. The Mac build is still to be done: the tests pass on a Mac, but the app has not been built or run on one. Ready-made builds on the releases page are still Windows only.
- On macOS the window has a menu bar again, so that copy, paste and Quit work there, the sidebar leaves room for the window's three buttons, and the tray icon is a plain one that the menu bar colours for light or dark. On Linux the system's own title bar is kept.
- The audit from outside (`npm run self-audit`) watches the app on Linux too. It does not run on macOS yet.
- **On Linux the app no longer fetches anything itself.** The first audit there caught it: two seconds after starting, with nothing asked of it, the app's own process (not the Chrome it launches) had connected to Google and downloaded the spell checker's dictionary. Nothing in the window is spell checked, but the engine behind it fetches its dictionary when the first page is made, on Linux. The dictionary is now looked for in a folder of the app's own that holds none. The audit on Linux then came out as it does on Windows: the app opens no connection off the machine and looks up no name.
- **The browsers Emanate starts no longer look for devices to cast to on your network.** Chrome, as anyone's Chrome does, looked for cast-capable devices on the local network and connected to one about five seconds after every start, with nothing but the stand-in site open. It had done so since the first release; an audit read closely showed it. A persona never casts, so that part of the browser is now switched off on every system. Nothing a page can see has changed.
- **A link is clicked only once the page has stopped moving.** A visit turns a page with the mouse wheel, as a person does, and the browser keeps the page moving for a moment after the last turn. A link measured meanwhile is not where the page says it is when the click arrives, and a click meant for a safe link landed once on the download link below it. It was rare, and no Windows run had shown it; Linux runs did. Now the page is waited for until it has stopped, the point is looked at once more just before the mouse is pressed, and a link that keeps moving is left alone. Forty visits in a row then went clean, where the run before had gone wrong by the sixth.

## 0.1.1 — 14 December 2026

More pages to read, and the effect check's two runs a day kept apart. Nothing else about the app has changed, and everything from 0.1.0 carries over: the installer replaces it and leaves the data folder alone.

- **128 more pages for the personas**, four for each of the 32. Every one was opened twice in a browser set up like a persona's and kept only if it loaded without a bot check, a sign-in page or a refusal. Two pages that never load now are taken out: Ravelry, which asks for a sign-in first, and the government's fuel-economy page, which cannot be reached.
- **Twelve more pages for the effect check**, chosen the same way from general-audience pages that carry advertising. It now picks its four pages a run from 22 instead of ten, which gives more of the personas adverts to compare.
- **The effect check's two runs a day are kept at least six hours apart.** They had been landing an hour or two apart, in the same quiet stretch of the night, which made them less like two readings than like one. A run started by hand is not held back.
- A p-value below 0.001 is shown as `<0.001` in the effect check's table, where it used to be rounded to `0.000`.

## 0.1.0 — 13 December 2026

First release.

- 32 personas in two packs, each with a browser profile of its own, read the web in the Chrome or Edge already installed, at a human pace. Background mode stays off until it is switched on.
- About a third of arrivals go through a real search, and count only if the site really received the search engine as its referrer.
- Stats per day and per persona: pages read, search arrivals, and which advertising services were there to see it.
- The effect check compares the adverts shown to each persona's profile with a clean profile on the same pages, without ever clicking an advert.
- The price check compares prices on flights, a hotel and large shops between a fresh profile and the personas' profiles.
- A local model can write new personas and fresh searches. It supplies words; the code opens and checks every page.
- A secure-DNS resolver can be set for the persona profiles alone, so that a network's DNS advertising filter stays in place for everything else.
- A per-user installer and a portable exe for Windows 10 and 11.
