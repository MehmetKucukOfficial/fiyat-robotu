'use strict';

const { randomUUID } = require('node:crypto');

/**
 * Demo modu: gerçek adaptörler aynen çalışır, sadece `fetch` sahtedir. Böylece
 * paketleme, limit, yeniden deneme ve hata işleme kodu demoda da gerçekten yürür.
 * Belirli oranda 429 (Retry-After ile) ve 503 döner.
 */
function createMockFetch({ latencyMs = 60, rateLimitRate = 0.03, serverErrorRate = 0.03, random = Math.random,
  maxItems = 1000 } = {}) {
  const calls = [];
  async function mockFetch(url, init = {}) {
    const { pathname } = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, pathname, body, headers: init.headers });
    await new Promise((r) => setTimeout(r, latencyMs * (0.5 + random())));

    const json = (status, data, headers = {}) => new Response(JSON.stringify(data), {
      status, headers: { 'content-type': 'application/json', ...headers },
    });

    if (!init.headers?.Authorization?.startsWith('Basic ')) return json(401, { message: 'Unauthorized' });
    const roll = random();
    if (roll < rateLimitRate) return json(429, { message: 'Too Many Requests' }, { 'retry-after': '1' });
    if (roll < rateLimitRate + serverErrorRate) return json(503, { message: 'Service Unavailable' });

    if (method === 'POST' && pathname.endsWith('/products/price-and-inventory')) {
      if (!Array.isArray(body?.items) || body.items.length > maxItems) return json(400, { message: 'items 1..1000 olmalı' });
      return json(200, { batchRequestId: randomUUID() });
    }
    if (method === 'POST' && pathname.endsWith('/price-uploads')) {
      if (!Array.isArray(body) || body.length > maxItems) return json(400, { message: 'Geçersiz liste' });
      return json(200, { id: randomUUID() });
    }
    if (method === 'GET' && /batch-requests|price-uploads\/id/.test(pathname)) {
      return json(200, { status: 'COMPLETED', failedItemCount: 0 });
    }
    return json(404, { message: 'Not Found' });
  }
  mockFetch.calls = calls;
  return mockFetch;
}

module.exports = { createMockFetch };
