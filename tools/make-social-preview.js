'use strict';
// Draws the picture shown beside a link to the project, 1280 by 640 as link
// previews ask for it: the app icon and the name, set in the font the app's
// own window uses. Letters need a font engine, so this one runs the Electron
// that is already in place for development, on a page of its own that loads
// nothing from anywhere.
//   node tools/make-social-preview.js

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'social-preview.png');
const WIDTH = 1280;
const HEIGHT = 640;
// Where the short-lived window keeps its own settings while it is open. It is
// cleared at the start of every run; Electron holds on to a few of its files
// until the process has ended, so the end of a run removes what it can.
const SCRATCH = path.join(ROOT, '.local', 'preview-window');

function page() {
  const font = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'fonts', 'public-sans-latin-wght-normal.woff2')).toString('base64');
  const icon = fs.readFileSync(path.join(ROOT, 'build', 'icon.png')).toString('base64');
  return `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>
  @font-face { font-family: "Public Sans"; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 100 900; font-style: normal; font-display: block; }
  html, body { margin: 0; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; }
  body { background: #141317 radial-gradient(760px 620px at 26% 46%, #43271f 0%, #141317 72%); color: #edebe6; font-family: "Public Sans", "Segoe UI", system-ui, sans-serif; }
  .frame { position: absolute; inset: 14px; border: 1px solid #34323a; border-radius: 22px; display: flex; align-items: center; justify-content: center; gap: 64px; padding: 0 56px; box-sizing: border-box; }
  .icon { width: 220px; height: 220px; flex: none; filter: drop-shadow(0 18px 40px rgba(0, 0, 0, 0.55)); }
  h1 { margin: 0; font-size: 118px; font-weight: 700; letter-spacing: -0.025em; line-height: 1; background: linear-gradient(100deg, #ffc98a, #ff8f5e 70%, #ff6d5a); -webkit-background-clip: text; background-clip: text; color: transparent; }
  p { margin: 20px 0 0; font-size: 29px; font-weight: 400; line-height: 1.32; color: #bab7c0; max-width: 660px; }
  p b { color: #edebe6; font-weight: 600; }
</style>
<div class="frame">
  <img class="icon" alt="" src="data:image/png;base64,${icon}">
  <div>
    <h1>Emanate</h1>
    <p><b>Browsing noise from a real browser.</b> Fictional personas, each with a browser profile of its own, read the web while you are away.</p>
  </div>
</div>`;
}

async function main() {
  // Its own throwaway folder, so that nothing of the app's own is touched.
  fs.rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.mkdirSync(SCRATCH, { recursive: true });
  app.setPath('userData', SCRATCH);
  app.setPath('sessionData', SCRATCH);
  await app.whenReady();
  const window = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    backgroundColor: '#141317',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webviewTag: false, offscreen: true },
  });
  let failure = null;
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page())}`);
    // The page may run no script of its own, so the moment its lettering is in
    // place is awaited by time: the font is inside the page, and with
    // font-display: block the text stays invisible until that font is read.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const image = await window.webContents.capturePage();
    fs.writeFileSync(OUT, image.resize({ width: WIDTH, height: HEIGHT }).toPNG());
    console.log(`  ${path.relative(ROOT, OUT)}  (${fs.statSync(OUT).size} bytes)`);
  } catch (error) {
    failure = error;
  } finally {
    window.destroy();
  }
  try {
    fs.rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Still held, a moment before the process ends: the next run clears it.
  }
  if (failure) throw failure;
}

// The process is ended here, and only once everything is written: left to
// itself, Electron leaves as soon as its last window is gone.
main().then(
  () => app.exit(0),
  (error) => {
    console.error(String((error && error.stack) || error));
    app.exit(1);
  },
);
