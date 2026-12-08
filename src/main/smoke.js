'use strict';

/**
 * Uçtan uca duman testi (FR_SMOKE=1): gerçek pencereyi açar, arayüzdeki
 * butonlara tıklar, sonuçları DOM'dan okuyup stdout'a yazar ve çıkar.
 * CI'da `npm run smoke` ile çalışır (Linux'ta xvfb ile).
 */
const SCRIPT = `
(async () => {
  const $ = (s) => document.querySelector(s);
  const wait = async (fn, ms = 60000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
    throw new Error('zaman aşımı');
  };
  await wait(() => $('#product-rows').children.length > 0);
  const button = $('#btn-reprice').textContent;
  $('#btn-reprice').click();
  await wait(() => $('#btn-cancel').disabled === false);
  await wait(() => $('#btn-reprice').disabled === false && /değişti/.test($('#timer-label').textContent));
  const reprice = { timer: $('#timer').textContent, label: $('#timer-label').textContent, progress: $('#progress-text').textContent };
  $('#btn-sync').click();
  await wait(() => $('#btn-cancel').disabled === false);
  await wait(() => $('#btn-sync').disabled === false && /gönderildi/.test($('#timer-label').textContent), 120000);
  // Anahtar girilince CANLI moda geçmeli, sır arayüze maskeli dönmeli; sonra demoya geri al.
  const saved = await api.saveSettings('trendyol', { sellerId: '123', apiKey: 'gizli-anahtar', apiSecret: 'gizli-sir' });
  const settings = { modeAfterSave: saved.modes.trendyol, apiKeyShownAs: saved.view.trendyol.apiKey, encrypted: saved.view.encrypted };
  settings.modeAfterClear = (await api.saveSettings('trendyol', { clear: true })).modes.trendyol;
  if (settings.modeAfterSave !== 'live' || settings.modeAfterClear !== 'demo' || settings.apiKeyShownAs.includes('gizli')) {
    throw new Error('Ayar kontrolü başarısız: ' + JSON.stringify(settings));
  }
  return {
    button, reprice, settings,
    sync: $('#timer-label').textContent,
    stats: [...document.querySelectorAll('.stat')].map((s) => s.innerText.replace(/\\n/g, ': ')),
    firstRow: $('#product-rows tr')?.innerText.replace(/\\t/g, ' | '),
    logTail: [...document.querySelectorAll('#log li')].slice(-6).map((l) => l.innerText),
  };
})()`;

function runSmoke(win, app) {
  win.webContents.once('did-finish-load', async () => {
    try {
      const result = await win.webContents.executeJavaScript(SCRIPT, true);
      process.stdout.write(`SMOKE_OK ${JSON.stringify(result, null, 2)}\n`);
      if (process.env.FR_SMOKE_SCREENSHOT) {
        const img = await win.webContents.capturePage();
        require('node:fs').writeFileSync(process.env.FR_SMOKE_SCREENSHOT, img.toPNG());
      }
      app.exit(0);
    } catch (err) {
      process.stdout.write(`SMOKE_FAIL ${err.stack || err}\n`);
      app.exit(1);
    }
  });
}

module.exports = { runSmoke };
