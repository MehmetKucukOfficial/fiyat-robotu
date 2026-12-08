'use strict';

const { BaseAdapter } = require('./baseAdapter');
const { requestJson, basicAuth } = require('./http');

/**
 * Trendyol Satıcı API - fiyat ve stok güncelleme.
 *
 *   POST {base}/integration/inventory/sellers/{sellerId}/products/price-and-inventory
 *   Gövde: { items: [{ barcode, salePrice, listPrice, quantity? }] }  (istek başına en fazla 1000 kalem)
 *   Yanıt: { batchRequestId }
 *
 * Fiyat ve stok aynı uç noktadan güncellenir; bu adaptör varsayılan olarak SADECE fiyat
 * gönderir (`sendStock: false`), böylece robot eski bir stok değeriyle gerçek stoğu ezmez.
 * Limit: Trendyol bu işlem için hesaba göre dakikada 350-2000 istek tanır; varsayılan 350.
 * Not: Trendyol'un eski ürün servisleri 15 Ekim 2026'da kapatıldı; uç nokta yolları bu
 * yüzden yapılandırılabilir tutuldu (bkz. `paths`).
 */
class TrendyolAdapter extends BaseAdapter {
  constructor({ sellerId, apiKey, apiSecret, baseUrl = 'https://apigw.trendyol.com', sendStock = false,
    perMinute = 350, paths = {}, ...rest }) {
    super({ perMinute, ...rest });
    if (!sellerId || !apiKey || !apiSecret) throw new Error('Trendyol: sellerId, apiKey ve apiSecret gerekli');
    this.name = 'Trendyol';
    this.sellerId = sellerId;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.sendStock = sendStock;
    this.paths = {
      priceAndInventory: `/integration/inventory/sellers/${sellerId}/products/price-and-inventory`,
      batchStatus: (id) => `/integration/product/sellers/${sellerId}/products/batch-requests/${id}`,
      ...paths,
    };
    this.headers = {
      Authorization: basicAuth(apiKey, apiSecret),
      'User-Agent': `${sellerId} - SelfIntegration`,
    };
  }

  toItem(u) {
    const salePrice = u.price_kurus / 100;
    const item = {
      barcode: u.barcode,
      salePrice,
      // Trendyol listPrice >= salePrice ister.
      listPrice: Math.max(u.list_price_kurus ?? u.price_kurus, u.price_kurus) / 100,
    };
    if (this.sendStock && u.stock !== undefined) item.quantity = u.stock;
    return item;
  }

  async sendBatch(items) {
    const res = await requestJson(this.fetch, this.baseUrl + this.paths.priceAndInventory, {
      method: 'POST', headers: this.headers, body: { items },
    });
    if (!res?.batchRequestId) throw new Error('Trendyol yanıtında batchRequestId yok');
    return res.batchRequestId;
  }

  /** Paket sonucu asenkron işlenir; kalem bazlı başarı/hata buradan okunur. */
  async getBatchStatus(batchRequestId) {
    await this.limiter.take();
    return requestJson(this.fetch, this.baseUrl + this.paths.batchStatus(batchRequestId), { headers: this.headers });
  }
}

module.exports = { TrendyolAdapter };
