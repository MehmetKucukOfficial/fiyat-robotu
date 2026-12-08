'use strict';

// Tüm fiyatlar veritabanında ve motorda tamsayı KURUŞ olarak tutulur.
// Böylece 0.1 + 0.2 gibi kayan nokta hataları fiyatlara sızmaz.

function toKurus(tl) {
  if (tl === null || tl === undefined || tl === '') return null;
  const n = typeof tl === 'string' ? Number(tl.replace(',', '.')) : Number(tl);
  if (!Number.isFinite(n)) throw new TypeError(`Geçersiz tutar: ${tl}`);
  return Math.round(n * 100);
}

function fromKurus(kurus) {
  if (kurus === null || kurus === undefined) return null;
  return Math.round(kurus) / 100;
}

const fmt = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });

function formatTL(kurus) {
  if (kurus === null || kurus === undefined) return '—';
  return fmt.format(kurus / 100);
}

module.exports = { toKurus, fromKurus, formatTL };
