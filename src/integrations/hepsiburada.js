'use strict';

const { BaseAdapter } = require('./baseAdapter');
const { requestJson, basicAuth } = require('./http');

/**
 * Hepsiburada Listing External API - toplu fiyat yükleme.
 *
 *   POST {base}/listings/merchantid/{merchantId}/price-uploads
 *   Gövde: [{ hepsiburadaSku, merchantSku, price }]
 *   Yanıt: { id }  -> yükleme takip numarası
 *   GET  {base}/listings/merchantid/{merchantId}/price-uploads/id/{id}  -> sonuç
 *
 * Kimlik: Basic (servis kullanıcı adı : şifre) + User-Agent olarak entegratör adı.
 * Test ortamı: https://listing-external-sit.hepsiburada.com
 */
class HepsiburadaAdapter extends BaseAdapter {
  constructor({ merchantId, username, password, userAgent, baseUrl = 'https://listing-external.hepsiburada.com',
    perMinute = 240, paths = {}, ...rest }) {
    super({ perMinute, ...rest });
    if (!merchantId || !username || !password) throw new Error('Hepsiburada: merchantId, kullanıcı adı ve şifre gerekli');
    this.name = 'Hepsiburada';
    this.merchantId = merchantId;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.paths = {
      priceUploads: `/listings/merchantid/${merchantId}/price-uploads`,
      uploadStatus: (id) => `/listings/merchantid/${merchantId}/price-uploads/id/${id}`,
      ...paths,
    };
    this.headers = {
      Authorization: basicAuth(username, password),
      'User-Agent': userAgent || username,
    };
  }

  toItem(u) {
    return { hepsiburadaSku: u.hb_sku, merchantSku: u.merchant_sku, price: u.price_kurus / 100 };
  }

  async sendBatch(items) {
    const res = await requestJson(this.fetch, this.baseUrl + this.paths.priceUploads, {
      method: 'POST', headers: this.headers, body: items,
    });
    if (!res?.id) throw new Error('Hepsiburada yanıtında yükleme id yok');
    return res.id;
  }

  async getUploadStatus(id) {
    await this.limiter.take();
    return requestJson(this.fetch, this.baseUrl + this.paths.uploadStatus(id), { headers: this.headers });
  }
}

module.exports = { HepsiburadaAdapter };
