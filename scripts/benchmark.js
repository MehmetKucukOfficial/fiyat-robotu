'use strict';

/**
 * Hız testi: N ürünlük katalog üretir, farklı worker sayılarıyla yeniden fiyatlar.
 *   npm run bench              -> 100.000 ürün
 *   npm run bench -- 500000    -> 500.000 ürün
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, migrate, driverName } = require('../src/db/database');
const { seedCatalog } = require('../src/db/seed');
const { Repository } = require('../src/db/repository');
const { runRepriceJob, defaultWorkerCount } = require('../src/core/repriceJob');

async function main() {
  const count = Number(process.argv[2]) || 100_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiyat-robotu-bench-'));
  const file = path.join(dir, 'bench.db');
  const db = openDatabase(file);
  migrate(db);
  const repo = new Repository(db);

  console.log(`Sürücü: ${driverName} · CPU: ${os.cpus()[0].model.trim()} (${os.cpus().length} çekirdek) · Node ${process.version}`);
  let t = performance.now();
  seedCatalog(db, { count, seed: 42 });
  const comp = db.prepare('SELECT COUNT(*) n FROM competitor_prices').get().n;
  console.log(`Katalog: ${count.toLocaleString('tr-TR')} ürün, ${comp.toLocaleString('tr-TR')} rakip fiyatı -> ${Math.round(performance.now() - t)} ms\n`);

  const counts = [...new Set([1, 2, 4, defaultWorkerCount()])].filter((n) => n <= defaultWorkerCount()).sort((a, b) => a - b);
  const rows = [];
  for (const workers of counts) {
    // Her ölçüm aynı başlangıç durumundan: fiyatları geri al
    db.exec(`UPDATE products SET price_kurus = (SELECT old_kurus FROM price_history h WHERE h.product_id = products.id
               ORDER BY h.id LIMIT 1) WHERE id IN (SELECT product_id FROM price_history);
             DELETE FROM price_history; DELETE FROM price_outbox;`);
    t = performance.now();
    const s = await runRepriceJob({ repo, dbPath: file, workers });
    rows.push({
      worker: workers,
      'hesaplama (ms)': s.computeMs,
      'yazma (ms)': s.writeMs,
      'toplam (ms)': s.durationMs,
      'ürün/sn': s.perSecond.toLocaleString('tr-TR'),
      değişen: s.changed.toLocaleString('tr-TR'),
    });
  }
  console.table(rows);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((err) => { console.error(err); process.exit(1); });
