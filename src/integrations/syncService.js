'use strict';

const { TrendyolAdapter } = require('./trendyol');
const { HepsiburadaAdapter } = require('./hepsiburada');
const { createMockFetch } = require('./mockMarketplace');

const DEMO_CREDENTIALS = {
  trendyol: { sellerId: '000000', apiKey: 'demo', apiSecret: 'demo' },
  hepsiburada: { merchantId: 'demo-merchant', username: 'demo', password: 'demo' },
};

function hasTrendyolCreds(c) { return !!(c?.sellerId && c?.apiKey && c?.apiSecret); }
function hasHepsiburadaCreds(c) { return !!(c?.merchantId && c?.username && c?.password); }

/**
 * Ayarlardan adaptörleri kurar. Bir pazaryerinin anahtarları girilmişse o pazaryeri
 * CANLI modda (gerçek uç nokta), değilse DEMO modda (sahte fetch, yüksek limit) çalışır.
 */
function createAdapters(credentials = {}, { onLog, mockFetch } = {}) {
  const demoFetch = mockFetch || createMockFetch();
  const demoOpts = { fetch: demoFetch, perMinute: 6000, burst: 50, concurrency: 4, retry: { baseDelayMs: 200 } };
  const ty = hasTrendyolCreds(credentials.trendyol);
  const hb = hasHepsiburadaCreds(credentials.hepsiburada);
  return {
    trendyol: {
      mode: ty ? 'live' : 'demo',
      adapter: new TrendyolAdapter(ty
        ? { ...credentials.trendyol, onLog }
        : { ...DEMO_CREDENTIALS.trendyol, ...demoOpts, onLog }),
    },
    hepsiburada: {
      mode: hb ? 'live' : 'demo',
      adapter: new HepsiburadaAdapter(hb
        ? { ...credentials.hepsiburada, onLog }
        : { ...DEMO_CREDENTIALS.hepsiburada, ...demoOpts, onLog }),
    },
  };
}

/**
 * Outbox'taki bekleyen fiyatları pazaryerine gönderir.
 * `pageSize` kadar satırı çeker, adaptör bunları 1000'lik paketlere böler.
 */
async function syncOutbox({ repo, marketplace, adapter, pageSize = 10_000, onProgress = () => {}, onLog = () => {}, signal }) {
  let sent = 0;
  let failed = 0;
  const failedIds = new Set();
  for (;;) {
    if (signal?.aborted) throw new Error('Gönderim iptal edildi');
    const rows = repo.takePending(marketplace, pageSize);
    if (rows.length === 0) break;
    const results = await adapter.pushPrices(rows);
    for (const r of results) {
      if (r.ok) {
        repo.markSent(r.productIds, r.ref);
        sent += r.productIds.length;
      } else {
        repo.markFailed(r.productIds, r.error);
        failed += r.productIds.length;
        r.productIds.forEach((id) => failedIds.add(id));
        onLog(`${adapter.name}: ${r.productIds.length} kalemlik paket başarısız - ${r.error}`, 'error');
      }
    }
    onProgress({ marketplace, sent, failed });
    // Başarısızlar 'failed' durumuna geçtiği için bir sonraki sayfada tekrar seçilmez: sonsuz döngü olmaz.
    if (rows.every((row) => failedIds.has(row.product_id))) break;
  }
  return { marketplace, sent, failed };
}

module.exports = { createAdapters, syncOutbox, hasTrendyolCreds, hasHepsiburadaCreds };
