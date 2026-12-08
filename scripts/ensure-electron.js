'use strict';

/**
 * npm 11'in "allowScripts" koruması bağımlılıkların kurulum betiklerini
 * engelleyebiliyor; bu durumda Electron ikili dosyası inmez ve `npm start`
 * "Electron failed to install correctly" hatası verir. Bu betik eksikse
 * Electron'un kendi resmi kurulum betiğini çalıştırır.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

let dir;
try {
  dir = path.dirname(require.resolve('electron/package.json'));
} catch {
  process.exit(0); // electron kurulu değil (ör. production kurulum)
}
if (fs.existsSync(path.join(dir, 'path.txt'))) process.exit(0);

console.log('Electron ikili dosyası eksik, indiriliyor...');
const r = spawnSync(process.execPath, ['install.js'], { cwd: dir, stdio: 'inherit' });
process.exit(r.status ?? 1);
