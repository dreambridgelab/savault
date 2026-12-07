'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { stageApp, buildInTemp } = require('./build-win.cjs');

const arch = process.argv[2] || process.arch;
if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(arch) || arch !== process.arch) {
  throw Error('Use a matching native Intel or Apple Silicon macOS runner.');
}
const executable = process.env.SAVAULT_ELECTRON_PATH || require('electron');
const electronBundle = path.resolve(path.dirname(executable), '..', '..');
if (path.extname(electronBundle) !== '.app') throw Error('The Electron executable must be inside its macOS app bundle.');

buildInTemp('Savault-Global-mac-' + arch + '.zip', (workspace, archive) => {
  const folder = path.join(workspace, 'Savault Global');
  const bundle = path.join(folder, 'Savault Global.app');
  fs.mkdirSync(folder);
  execFileSync('/usr/bin/ditto', [electronBundle, bundle]);
  const contents = path.join(bundle, 'Contents');
  const plist = path.join(contents, 'Info.plist');
  for (const [key, value] of Object.entries({ CFBundleDisplayName: 'Savault Global', CFBundleName: 'Savault Global', CFBundleIdentifier: 'net.yourdreamlab.savaultglobal' })) {
    execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist]);
  }
  stageApp(path.join(contents, 'Resources'));
  fs.writeFileSync(path.join(folder, 'savault'), '#!/bin/sh\nroot=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nELECTRON_RUN_AS_NODE=1 exec "$root/Savault Global.app/Contents/MacOS/Electron" "$root/Savault Global.app/Contents/Resources/app/bin/savault.js" "$@"\n', { mode: 0o755 });
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', bundle], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', folder, archive]);
});
