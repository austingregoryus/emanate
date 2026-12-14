# Changelog

Changes are noted here in plain words. Emanate has no auto-updater: a new version is a new download.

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
