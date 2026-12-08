'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computePrice, profitFloorKurus, netProfitKurus, REASON } = require('../src/core/pricingEngine');

// Maliyet 100 TL, kargo 20 TL, komisyon %15, mevcut fiyat 200 TL.
const base = {
  priceKurus: 20000, costKurus: 10000, shippingKurus: 2000, commissionRate: 0.15,
  minPriceKurus: 0, maxPriceKurus: 30000, compMinKurus: 18000,
};

test('kâr tabanı formülü: (maliyet + kargo) / (1 - komisyon - marj)', () => {
  // 12000 / (1 - 0.15 - 0.10) = 16000
  assert.equal(profitFloorKurus(10000, 2000, 0.15, 0.1), 16000);
  // Tabanda satınca net kâr tam olarak marj kadar olmalı
  assert.equal(netProfitKurus(16000, 10000, 2000, 0.15), 1600);
  assert.equal(profitFloorKurus(1, 1, 0.6, 0.5), Infinity);
});

test('rakipten X TL ucuz olur', () => {
  const r = computePrice(base, { strategy: 'amount', amountKurus: 100, minMarginRate: 0.1 });
  assert.deepEqual(r, { priceKurus: 17900, reason: REASON.UNDERCUT, changed: true });
});

test('rakipten %Y ucuz olur (aşağı yuvarlar)', () => {
  const r = computePrice({ ...base, compMinKurus: 18333 }, { strategy: 'percent', percent: 2, minMarginRate: 0.1 });
  assert.equal(r.priceKurus, Math.floor(18333 * 0.98));
  assert.equal(r.reason, REASON.UNDERCUT);
});

test('kâr tabanının altına asla inmez', () => {
  const r = computePrice({ ...base, compMinKurus: 15000 }, { strategy: 'amount', amountKurus: 100, minMarginRate: 0.1 });
  assert.equal(r.priceKurus, 16000);
  assert.equal(r.reason, REASON.PROFIT_FLOOR);
});

test('minimum fiyat kâr tabanından yüksekse minimum fiyat geçerli', () => {
  const r = computePrice({ ...base, compMinKurus: 15000, minPriceKurus: 17000 }, { minMarginRate: 0.1 });
  assert.equal(r.priceKurus, 17000);
  assert.equal(r.reason, REASON.PROFIT_FLOOR);
});

test('maksimum fiyatın üstüne çıkmaz', () => {
  const r = computePrice({ ...base, compMinKurus: 50000 }, { strategy: 'amount', amountKurus: 100 });
  assert.equal(r.priceKurus, 30000);
  assert.equal(r.reason, REASON.MAX_CAP);
});

test('rakip yoksa: keep => fiyat korunur, max => tavana çıkar', () => {
  const keep = computePrice({ ...base, compMinKurus: null }, { noCompetitor: 'keep' });
  assert.deepEqual(keep, { priceKurus: 20000, reason: REASON.UNCHANGED, changed: false });
  const max = computePrice({ ...base, compMinKurus: null }, { noCompetitor: 'max' });
  assert.deepEqual(max, { priceKurus: 30000, reason: REASON.NO_COMPETITOR, changed: true });
});

test("Buybox koruması: marjdan feragat eder ama başa başın altına inmez", () => {
  const rule = { strategy: 'amount', amountKurus: 100, minMarginRate: 0.1, keepBuybox: true };
  // Başa baş: 12000 / 0.85 = 14118. Marj tabanı 16000.
  const between = computePrice({ ...base, compMinKurus: 15100 }, rule);
  assert.deepEqual(between, { priceKurus: 15000, reason: REASON.BUYBOX_GUARD, changed: true });

  const below = computePrice({ ...base, compMinKurus: 13000 }, rule);
  assert.equal(below.priceKurus, profitFloorKurus(10000, 2000, 0.15, 0));
  assert.equal(below.reason, REASON.BUYBOX_GUARD);
  assert.ok(netProfitKurus(below.priceKurus, 10000, 2000, 0.15) >= 0, 'zarar edilmemeli');
});

test('tek seferlik değişim sınırı ani çöküşü engeller', () => {
  const r = computePrice({ ...base, compMinKurus: 100, costKurus: 0, shippingKurus: 0 },
    { strategy: 'amount', amountKurus: 100, minMarginRate: 0, maxStepPercent: 20 });
  assert.equal(r.priceKurus, 16000);
  assert.equal(r.reason, REASON.STEP_LIMIT);
});

test('kâr tabanı değişim sınırından önce gelir (maliyet artışı)', () => {
  // Maliyet arttı, taban 32000'e çıktı ama tavan 30000 => çelişki, dokunma
  const conflict = computePrice({ ...base, costKurus: 22000, shippingKurus: 2000 }, { minMarginRate: 0.1 });
  assert.deepEqual(conflict, { priceKurus: 20000, reason: REASON.CONFLICT, changed: false });
});

test('aynı fiyat çıkarsa değişiklik sayılmaz', () => {
  const r = computePrice({ ...base, compMinKurus: 20100 }, { strategy: 'amount', amountKurus: 100 });
  assert.deepEqual(r, { priceKurus: 20000, reason: REASON.UNCHANGED, changed: false });
});

test('rastgele 20.000 senaryoda değişmezler korunur', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  for (let i = 0; i < 20000; i++) {
    const cost = 100 + Math.floor(rnd() * 500000);
    const p = {
      priceKurus: 100 + Math.floor(rnd() * 1_000_000), costKurus: cost, shippingKurus: Math.floor(rnd() * 8000),
      commissionRate: 0.05 + rnd() * 0.2, minPriceKurus: rnd() < 0.3 ? Math.floor(rnd() * 600000) : 0,
      maxPriceKurus: Math.floor(rnd() * 2_000_000), compMinKurus: rnd() < 0.1 ? null : 100 + Math.floor(rnd() * 1_000_000),
    };
    const rule = { strategy: rnd() < 0.5 ? 'amount' : 'percent', amountKurus: Math.floor(rnd() * 1000), percent: rnd() * 10,
      minMarginRate: rnd() * 0.3, keepBuybox: rnd() < 0.3, maxStepPercent: rnd() < 0.3 ? 20 : 0, noCompetitor: rnd() < 0.5 ? 'keep' : 'max' };
    const r = computePrice(p, rule);
    assert.ok(Number.isInteger(r.priceKurus));
    if (r.reason === REASON.CONFLICT || !r.changed) continue;
    const hard = rule.keepBuybox ? 0 : rule.minMarginRate;
    const floor = Math.max(p.minPriceKurus, profitFloorKurus(p.costKurus, p.shippingKurus, p.commissionRate, hard));
    assert.ok(r.priceKurus >= floor, `taban ihlali #${i}`);
    if (p.maxPriceKurus > 0) assert.ok(r.priceKurus <= p.maxPriceKurus, `tavan ihlali #${i}`);
  }
});
