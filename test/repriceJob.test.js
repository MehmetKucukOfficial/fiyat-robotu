'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, migrate } = require('../src/db/database');
const { seedCatalog } = require('../src/db/seed');
const { Repository } = require('../src/db/repository');
const { runRepriceJob, splitRange } = require('../src/core/repriceJob');
const { computePrice, profitFloorKurus } = require('../src/core/pricingEngine');
const { createAdapters, syncOutbox } = require('../src/integrations/syncService');
const { createMockFetch } = require('../src/integrations/mockMarketplace');

function tempDb(t, count = 5000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiyat-robotu-'));
  const file = path.join(dir, 'test.db');
  const db = openDatabase(file);
  migrate(db);
  seedCatalog(db, { count, seed: 1 });
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, file, repo: new Repository(db) };
}

test('splitRange aralığı boşluksuz ve çakışmasız böler', () => {
  assert.deepEqual(splitRange(1, 10, 3), [[1, 4], [5, 8], [9, 10]]);
  assert.deepEqual(splitRange(1, 2, 8), [[1, 1], [2, 2]]);
  assert.deepEqual(splitRange(0, -1, 4), []);
});

test('worker sonuçları tek iş parçacıklı hesapla birebir aynı', async (t) => {
  const { db, file, repo } = tempDb(t);
  const rules = new Map(repo.listRules().map((r) => [r.id, r]));
  const before = db.prepare(`SELECT p.*, (SELECT MIN(price_kurus) FROM competitor_prices c WHERE c.product_id = p.id) AS comp_min
    FROM products p ORDER BY id`).all();
  const expected = new Map();
  for (const p of before) {
    const r = computePrice({ priceKurus: p.price_kurus, costKurus: p.cost_kurus, shippingKurus: p.shipping_kurus,
      commissionRate: p.commission_rate, minPriceKurus: p.min_price_kurus, maxPriceKurus: p.max_price_kurus,
      compMinKurus: p.comp_min }, rules.get(p.rule_id));
    expected.set(p.id, r.priceKurus);
  }

  const summary = await runRepriceJob({ repo, dbPath: file, workers: 4 });
  assert.equal(summary.total, 5000);
  assert.equal(summary.workers, 4);

  const after = db.prepare('SELECT id, price_kurus, cost_kurus, shipping_kurus, commission_rate FROM products').all();
  let changed = 0;
  for (const p of after) {
    assert.equal(p.price_kurus, expected.get(p.id), `ürün ${p.id}`);
    if (p.price_kurus !== before[p.id - 1].price_kurus) changed++;
  }
  assert.equal(summary.changed, changed);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM price_history').get().n, changed);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM price_outbox WHERE status='pending'").get().n, changed);
  // Hiçbir ürün başa başın altına inmemeli
  const loss = after.filter((p) => p.price_kurus < profitFloorKurus(p.cost_kurus, p.shipping_kurus, p.commission_rate, 0));
  assert.equal(loss.length, 0);
});

test('ikinci çalıştırma idempotent: piyasa değişmediyse fiyat değişmez', async (t) => {
  const { db, file, repo } = tempDb(t, 2000);
  const first = await runRepriceJob({ repo, dbPath: file, workers: 2 });
  // maxStepPercent'e takılan ürünler hedefe birkaç adımda yaklaşır; geri kalan her şey sabit kalmalı
  const stepLimited = new Set(db.prepare('SELECT id FROM products WHERE last_reason = 7').all().map((r) => r.id));
  const second = await runRepriceJob({ repo, dbPath: file, workers: 2 });
  const changedIds = db.prepare('SELECT product_id FROM price_history WHERE job_id = ?').all(second.jobId).map((r) => r.product_id);
  assert.ok(first.changed > 0);
  assert.equal(changedIds.filter((id) => !stepLimited.has(id)).length, 0);
});

test('iptal edilen iş yarım yazım bırakmaz', async (t) => {
  const { db, file, repo } = tempDb(t, 3000);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runRepriceJob({ repo, dbPath: file, workers: 2, signal: controller.signal }), /iptal/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM price_history').get().n, 0);
  assert.equal(db.prepare("SELECT status FROM jobs ORDER BY id DESC LIMIT 1").get().status, 'cancelled');
});

test('outbox demo pazaryerine gönderilir, hatalar yeniden denenerek kapanır', async (t) => {
  const { db, file, repo } = tempDb(t, 3000);
  await runRepriceJob({ repo, dbPath: file, workers: 2 });
  const mockFetch = createMockFetch({ latencyMs: 1, rateLimitRate: 0.2, serverErrorRate: 0.1, random: (() => {
    let s = 3; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  })() });
  const a = createAdapters({}, { mockFetch });
  for (const adapter of Object.values(a)) adapter.adapter.retry = { baseDelayMs: 1, maxDelayMs: 5, retries: 8 };
  // Retry-After: 1 saniye beklemesin diye mock'u Retry-After'sız gibi kullanmak için sleep'i kısalt
  for (const adapter of Object.values(a)) adapter.adapter.retry.sleep = async () => {};

  const pendingTy = db.prepare("SELECT COUNT(*) n FROM price_outbox WHERE marketplace='trendyol' AND status='pending'").get().n;
  const r = await syncOutbox({ repo, marketplace: 'trendyol', adapter: a.trendyol.adapter, pageSize: 700 });
  assert.equal(r.sent + r.failed, pendingTy);
  assert.equal(r.failed, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM price_outbox WHERE marketplace='trendyol' AND status='sent'").get().n, pendingTy);
  assert.ok(mockFetch.calls.length > Math.ceil(pendingTy / 1000), 'hatalar nedeniyle yeniden deneme yapılmış olmalı');
});
