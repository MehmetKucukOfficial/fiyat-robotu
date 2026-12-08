'use strict';

const { transaction } = require('./database');
const { profitFloorKurus } = require('../core/pricingEngine');

// Tekrarlanabilir sahte veri: aynı seed => aynı katalog (testler ve hız ölçümü için).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CATEGORIES = [
  { name: 'Elektronik', commission: 0.08, items: ['Bluetooth Kulaklık', 'Powerbank 20000mAh', 'Akıllı Saat', 'USB-C Şarj Aleti', 'Kablosuz Mouse'] },
  { name: 'Ev & Yaşam', commission: 0.15, items: ['Çelik Tencere Seti', 'Nevresim Takımı', 'Kahve Makinesi', 'Saklama Kabı Seti', 'Masa Lambası'] },
  { name: 'Moda', commission: 0.21, items: ['Erkek Sneaker', 'Kadın Trençkot', 'Deri Cüzdan', 'Spor Tayt', 'Pamuklu Tişört'] },
  { name: 'Kozmetik', commission: 0.17, items: ['Güneş Kremi SPF50', 'Nemlendirici Krem', 'Parfüm 100ml', 'Şampuan 500ml', 'Ruj'] },
  { name: 'Spor & Outdoor', commission: 0.13, items: ['Yoga Matı', 'Dambıl Seti', 'Kamp Çadırı', 'Termos 1L', 'Bisiklet Kaskı'] },
  { name: 'Anne & Bebek', commission: 0.12, items: ['Bebek Bezi 4 Numara', 'Mama Sandalyesi', 'Biberon Seti', 'Islak Mendil 12li', 'Bebek Arabası'] },
];
const BRANDS = ['Anka', 'Vira', 'Nova', 'Lodos', 'Ekin', 'Pera', 'Truva', 'Zeyna', 'Akya', 'Defne'];
const SELLERS = ['MegaSatış', 'HızlıKargo', 'UcuzBurada', 'TeknoDepo', 'EvimShop', 'ModaPlus', 'StokCity', 'GüvenTicaret'];

const DEFAULT_RULES = [
  { name: 'Rakipten 1 TL ucuz', strategy: 'amount', amount_kurus: 100, percent: 0, min_margin_rate: 0.1, keep_buybox: 0, no_competitor: 'keep', max_step_percent: 0 },
  { name: 'Rakipten %2 ucuz', strategy: 'percent', amount_kurus: 0, percent: 2, min_margin_rate: 0.12, keep_buybox: 0, no_competitor: 'max', max_step_percent: 25 },
  { name: "Buybox'ı kaybetme", strategy: 'amount', amount_kurus: 50, percent: 0, min_margin_rate: 0.08, keep_buybox: 1, no_competitor: 'keep', max_step_percent: 0 },
];

function seedRules(db, now = Date.now()) {
  const stmt = db.prepare(`INSERT INTO rules (name, strategy, amount_kurus, percent, min_margin_rate,
    keep_buybox, no_competitor, max_step_percent, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`);
  return transaction(db, () =>
    DEFAULT_RULES.map((r) => Number(stmt.run(r.name, r.strategy, r.amount_kurus, r.percent,
      r.min_margin_rate, r.keep_buybox, r.no_competitor, r.max_step_percent, now).lastInsertRowid)));
}

/**
 * Kataloğu siler ve `count` ürünlük sahte katalog üretir.
 * @param onProgress (done, total) => void
 */
function seedCatalog(db, { count = 100_000, seed = 42, chunk = 10_000, onProgress } = {}) {
  const rand = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const now = Date.now();

  db.exec(`DELETE FROM price_outbox; DELETE FROM price_history; DELETE FROM competitor_prices;
           DELETE FROM products; DELETE FROM jobs; DELETE FROM rules;`);
  const ruleIds = seedRules(db, now);

  const insProduct = db.prepare(`INSERT INTO products (id, marketplace, merchant_sku, barcode, hb_sku, title,
    category, cost_kurus, shipping_kurus, commission_rate, price_kurus, list_price_kurus, min_price_kurus,
    max_price_kurus, stock, has_buybox, rule_id, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insComp = db.prepare(`INSERT INTO competitor_prices (product_id, seller, price_kurus, is_buybox, fetched_at)
    VALUES (?,?,?,?,?)`);

  for (let start = 1; start <= count; start += chunk) {
    const end = Math.min(count, start + chunk - 1);
    transaction(db, () => {
      for (let id = start; id <= end; id++) {
        const cat = pick(CATEGORIES);
        const marketplace = rand() < 0.5 ? 'trendyol' : 'hepsiburada';
        const cost = Math.round((20 + rand() * rand() * 4000) * 100);
        const shipping = cost > 300_000 ? 0 : Math.round((35 + rand() * 45) * 100);
        const commission = cat.commission + Math.round(rand() * 4) / 100;
        const floor = profitFloorKurus(cost, shipping, commission, 0.1);
        const price = Math.round(floor * (1.05 + rand() * 0.5));
        const minPrice = rand() < 0.3 ? Math.round(floor * 1.02) : 0;
        const maxPrice = Math.round(price * (1.3 + rand() * 0.4));
        const sku = `${marketplace === 'trendyol' ? 'TY' : 'HB'}-${String(id).padStart(7, '0')}`;
        const barcode = String(8690000000000 + id);

        // Rakip fiyatları: %12 üründe rakip yok, diğerlerinde 1-6 satıcı.
        const nComp = rand() < 0.12 ? 0 : 1 + Math.floor(rand() * 6);
        const sellers = new Set();
        const comps = [];
        for (let i = 0; i < nComp; i++) {
          const s = pick(SELLERS);
          if (sellers.has(s)) continue;
          sellers.add(s);
          comps.push([s, Math.max(100, Math.round(price * (0.82 + rand() * 0.33)))]);
        }
        const weHoldBuybox = comps.length === 0 || comps.every((c) => c[1] > price) ? 1 : 0;
        let buyboxIdx = -1;
        if (!weHoldBuybox && comps.length) {
          buyboxIdx = comps.reduce((best, c, i) => (c[1] < comps[best][1] ? i : best), 0);
        }

        insProduct.run(id, marketplace, sku, barcode, marketplace === 'hepsiburada' ? `HBC${(1e9 + id).toString(36).toUpperCase()}` : null,
          `${pick(BRANDS)} ${pick(cat.items)}`, cat.name, cost, shipping, commission, price,
          Math.round(price * 1.2), minPrice, maxPrice, Math.floor(rand() * 500), weHoldBuybox,
          ruleIds[Math.floor(rand() * ruleIds.length)], now);
        comps.forEach(([seller, p], i) => insComp.run(id, seller, p, i === buyboxIdx ? 1 : 0, now));
      }
    });
    onProgress?.(end, count);
  }
  db.exec('ANALYZE');
}

module.exports = { seedCatalog, seedRules, mulberry32, DEFAULT_RULES };
