'use strict';

// Şema MySQL'e birebir taşınabilecek şekilde yazıldı: tamsayı kuruş, açık
// indeksler, durum alanlı outbox tablosu. SQLite'a özgü tek şey AUTOINCREMENT
// yerine INTEGER PRIMARY KEY kullanımı (MySQL'de BIGINT AUTO_INCREMENT).

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rules (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL,
  strategy         TEXT    NOT NULL CHECK (strategy IN ('amount','percent')),
  amount_kurus     INTEGER NOT NULL DEFAULT 0,
  percent          REAL    NOT NULL DEFAULT 0,
  min_margin_rate  REAL    NOT NULL DEFAULT 0.10,
  keep_buybox      INTEGER NOT NULL DEFAULT 0,
  no_competitor    TEXT    NOT NULL DEFAULT 'keep' CHECK (no_competitor IN ('keep','max')),
  max_step_percent REAL    NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id               INTEGER PRIMARY KEY,
  marketplace      TEXT    NOT NULL CHECK (marketplace IN ('trendyol','hepsiburada')),
  merchant_sku     TEXT    NOT NULL,
  barcode          TEXT    NOT NULL,
  hb_sku           TEXT,
  title            TEXT    NOT NULL,
  category         TEXT    NOT NULL,
  cost_kurus       INTEGER NOT NULL,
  shipping_kurus   INTEGER NOT NULL,
  commission_rate  REAL    NOT NULL,
  price_kurus      INTEGER NOT NULL,
  list_price_kurus INTEGER NOT NULL,
  min_price_kurus  INTEGER NOT NULL DEFAULT 0,
  max_price_kurus  INTEGER NOT NULL DEFAULT 0,
  stock            INTEGER NOT NULL DEFAULT 0,
  has_buybox       INTEGER NOT NULL DEFAULT 0,
  rule_id          INTEGER NOT NULL REFERENCES rules(id),
  last_reason      INTEGER,
  updated_at       INTEGER NOT NULL,
  UNIQUE (marketplace, merchant_sku)
);
CREATE INDEX IF NOT EXISTS ix_products_marketplace ON products (marketplace, id);
CREATE INDEX IF NOT EXISTS ix_products_barcode     ON products (barcode);
CREATE INDEX IF NOT EXISTS ix_products_rule        ON products (rule_id);

CREATE TABLE IF NOT EXISTS competitor_prices (
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  seller      TEXT    NOT NULL,
  price_kurus INTEGER NOT NULL,
  is_buybox   INTEGER NOT NULL DEFAULT 0,
  fetched_at  INTEGER NOT NULL,
  PRIMARY KEY (product_id, seller)
);
-- (product_id, price_kurus) kapsayan indeks: "en düşük rakip" sorgusu tabloya hiç dokunmaz.
CREATE INDEX IF NOT EXISTS ix_competitor_min ON competitor_prices (product_id, price_kurus);

CREATE TABLE IF NOT EXISTS jobs (
  id            INTEGER PRIMARY KEY,
  kind          TEXT    NOT NULL,
  status        TEXT    NOT NULL,
  started_at    INTEGER NOT NULL,
  finished_at   INTEGER,
  product_count INTEGER NOT NULL DEFAULT 0,
  changed_count INTEGER NOT NULL DEFAULT 0,
  duration_ms   INTEGER,
  detail        TEXT
);

CREATE TABLE IF NOT EXISTS price_history (
  id          INTEGER PRIMARY KEY,
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  job_id      INTEGER REFERENCES jobs(id),
  old_kurus   INTEGER NOT NULL,
  new_kurus   INTEGER NOT NULL,
  reason      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_history_product ON price_history (product_id, created_at);

-- Outbox: hesaplanan fiyat önce burada bekler, senkron servisi pazaryerine
-- paketler halinde gönderir. Ürün başına tek bekleyen kayıt (UNIQUE).
CREATE TABLE IF NOT EXISTS price_outbox (
  product_id   INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  marketplace  TEXT    NOT NULL,
  price_kurus  INTEGER NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  batch_ref    TEXT,
  last_error   TEXT,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_outbox_status ON price_outbox (status, marketplace, product_id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

module.exports = { SCHEMA, SCHEMA_VERSION };
