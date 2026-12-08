'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TokenBucket } = require('../src/integrations/rateLimiter');
const { withRetry, HttpError, parseRetryAfter } = require('../src/integrations/http');
const { TrendyolAdapter } = require('../src/integrations/trendyol');
const { HepsiburadaAdapter } = require('../src/integrations/hepsiburada');

/** Sahte saat: sleep çağrıldığında zamanı ileri sarar, gerçekte beklemez. */
function fakeClock() {
  let t = 0;
  const sleeps = [];
  return { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, sleeps, get t() { return t; } };
}

function scriptedFetch(responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responses.length > 1 ? responses.shift() : responses[0];
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  fetch.calls = calls;
  return fetch;
}

const rows = (n) => Array.from({ length: n }, (_, i) => ({
  product_id: i + 1, price_kurus: 12345 + i, list_price_kurus: 15000, barcode: `869${i}`,
  merchant_sku: `SKU-${i}`, hb_sku: `HBC${i}`, stock: 7,
}));

test('token bucket dakikadaki limiti aşmaz', async () => {
  const clock = fakeClock();
  const b = new TokenBucket({ perMinute: 60, burst: 1, now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 5; i++) await b.take();
  // 1 jeton hazır + 4 jeton için saniyede 1 => ~4000 ms
  assert.ok(clock.t >= 3990 && clock.t <= 4010, `geçen süre ${clock.t}`);
});

test('withRetry 429/5xx için tekrar dener, Retry-After başlığına uyar', async () => {
  const clock = fakeClock();
  let n = 0;
  const res = await withRetry(async () => {
    n++;
    if (n === 1) throw new HttpError(429, 'limit', { retryAfterMs: 2000 });
    if (n === 2) throw new HttpError(503, 'down');
    return 'tamam';
  }, { sleep: clock.sleep, random: () => 1, baseDelayMs: 100 });
  assert.equal(res, 'tamam');
  assert.deepEqual(clock.sleeps, [2000, 200]);
});

test('withRetry 4xx hatalarında tekrar denemez', async () => {
  let n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new HttpError(401, 'yetkisiz'); }, { sleep: async () => {} }));
  assert.equal(n, 1);
});

test('Retry-After saniye ve tarih biçimlerini okur', () => {
  assert.equal(parseRetryAfter('3'), 3000);
  assert.equal(parseRetryAfter(undefined), undefined);
  assert.ok(parseRetryAfter(new Date(Date.now() + 5000).toUTCString()) > 3000);
});

test('Trendyol: 1000lik paketler, doğru uç nokta, başlıklar ve gövde', async () => {
  const fetch = scriptedFetch([{ body: { batchRequestId: 'b-1' } }]);
  const clock = fakeClock();
  const a = new TrendyolAdapter({ sellerId: '123', apiKey: 'k', apiSecret: 's', fetch, concurrency: 1,
    limiter: new TokenBucket({ perMinute: 350, now: clock.now, sleep: clock.sleep }) });
  const res = await a.pushPrices(rows(2500));

  assert.equal(fetch.calls.length, 3);
  assert.deepEqual(fetch.calls.map((c) => c.body.items.length), [1000, 1000, 500]);
  const c = fetch.calls[0];
  assert.equal(c.url, 'https://apigw.trendyol.com/integration/inventory/sellers/123/products/price-and-inventory');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers.Authorization, `Basic ${Buffer.from('k:s').toString('base64')}`);
  assert.equal(c.init.headers['User-Agent'], '123 - SelfIntegration');
  assert.deepEqual(c.body.items[0], { barcode: '8690', salePrice: 123.45, listPrice: 150 });
  assert.ok(!('quantity' in c.body.items[0]), 'varsayılan olarak stok gönderilmemeli');
  assert.ok(res.every((r) => r.ok && r.ref === 'b-1'));
});

test('Trendyol: geçici hatadan sonra paketi yeniden dener, kalıcı hatayı pakete yazar', async () => {
  const fetch = scriptedFetch([
    { status: 503, body: { message: 'down' } },
    { body: { batchRequestId: 'ok-1' } },
    { status: 400, body: { message: 'Geçersiz barkod' } },
  ]);
  const a = new TrendyolAdapter({ sellerId: '1', apiKey: 'k', apiSecret: 's', fetch, concurrency: 1, batchSize: 2,
    perMinute: 1e6, burst: 1e6, retry: { sleep: async () => {}, baseDelayMs: 1 } });
  const res = await a.pushPrices(rows(4));
  assert.equal(res[0].ok, true);
  assert.equal(res[1].ok, false);
  assert.match(res[1].error, /400.*Geçersiz barkod/);
  assert.deepEqual(res[1].productIds, [3, 4]);
});

test('Hepsiburada: listing-external price-uploads gövdesi', async () => {
  const fetch = scriptedFetch([{ body: { id: 'up-9' } }]);
  const a = new HepsiburadaAdapter({ merchantId: 'm-1', username: 'dev', password: 'p', fetch, perMinute: 1e6, burst: 1e6 });
  const res = await a.pushPrices(rows(3));
  const c = fetch.calls[0];
  assert.equal(c.url, 'https://listing-external.hepsiburada.com/listings/merchantid/m-1/price-uploads');
  assert.equal(c.init.headers['User-Agent'], 'dev');
  assert.deepEqual(c.body[0], { hepsiburadaSku: 'HBC0', merchantSku: 'SKU-0', price: 123.45 });
  assert.deepEqual(res, [{ ok: true, ref: 'up-9', productIds: [1, 2, 3] }]);
});

test('anahtarsız adaptör kurulamaz', () => {
  assert.throws(() => new TrendyolAdapter({ sellerId: '1', fetch: async () => {} }), /gerekli/);
});
