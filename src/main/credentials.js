'use strict';

/**
 * API anahtarları veritabanında işletim sisteminin anahtar zinciriyle
 * (Electron safeStorage: Windows DPAPI, macOS Keychain, Linux libsecret)
 * şifrelenmiş olarak tutulur. Arayüze sırlar asla geri gönderilmez.
 * Electron 45+ async safeStorage API'si kullanılır; eski sürümlerde senkron API'ye düşer.
 */
const SECRET_FIELDS = { trendyol: ['apiKey', 'apiSecret'], hepsiburada: ['password'] };

function createCredentialStore(repo, safeStorage) {
  const hasAsync = typeof safeStorage?.isAsyncEncryptionAvailable === 'function';

  async function canEncrypt() {
    try {
      if (hasAsync) return (await safeStorage.isAsyncEncryptionAvailable()) === true;
      return safeStorage?.isEncryptionAvailable?.() === true;
    } catch {
      return false;
    }
  }

  async function enc(v) {
    if (!(await canEncrypt())) return `raw:${v}`;
    const buf = hasAsync ? await safeStorage.encryptStringAsync(v) : safeStorage.encryptString(v);
    return `enc:${buf.toString('base64')}`;
  }

  async function dec(v) {
    if (typeof v !== 'string') return v;
    if (v.startsWith('raw:')) return v.slice(4);
    if (!v.startsWith('enc:')) return v;
    const buf = Buffer.from(v.slice(4), 'base64');
    if (hasAsync) return (await safeStorage.decryptStringAsync(buf)).result;
    return safeStorage.decryptString(buf);
  }

  async function load() {
    const stored = repo.getSetting('credentials', {});
    const out = {};
    for (const [mp, fields] of Object.entries(stored)) {
      out[mp] = {};
      for (const [k, v] of Object.entries(fields)) out[mp][k] = SECRET_FIELDS[mp]?.includes(k) ? await dec(v) : v;
    }
    return out;
  }

  /** Boş bırakılan sır alanı mevcut değeri korur; `clear: true` pazaryerini demoya döndürür. */
  async function save(marketplace, values) {
    const stored = repo.getSetting('credentials', {});
    if (values.clear) {
      delete stored[marketplace];
    } else {
      const cur = stored[marketplace] || {};
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined || v === null || v === '') continue;
        cur[k] = SECRET_FIELDS[marketplace]?.includes(k) ? await enc(String(v)) : String(v).trim();
      }
      stored[marketplace] = cur;
    }
    repo.setSetting('credentials', stored);
  }

  /** Arayüze gidecek, sırları maskelenmiş görünüm (çözme gerektirmez). */
  async function publicView() {
    const stored = repo.getSetting('credentials', {});
    const mask = (mp, obj = {}) => Object.fromEntries(Object.entries(obj).map(([k, v]) =>
      [k, SECRET_FIELDS[mp]?.includes(k) ? (v ? '••••••' : '') : v]));
    return { trendyol: mask('trendyol', stored.trendyol), hepsiburada: mask('hepsiburada', stored.hepsiburada), encrypted: await canEncrypt() };
  }

  return { load, save, publicView };
}

module.exports = { createCredentialStore };
