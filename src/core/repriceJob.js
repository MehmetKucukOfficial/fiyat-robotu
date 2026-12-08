'use strict';

const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const WORKER_FILE = path.join(__dirname, 'repriceWorker.js').replace('app.asar', 'app.asar.unpacked');

/** id aralığını `n` eşit parçaya böler: [[from, to], ...] */
function splitRange(min, max, n) {
  const total = max - min + 1;
  if (total <= 0) return [];
  const parts = Math.max(1, Math.min(n, total));
  const size = Math.ceil(total / parts);
  const out = [];
  for (let from = min; from <= max; from += size) out.push([from, Math.min(max, from + size - 1)]);
  return out;
}

function defaultWorkerCount() {
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(8, cpus - 1));
}

const nextTick = () => new Promise((r) => setImmediate(r));

/**
 * 1) Ürünleri id aralıklarına bölüp worker thread'lerde fiyatlar (paralel, salt-okunur).
 * 2) Değişenleri ana süreçte 5000'lik transaction'larla yazar; her paketten sonra
 *    olay döngüsüne nefes aldırır, böylece arayüz IPC'si hiç donmaz.
 *
 * @param {{repo: import('../db/repository').Repository, dbPath: string, workers?: number,
 *          onProgress?: Function, onLog?: Function, signal?: AbortSignal, writeChunk?: number}} opts
 */
async function runRepriceJob({ repo, dbPath, workers = defaultWorkerCount(), onProgress = () => {},
  onLog = () => {}, signal, writeChunk = 5000 }) {
  const t0 = performance.now();
  const range = repo.idRange();
  const jobId = repo.startJob('reprice', range.count);
  const parts = splitRange(range.min, range.max, workers);
  onLog(`İş #${jobId}: ${range.count.toLocaleString('tr-TR')} ürün, ${parts.length} worker thread`);

  const processedBy = new Array(parts.length).fill(0);
  const report = () => onProgress({
    phase: 'compute', processed: processedBy.reduce((a, b) => a + b, 0), total: range.count,
  });

  const active = [];
  const abort = () => active.forEach((w) => w.terminate());
  signal?.addEventListener('abort', abort, { once: true });

  let results;
  try {
    results = await Promise.all(parts.map(([fromId, toId], i) => new Promise((resolve, reject) => {
      const w = new Worker(WORKER_FILE, { workerData: { dbPath, fromId, toId } });
      active.push(w);
      w.on('message', (m) => {
        if (m.type === 'progress') { processedBy[i] = m.processed; report(); }
        else if (m.type === 'done') resolve(m);
      });
      w.on('error', reject);
      w.on('exit', (code) => {
        if (signal?.aborted) reject(new Error('İş iptal edildi'));
        else if (code !== 0) reject(new Error(`Worker ${i} ${code} koduyla çıktı`));
      });
      if (signal?.aborted) w.terminate();
    })));
    if (signal?.aborted) throw new Error('İş iptal edildi');
  } catch (err) {
    abort();
    repo.finishJob(jobId, { status: signal?.aborted ? 'cancelled' : 'failed', durationMs: Math.round(performance.now() - t0) });
    throw err;
  } finally {
    signal?.removeEventListener('abort', abort);
  }

  const computeMs = performance.now() - t0;
  const reasonCounts = {};
  let changedTotal = 0;
  for (const r of results) {
    changedTotal += r.changed;
    for (const [k, v] of Object.entries(r.reasonCounts)) reasonCounts[k] = (reasonCounts[k] || 0) + v;
  }
  onLog(`Hesaplama bitti: ${Math.round(computeMs)} ms, ${changedTotal.toLocaleString('tr-TR')} üründe fiyat değişecek`);

  let written = 0;
  for (const r of results) {
    for (let from = 0; from < r.changed; from += writeChunk) {
      if (signal?.aborted) {
        repo.finishJob(jobId, { status: 'cancelled', changedCount: written, durationMs: Math.round(performance.now() - t0) });
        throw new Error('İş iptal edildi');
      }
      const to = Math.min(r.changed, from + writeChunk);
      repo.applyPriceChanges(jobId, r.ids, r.newPrices, r.oldPrices, r.reasons, from, to);
      written += to - from;
      onProgress({ phase: 'write', processed: written, total: changedTotal });
      await nextTick();
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  const summary = {
    jobId,
    total: range.count,
    changed: changedTotal,
    workers: parts.length,
    computeMs: Math.round(computeMs),
    writeMs: Math.round(durationMs - computeMs),
    durationMs,
    perSecond: Math.round(range.count / (durationMs / 1000)),
    reasonCounts,
  };
  repo.finishJob(jobId, { status: 'done', changedCount: changedTotal, durationMs, detail: summary });
  onLog(`İş #${jobId} tamamlandı: ${durationMs} ms (${summary.perSecond.toLocaleString('tr-TR')} ürün/sn)`);
  return summary;
}

module.exports = { runRepriceJob, splitRange, defaultWorkerCount };
