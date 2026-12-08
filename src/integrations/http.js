'use strict';

const { realSleep } = require('./rateLimiter');

class HttpError extends Error {
  constructor(status, message, { body, retryAfterMs } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfter(value) {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs)) return secs * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/** 429, 5xx, zaman aşımı ve ağ hataları tekrar denenir; 4xx (yetki, doğrulama) denenmez. */
function isRetryable(err) {
  if (err instanceof HttpError) return err.status === 429 || err.status >= 500;
  return err.name === 'TimeoutError' || err.name === 'AbortError' || err.code === 'ECONNRESET'
    || err.code === 'ETIMEDOUT' || err.code === 'ENOTFOUND' || err.cause?.code === 'ECONNRESET'
    || err.message === 'fetch failed';
}

/**
 * Üstel geri çekilme + jitter ile yeniden deneme. Sunucu Retry-After verdiyse ona uyulur.
 */
async function withRetry(fn, { retries = 5, baseDelayMs = 500, maxDelayMs = 30_000, sleep = realSleep,
  random = Math.random, onRetry = () => {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || !isRetryable(err)) throw err;
      const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt) * (0.5 + random() / 2);
      const delay = Math.round(err.retryAfterMs ?? backoff);
      onRetry({ attempt: attempt + 1, delay, error: err });
      await sleep(delay);
    }
  }
}

async function requestJson(fetchImpl, url, { method = 'GET', headers = {}, body, timeoutMs = 30_000 } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.errors?.[0]?.message)) || res.statusText || 'İstek başarısız';
    throw new HttpError(res.status, `${method} ${new URL(url).pathname} -> ${res.status}: ${msg}`, {
      body: data, retryAfterMs: parseRetryAfter(res.headers.get('retry-after')),
    });
  }
  return data;
}

function basicAuth(user, pass) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** `items` üzerinde en fazla `n` eşzamanlı async iş çalıştırır, sırayı korur. */
async function mapConcurrent(items, n, fn) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
  return results;
}

module.exports = { HttpError, withRetry, isRetryable, requestJson, basicAuth, chunk, mapConcurrent, parseRetryAfter };
