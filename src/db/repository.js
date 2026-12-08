'use strict';

const { transaction } = require('./database');

/** Kural satırını motorun beklediği biçime çevirir. */
function ruleFromRow(r) {
  return {
    id: r.id,
    name: r.name,
    strategy: r.strategy,
    amountKurus: r.amount_kurus,
    percent: r.percent,
    minMarginRate: r.min_margin_rate,
    keepBuybox: !!r.keep_buybox,
    noCompetitor: r.no_competitor,
    maxStepPercent: r.max_step_percent,
  };
}

/** Worker'ın kullandığı okuma sorgusu: ürün + en düşük rakip, id aralığında. */
const PRICING_INPUT_SQL = `
  SELECT p.id, p.price_kurus, p.cost_kurus, p.shipping_kurus, p.commission_rate,
         p.min_price_kurus, p.max_price_kurus, p.rule_id,
         (SELECT MIN(c.price_kurus) FROM competitor_prices c WHERE c.product_id = p.id) AS comp_min
  FROM products p
  WHERE p.id > ? AND p.id <= ?
  ORDER BY p.id
  LIMIT ?`;

class Repository {
  constructor(db) {
    this.db = db;
  }

  // ---------- kurallar ----------
  listRules() {
    return this.db.prepare('SELECT * FROM rules ORDER BY id').all().map(ruleFromRow);
  }

  saveRule(rule) {
    const now = Date.now();
    const args = [rule.name, rule.strategy, Math.round(rule.amountKurus || 0), Number(rule.percent || 0),
      Number(rule.minMarginRate || 0), rule.keepBuybox ? 1 : 0, rule.noCompetitor || 'keep',
      Number(rule.maxStepPercent || 0), now];
    if (rule.id) {
      this.db.prepare(`UPDATE rules SET name=?, strategy=?, amount_kurus=?, percent=?, min_margin_rate=?,
        keep_buybox=?, no_competitor=?, max_step_percent=?, updated_at=? WHERE id=?`).run(...args, rule.id);
      return rule.id;
    }
    return Number(this.db.prepare(`INSERT INTO rules (name, strategy, amount_kurus, percent, min_margin_rate,
      keep_buybox, no_competitor, max_step_percent, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(...args).lastInsertRowid);
  }

  // ---------- ürünler ----------
  idRange() {
    return this.db.prepare('SELECT COALESCE(MIN(id),0) AS min, COALESCE(MAX(id),0) AS max, COUNT(*) AS count FROM products').get();
  }

  listProducts({ page = 1, pageSize = 50, search = '', marketplace = '' } = {}) {
    const where = [];
    const params = [];
    if (marketplace) { where.push('p.marketplace = ?'); params.push(marketplace); }
    if (search) {
      where.push('(p.title LIKE ? OR p.merchant_sku LIKE ? OR p.barcode = ?)');
      params.push(`%${search}%`, `%${search}%`, search);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM products p ${whereSql}`).get(...params).n;
    const rows = this.db.prepare(`
      SELECT p.id, p.marketplace, p.merchant_sku, p.barcode, p.title, p.category, p.cost_kurus,
             p.shipping_kurus, p.commission_rate, p.price_kurus, p.min_price_kurus, p.max_price_kurus,
             p.stock, p.has_buybox, p.last_reason, r.name AS rule_name,
             (SELECT MIN(c.price_kurus) FROM competitor_prices c WHERE c.product_id = p.id) AS comp_min,
             (SELECT COUNT(*) FROM competitor_prices c WHERE c.product_id = p.id) AS comp_count
      FROM products p JOIN rules r ON r.id = p.rule_id
      ${whereSql}
      ORDER BY p.id LIMIT ? OFFSET ?`).all(...params, pageSize, (page - 1) * pageSize);
    return { total, page, pageSize, rows };
  }

  productDetail(id) {
    const product = this.db.prepare(`SELECT p.*, r.name AS rule_name FROM products p
      JOIN rules r ON r.id = p.rule_id WHERE p.id = ?`).get(id);
    if (!product) return null;
    const competitors = this.db.prepare(`SELECT seller, price_kurus, is_buybox, fetched_at
      FROM competitor_prices WHERE product_id = ? ORDER BY price_kurus`).all(id);
    const history = this.db.prepare(`SELECT old_kurus, new_kurus, reason, created_at FROM price_history
      WHERE product_id = ? ORDER BY created_at DESC, id DESC LIMIT 20`).all(id);
    return { product, competitors, history };
  }

  // ---------- fiyat motoru yazımı ----------
  startJob(kind, productCount) {
    return Number(this.db.prepare(`INSERT INTO jobs (kind, status, started_at, product_count)
      VALUES (?, 'running', ?, ?)`).run(kind, Date.now(), productCount).lastInsertRowid);
  }

  finishJob(jobId, { status, changedCount = 0, durationMs = 0, detail = null }) {
    this.db.prepare(`UPDATE jobs SET status=?, finished_at=?, changed_count=?, duration_ms=?, detail=?
      WHERE id=?`).run(status, Date.now(), changedCount, durationMs, detail ? JSON.stringify(detail) : null, jobId);
  }

  /**
   * Değişen fiyatları tek transaction'da yazar: ürün fiyatı + fiyat geçmişi +
   * outbox (ürün başına tek bekleyen kayıt, UPSERT).
   */
  applyPriceChanges(jobId, ids, newPrices, oldPrices, reasons, from = 0, to = ids.length) {
    const now = Date.now();
    const upd = this.db.prepare('UPDATE products SET price_kurus=?, last_reason=?, updated_at=? WHERE id=?');
    const hist = this.db.prepare(`INSERT INTO price_history (product_id, job_id, old_kurus, new_kurus, reason, created_at)
      VALUES (?,?,?,?,?,?)`);
    const outbox = this.db.prepare(`INSERT INTO price_outbox (product_id, marketplace, price_kurus, status, attempts, updated_at)
      SELECT id, marketplace, ?, 'pending', 0, ? FROM products WHERE id = ?
      ON CONFLICT(product_id) DO UPDATE SET price_kurus=excluded.price_kurus, status='pending',
        attempts=0, last_error=NULL, batch_ref=NULL, updated_at=excluded.updated_at`);
    transaction(this.db, () => {
      for (let i = from; i < to; i++) {
        upd.run(newPrices[i], reasons[i], now, ids[i]);
        hist.run(ids[i], jobId, oldPrices[i], newPrices[i], reasons[i], now);
        outbox.run(newPrices[i], now, ids[i]);
      }
    });
  }

  // ---------- outbox / senkron ----------
  takePending(marketplace, limit) {
    return this.db.prepare(`
      SELECT o.product_id, o.price_kurus, o.attempts, p.barcode, p.merchant_sku, p.hb_sku,
             p.list_price_kurus, p.stock
      FROM price_outbox o JOIN products p ON p.id = o.product_id
      WHERE o.status = 'pending' AND o.marketplace = ?
      ORDER BY o.product_id LIMIT ?`).all(marketplace, limit);
  }

  markSent(productIds, batchRef) {
    const stmt = this.db.prepare(`UPDATE price_outbox SET status='sent', batch_ref=?, attempts=attempts+1,
      last_error=NULL, updated_at=? WHERE product_id=?`);
    const now = Date.now();
    transaction(this.db, () => { for (const id of productIds) stmt.run(batchRef, now, id); });
  }

  markFailed(productIds, error) {
    const stmt = this.db.prepare(`UPDATE price_outbox SET status='failed', attempts=attempts+1,
      last_error=?, updated_at=? WHERE product_id=?`);
    const now = Date.now();
    transaction(this.db, () => { for (const id of productIds) stmt.run(String(error).slice(0, 500), now, id); });
  }

  requeueFailed() {
    return this.db.prepare(`UPDATE price_outbox SET status='pending' WHERE status='failed'`).run().changes;
  }

  /**
   * Demo: piyasa hareketi simülasyonu. Rakip fiyatlarının yaklaşık `percent`%'ini
   * -%6 ile +%6 arasında oynatır, böylece robot tekrar çalıştığında iş çıkar.
   */
  simulateMarket(percent = 30) {
    return this.db.prepare(`UPDATE competitor_prices
      SET price_kurus = MAX(100, CAST(price_kurus * (0.94 + (abs(random()) % 1200) / 10000.0) AS INTEGER)),
          fetched_at = ?
      WHERE abs(random()) % 100 < ?`).run(Date.now(), percent).changes;
  }

  // ---------- özet ----------
  stats() {
    const products = this.db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
    const outbox = Object.fromEntries(this.db.prepare(
      'SELECT status, COUNT(*) AS n FROM price_outbox GROUP BY status').all().map((r) => [r.status, r.n]));
    const lastJob = this.db.prepare(`SELECT * FROM jobs WHERE kind='reprice' ORDER BY id DESC LIMIT 1`).get() || null;
    return { products, outbox, lastJob };
  }

  // ---------- ayarlar ----------
  getSetting(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }

  setSetting(key, value) {
    this.db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(value));
  }
}

module.exports = { Repository, ruleFromRow, PRICING_INPUT_SQL };
