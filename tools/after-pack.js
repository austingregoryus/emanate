'use strict';
// Runs after the app has been packed and before the installer and the
// portable exe are made from it (it is named under "afterPack" in
// package.json). electron-builder always writes an update configuration,
// resources\app-update.yml, beside the app. Emanate has no auto-updater and
// never reads that file, so it is taken out here rather than shipped.

const fs = require('node:fs');
const path = require('node:path');

module.exports = async function afterPack(context) {
  fs.rmSync(path.join(context.appOutDir, 'resources', 'app-update.yml'), { force: true });
};
