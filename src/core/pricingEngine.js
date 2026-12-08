'use strict';

/**
 * Kural tabanlı fiyat motoru. Saf fonksiyonlardan oluşur: veritabanı, ağ ya da
 * Electron bilgisi yoktur. Bu sayede worker thread'lerde de, testlerde de aynı
 * kod çalışır. Tüm tutarlar tamsayı kuruştur.
 */

const REASON = Object.freeze({
  UNCHANGED: 0, // hesaplanan fiyat mevcut fiyatla aynı
  UNDERCUT: 1, // rakibin altına inildi
  PROFIT_FLOOR: 2, // kâr tabanına takıldı
  MAX_CAP: 3, // maksimum fiyata takıldı
  NO_COMPETITOR: 4, // rakip yok
  CONFLICT: 5, // taban > tavan: ürün yanlış yapılandırılmış, dokunulmadı
  BUYBOX_GUARD: 6, // Buybox için marjdan feragat edildi (başa baş üstünde)
  STEP_LIMIT: 7, // tek seferde izin verilen değişim sınırına takıldı
});

const REASON_TEXT = Object.freeze({
  [REASON.UNCHANGED]: 'Değişiklik yok',
  [REASON.UNDERCUT]: 'Rakibin altına inildi',
  [REASON.PROFIT_FLOOR]: 'Kâr tabanında durdu',
  [REASON.MAX_CAP]: 'Maksimum fiyatta durdu',
  [REASON.NO_COMPETITOR]: 'Rakip yok',
  [REASON.CONFLICT]: 'Taban fiyat tavanın üstünde (kontrol edin)',
  [REASON.BUYBOX_GUARD]: 'Buybox için marjdan feragat',
  [REASON.STEP_LIMIT]: 'Tek seferlik değişim sınırı',
});

const DEFAULT_RULE = Object.freeze({
  strategy: 'amount', // 'amount' (X TL ucuz) | 'percent' (%Y ucuz)
  amountKurus: 100, // 1 TL
  percent: 0,
  minMarginRate: 0.1, // satış fiyatının en az %10'u net kâr
  keepBuybox: false, // true: Buybox için marjı sıfıra kadar feda et
  noCompetitor: 'keep', // 'keep' | 'max': rakip yoksa fiyatı koru ya da tavana çık
  maxStepPercent: 0, // 0 = sınırsız; ör. 20 => bir çalıştırmada en fazla %20 değişim
});

/**
 * Satış fiyatı P için net kâr: P*(1-komisyon) - maliyet - kargo.
 * Bunun en az P*marj olmasını istiyoruz => P >= (maliyet+kargo) / (1-komisyon-marj).
 */
function profitFloorKurus(costKurus, shippingKurus, commissionRate, marginRate) {
  const denom = 1 - commissionRate - marginRate;
  if (denom <= 0) return Number.POSITIVE_INFINITY;
  return Math.ceil((costKurus + shippingKurus) / denom);
}

function netProfitKurus(priceKurus, costKurus, shippingKurus, commissionRate) {
  return Math.round(priceKurus * (1 - commissionRate)) - costKurus - shippingKurus;
}

/**
 * @param {object} p  ürün: priceKurus, costKurus, shippingKurus, commissionRate,
 *                    minPriceKurus, maxPriceKurus, compMinKurus (null = rakip yok)
 * @param {object} rule kural (DEFAULT_RULE alanları)
 * @returns {{priceKurus:number, reason:number, changed:boolean}}
 */
function computePrice(p, rule = DEFAULT_RULE) {
  const r = rule === DEFAULT_RULE ? rule : { ...DEFAULT_RULE, ...rule };
  const current = p.priceKurus;

  const marginFloor = Math.max(
    p.minPriceKurus || 0,
    profitFloorKurus(p.costKurus, p.shippingKurus, p.commissionRate, r.minMarginRate),
  );
  // Buybox koruması açıksa marj feda edilebilir ama zarar edilmez (başa baş tabanı).
  const breakEvenFloor = Math.max(
    p.minPriceKurus || 0,
    profitFloorKurus(p.costKurus, p.shippingKurus, p.commissionRate, 0),
  );
  const ceil = p.maxPriceKurus > 0 ? p.maxPriceKurus : Number.POSITIVE_INFINITY;
  const hardFloor = r.keepBuybox ? breakEvenFloor : marginFloor;

  if (hardFloor > ceil || !Number.isFinite(hardFloor)) {
    return { priceKurus: current, reason: REASON.CONFLICT, changed: false };
  }

  let target;
  let reason;
  if (p.compMinKurus === null || p.compMinKurus === undefined) {
    target = r.noCompetitor === 'max' && Number.isFinite(ceil) ? ceil : current;
    reason = REASON.NO_COMPETITOR;
  } else if (r.strategy === 'percent') {
    target = Math.floor(p.compMinKurus * (1 - r.percent / 100));
    reason = REASON.UNDERCUT;
  } else {
    target = p.compMinKurus - r.amountKurus;
    reason = REASON.UNDERCUT;
  }

  // Tek seferlik değişim sınırı: hatalı rakip verisiyle fiyatın çökmesini engeller.
  if (r.maxStepPercent > 0 && current > 0) {
    const maxDelta = Math.floor((current * r.maxStepPercent) / 100);
    if (target < current - maxDelta) { target = current - maxDelta; reason = REASON.STEP_LIMIT; }
    else if (target > current + maxDelta) { target = current + maxDelta; reason = REASON.STEP_LIMIT; }
  }

  if (target < marginFloor) {
    if (r.keepBuybox && target >= breakEvenFloor) {
      reason = REASON.BUYBOX_GUARD;
    } else {
      target = hardFloor;
      reason = r.keepBuybox ? REASON.BUYBOX_GUARD : REASON.PROFIT_FLOOR;
      if (target === marginFloor) reason = REASON.PROFIT_FLOOR;
    }
  }
  if (target > ceil) {
    target = ceil;
    reason = REASON.MAX_CAP;
  }

  const changed = target !== current;
  return { priceKurus: target, reason: changed ? reason : REASON.UNCHANGED, changed };
}

module.exports = {
  REASON,
  REASON_TEXT,
  DEFAULT_RULE,
  computePrice,
  profitFloorKurus,
  netProfitKurus,
};
