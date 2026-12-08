'use strict';

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Token bucket. Pazaryeri limitleri "dakikada N istek" şeklindedir; kova
 * dakikada N jetonla dolar, `burst` kadar ani istek birikebilir.
 * Saat ve uyku fonksiyonu dışarıdan verilebilir: testler gerçek zamanda beklemez.
 */
class TokenBucket {
  constructor({ perMinute, burst = Math.max(1, Math.ceil(perMinute / 12)), now = () => performance.now(), sleep = realSleep }) {
    if (!(perMinute > 0)) throw new RangeError('perMinute > 0 olmalı');
    this.ratePerMs = perMinute / 60_000;
    this.capacity = burst;
    this.tokens = burst;
    this.now = now;
    this.sleep = sleep;
    this.last = now();
    this.queue = Promise.resolve();
  }

  refill() {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + (t - this.last) * this.ratePerMs);
    this.last = t;
  }

  /** Bir jeton alınana kadar bekler. Eşzamanlı çağrılar sıraya girer (adil). */
  take() {
    const p = this.queue.then(async () => {
      this.refill();
      while (this.tokens < 1) {
        await this.sleep(Math.ceil((1 - this.tokens) / this.ratePerMs));
        this.refill();
      }
      this.tokens -= 1;
    });
    this.queue = p.catch(() => {});
    return p;
  }
}

module.exports = { TokenBucket, realSleep };
