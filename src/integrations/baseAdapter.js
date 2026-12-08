'use strict';

const { TokenBucket } = require('./rateLimiter');
const { withRetry, chunk, mapConcurrent } = require('./http');

/**
 * Ortak akış: güncellemeleri `batchSize`'lık paketlere böl, her istekten önce
 * limitten jeton al, geçici hatalarda yeniden dene. Bir paketin hatası diğerlerini
 * durdurmaz; sonuç paket paket döner, senkron servisi outbox'ı buna göre işaretler.
 */
class BaseAdapter {
  constructor({ fetch = globalThis.fetch, perMinute, burst, batchSize = 1000, concurrency = 2,
    retry = {}, limiter, onLog = () => {} }) {
    if (typeof fetch !== 'function') throw new Error('fetch fonksiyonu gerekli');
    this.fetch = fetch;
    this.batchSize = batchSize;
    this.concurrency = concurrency;
    this.retry = retry;
    this.limiter = limiter || new TokenBucket({ perMinute, burst });
    this.onLog = onLog;
  }

  /** Alt sınıf: bir paketi gönderir, pazaryerinin takip numarasını döner. */
  // eslint-disable-next-line no-unused-vars
  async sendBatch(items) { throw new Error('sendBatch uygulanmalı'); }

  /** Alt sınıf: outbox satırını pazaryeri gövde formatına çevirir. */
  // eslint-disable-next-line no-unused-vars
  toItem(update) { throw new Error('toItem uygulanmalı'); }

  /**
   * @param {Array<{product_id:number, price_kurus:number}>} updates outbox satırları
   * @returns {Promise<Array<{ok:boolean, ref?:string, error?:string, productIds:number[]}>>}
   */
  async pushPrices(updates) {
    const batches = chunk(updates, this.batchSize);
    return mapConcurrent(batches, this.concurrency, async (batch, i) => {
      const productIds = batch.map((u) => u.product_id);
      try {
        const ref = await withRetry(async () => {
          await this.limiter.take();
          return this.sendBatch(batch.map((u) => this.toItem(u)));
        }, {
          ...this.retry,
          onRetry: ({ attempt, delay, error }) =>
            this.onLog(`${this.name}: paket ${i + 1} tekrar deneniyor (#${attempt}, ${delay} ms) - ${error.message}`, 'warn'),
        });
        return { ok: true, ref: String(ref), productIds };
      } catch (err) {
        return { ok: false, error: err.message, productIds };
      }
    });
  }
}

module.exports = { BaseAdapter };
