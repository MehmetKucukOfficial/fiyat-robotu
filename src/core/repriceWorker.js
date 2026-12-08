'use strict';

/**
 * Worker thread: kendine verilen id aralığını veritabanından SALT-OKUNUR okur,
 * fiyat motorunu çalıştırır ve sadece DEĞİŞEN ürünleri kompakt typed array'ler
 * halinde (kopyasız, transfer ile) ana iş parçacığına döner. Yazma işini tek
 * yazar olarak ana süreç yapar: SQLite'ta yazar kilidi çakışması olmaz.
 */
const { parentPort, workerData } = require('node:worker_threads');
const { openDatabase } = require('../db/database');
const { ruleFromRow, PRICING_INPUT_SQL } = require('../db/repository');
const { computePrice } = require('./pricingEngine');

const { dbPath, fromId, toId, pageSize = 5000 } = workerData;

const db = openDatabase(dbPath, { readonly: true });
const rules = new Map(db.prepare('SELECT * FROM rules').all().map((r) => [r.id, ruleFromRow(r)]));
const select = db.prepare(PRICING_INPUT_SQL);

let cap = 1024;
let ids = new Int32Array(cap);
let newPrices = new Int32Array(cap);
let oldPrices = new Int32Array(cap);
let reasons = new Uint8Array(cap);
let changed = 0;

function grow() {
  cap *= 2;
  const g = (Arr, a) => { const n = new Arr(cap); n.set(a); return n; };
  ids = g(Int32Array, ids);
  newPrices = g(Int32Array, newPrices);
  oldPrices = g(Int32Array, oldPrices);
  reasons = g(Uint8Array, reasons);
}

const reasonCounts = {};
let processed = 0;
let lastId = fromId - 1;
const input = { priceKurus: 0, costKurus: 0, shippingKurus: 0, commissionRate: 0, minPriceKurus: 0, maxPriceKurus: 0, compMinKurus: null };

for (;;) {
  const rows = select.all(lastId, toId, pageSize);
  if (rows.length === 0) break;
  for (const row of rows) {
    // Nesneyi yeniden kullanmak 100 binlerce satırda GC baskısını azaltır.
    input.priceKurus = row.price_kurus;
    input.costKurus = row.cost_kurus;
    input.shippingKurus = row.shipping_kurus;
    input.commissionRate = row.commission_rate;
    input.minPriceKurus = row.min_price_kurus;
    input.maxPriceKurus = row.max_price_kurus;
    input.compMinKurus = row.comp_min;
    const res = computePrice(input, rules.get(row.rule_id));
    reasonCounts[res.reason] = (reasonCounts[res.reason] || 0) + 1;
    if (res.changed) {
      if (changed === cap) grow();
      ids[changed] = row.id;
      newPrices[changed] = res.priceKurus;
      oldPrices[changed] = row.price_kurus;
      reasons[changed] = res.reason;
      changed++;
    }
  }
  processed += rows.length;
  lastId = rows[rows.length - 1].id;
  parentPort.postMessage({ type: 'progress', processed });
}

db.close();

const out = {
  type: 'done',
  processed,
  changed,
  reasonCounts,
  ids: ids.slice(0, changed),
  newPrices: newPrices.slice(0, changed),
  oldPrices: oldPrices.slice(0, changed),
  reasons: reasons.slice(0, changed),
};
parentPort.postMessage(out, [out.ids.buffer, out.newPrices.buffer, out.oldPrices.buffer, out.reasons.buffer]);
