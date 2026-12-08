'use strict';

/**
 * Electron'u geçici bir veri klasörüyle açar, arayüz üzerinden yeniden
 * fiyatlama + pazaryerine gönderim yapar ve sonucu yazdırır.
 *   npm run smoke
 *   npm run smoke -- ekran.png   (pencerenin ekran görüntüsünü de kaydeder)
 *   npm run screenshots          (README görsellerini docs/ klasörüne çeker)
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const electron = require('electron');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fiyat-robotu-smoke-'));
const env = { ...process.env, FR_SMOKE: '1', FR_USER_DATA: userData };
delete env.ELECTRON_RUN_AS_NODE;
if (process.argv[2] === '--dir') env.FR_SCREENSHOT_DIR = path.resolve(process.argv[3] || 'docs');
else if (process.argv[2]) env.FR_SMOKE_SCREENSHOT = path.resolve(process.argv[2]);

const args = [path.join(__dirname, '..')];
if (process.platform === 'linux') args.push('--no-sandbox');
const child = spawn(electron, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
let out = '';
child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
const timer = setTimeout(() => { console.error('Duman testi zaman aşımına uğradı'); child.kill(); }, 180_000);
child.on('exit', (code) => {
  clearTimeout(timer);
  fs.rmSync(userData, { recursive: true, force: true });
  const ok = code === 0 && out.includes('SMOKE_OK');
  console.log(ok ? '\nDuman testi BAŞARILI' : `\nDuman testi BAŞARISIZ (çıkış kodu ${code})`);
  process.exit(ok ? 0 : 1);
});
