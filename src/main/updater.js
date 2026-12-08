'use strict';

/**
 * Uygulama içi otomatik güncelleme (electron-updater + GitHub Releases).
 * Sadece paketlenmiş sürümde çalışır; `npm start` ile geliştirmede atlanır.
 * Yayın akışı: `git tag v1.2.3 && git push --tags` -> GitHub Actions derler ve
 * Release'e yükler -> kurulu uygulamalar açılışta yeni sürümü indirip kapanışta kurar.
 */
function setupAutoUpdate({ app, log }) {
  if (!app.isPackaged) {
    log('Otomatik güncelleme: geliştirme modunda kapalı (paketlenmiş sürümde etkin)');
    return;
  }
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (err) {
    log(`Otomatik güncelleme yüklenemedi: ${err.message}`, 'warn');
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => log('Güncelleme kontrol ediliyor...'));
  autoUpdater.on('update-available', (i) => log(`Yeni sürüm bulundu: v${i.version}, indiriliyor`));
  autoUpdater.on('update-not-available', () => log('Uygulama güncel'));
  autoUpdater.on('download-progress', (p) => log(`Güncelleme indiriliyor: %${Math.round(p.percent)}`));
  autoUpdater.on('update-downloaded', (i) => log(`v${i.version} indirildi; uygulama kapanınca kurulacak`, 'success'));
  autoUpdater.on('error', (e) => log(`Güncelleme hatası: ${e.message}`, 'warn'));
  autoUpdater.checkForUpdates().catch(() => {});
}

module.exports = { setupAutoUpdate };
