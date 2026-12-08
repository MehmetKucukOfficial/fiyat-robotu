'use strict';

/* global api */
const $ = (sel) => document.querySelector(sel);
const nf = new Intl.NumberFormat('tr-TR');
const tl = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });
const money = (k) => (k === null || k === undefined ? '—' : tl.format(k / 100));
const pct = (r) => `%${(r * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`;

/** innerHTML kullanmadan güvenli eleman üretir (ürün adları dış kaynaktan gelir). */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : String(c));
  return node;
}

const state = { page: 1, pageSize: 50, search: '', marketplace: '', total: 0, reasons: {}, busy: null, products: 0 };

// ---------------- log ----------------
function addLog({ ts, level, msg }) {
  const list = $('#log');
  const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 20;
  list.append(el('li', { class: level }, el('time', {}, new Date(ts).toLocaleTimeString('tr-TR')), msg));
  while (list.children.length > 400) list.firstChild.remove();
  if (stick) list.scrollTop = list.scrollHeight;
}
api.on('log', addLog);
$('#btn-clear-log').onclick = () => { $('#log').textContent = ''; };

function toast(err) { addLog({ ts: Date.now(), level: 'error', msg: err.message || String(err) }); }

// ---------------- sayaç ----------------
// Sayaç requestAnimationFrame ile akar: iş sürerken akıcı kalması, ana pencerenin donmadığının kanıtı.
let timerStart = 0;
let timerRaf = 0;
function fmtTime(ms) {
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(Math.floor(ms % 1000)).padStart(3, '0')}`;
}
function startTimer(label) {
  timerStart = performance.now();
  $('#timer-label').textContent = label;
  const tick = () => { $('#timer').textContent = fmtTime(performance.now() - timerStart); timerRaf = requestAnimationFrame(tick); };
  tick();
}
function stopTimer(label, exactMs) {
  cancelAnimationFrame(timerRaf);
  $('#timer').textContent = fmtTime(exactMs ?? performance.now() - timerStart);
  $('#timer-label').textContent = label;
}
function setProgress(done, total, text) {
  $('#bar').style.width = `${total ? Math.min(100, (done / total) * 100) : 0}%`;
  $('#progress-text').textContent = text;
}

api.on('job:progress', (p) => {
  const label = p.phase === 'compute' ? 'Hesaplanıyor (worker thread)' : 'Veritabanına yazılıyor';
  setProgress(p.processed, p.total, `${label}: ${nf.format(p.processed)} / ${nf.format(p.total)}`);
});
api.on('sync:progress', (p) => {
  setProgress(1, 1, `${p.marketplace}: ${nf.format(p.sent)} gönderildi, ${nf.format(p.failed)} hatalı`);
});
api.on('busy', (b) => setBusy(b?.kind || null));

function setBusy(kind) {
  state.busy = kind;
  for (const id of ['#btn-reprice', '#btn-sync', '#btn-simulate', '#btn-reset', '#btn-requeue']) $(id).disabled = !!kind;
  $('#btn-cancel').disabled = !kind;
}

// ---------------- özet ----------------
function renderStats(stats) {
  state.products = stats.products;
  $('#btn-reprice').textContent = `${nf.format(stats.products)} ürünü yeniden fiyatla`;
  $('#st-products').textContent = nf.format(stats.products);
  const j = stats.lastJob;
  const d = j?.detail ? JSON.parse(j.detail) : null;
  $('#st-changed').textContent = j ? nf.format(j.changed_count) : '—';
  $('#st-duration').textContent = j && j.duration_ms !== null ? `${nf.format(j.duration_ms)} ms` : '—';
  $('#st-speed').textContent = d ? `${nf.format(d.perSecond)} ürün/sn` : '—';
  $('#st-pending').textContent = nf.format(stats.outbox.pending || 0);
  $('#st-sent').textContent = `${nf.format(stats.outbox.sent || 0)} / ${nf.format(stats.outbox.failed || 0)}`;
}

function renderModes(modes) {
  for (const [mp, mode] of Object.entries(modes)) {
    const n = $(`#mode-${mp}`);
    n.className = `mode ${mode}`;
    n.textContent = `${mp === 'trendyol' ? 'Trendyol' : 'Hepsiburada'}: ${mode === 'live' ? 'CANLI' : 'DEMO'}`;
  }
}

// ---------------- ürünler ----------------
async function loadProducts() {
  const res = await api.listProducts({ page: state.page, pageSize: state.pageSize, search: state.search, marketplace: state.marketplace });
  state.total = res.total;
  const pages = Math.max(1, Math.ceil(res.total / state.pageSize));
  $('#result-count').textContent = `${nf.format(res.total)} ürün`;
  $('#page-info').textContent = `Sayfa ${nf.format(state.page)} / ${nf.format(pages)}`;
  $('#prev').disabled = state.page <= 1;
  $('#next').disabled = state.page >= pages;
  $('#product-rows').replaceChildren(...res.rows.map((p) => {
    // Buybox tahmini: rakip yoksa ya da en ucuz bizsek bizde (gerçekte satıcı puanı da etkiler).
    const weWin = p.comp_min === null || p.price_kurus < p.comp_min;
    const diff = p.comp_min === null ? '' : p.price_kurus < p.comp_min ? 'better' : p.price_kurus > p.comp_min ? 'worse' : '';
    return el('tr', { onclick: () => openDetail(p.id) },
      el('td', {}, p.merchant_sku),
      el('td', { class: 'title', title: p.title }, p.title),
      el('td', {}, el('span', { class: `badge ${p.marketplace === 'trendyol' ? 'ty' : 'hb'}` }, p.marketplace === 'trendyol' ? 'Trendyol' : 'Hepsiburada')),
      el('td', { class: 'num' }, money(p.cost_kurus)),
      el('td', { class: `num ${diff}` }, money(p.price_kurus)),
      el('td', { class: 'num' }, p.comp_min === null ? 'rakip yok' : `${money(p.comp_min)} (${p.comp_count})`),
      el('td', {}, el('span', { class: `badge ${weWin ? 'yes' : 'no'}` }, weWin ? 'Bizde' : 'Rakipte')),
      el('td', {}, p.rule_name),
      el('td', { class: 'muted' }, p.last_reason === null ? '—' : state.reasons[p.last_reason]));
  }));
}

let searchDebounce;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => { state.search = e.target.value.trim(); state.page = 1; loadProducts().catch(toast); }, 250);
});
$('#filter-mp').onchange = (e) => { state.marketplace = e.target.value; state.page = 1; loadProducts().catch(toast); };
$('#prev').onclick = () => { state.page--; loadProducts().catch(toast); };
$('#next').onclick = () => { state.page++; loadProducts().catch(toast); };

async function openDetail(id) {
  const { product: p, competitors, history } = await api.productDetail(id);
  const floor = Math.ceil((p.cost_kurus + p.shipping_kurus) / (1 - p.commission_rate));
  $('#detail-title').textContent = `${p.title} · ${p.merchant_sku}`;
  const kv = (k, v) => el('div', {}, el('span', {}, k), v);
  $('#detail-body').replaceChildren(
    el('div', { class: 'kv' },
      kv('Fiyatımız', money(p.price_kurus)), kv('Maliyet', money(p.cost_kurus)),
      kv('Kargo', money(p.shipping_kurus)), kv('Komisyon', pct(p.commission_rate)),
      kv('Başa baş fiyat', money(floor)), kv('Min / Maks', `${money(p.min_price_kurus || null)} / ${money(p.max_price_kurus || null)}`),
      kv('Kural', p.rule_name), kv('Barkod', p.barcode)),
    el('h3', {}, 'Rakipler'),
    competitors.length
      ? el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Satıcı'), el('th', { class: 'num' }, 'Fiyat'), el('th', { class: 'num' }, 'Bizimle farkı'))),
        el('tbody', {}, competitors.map((c) => el('tr', {}, el('td', {}, c.seller), el('td', { class: 'num' }, money(c.price_kurus)),
          el('td', { class: `num ${c.price_kurus > p.price_kurus ? 'better' : 'worse'}` }, money(c.price_kurus - p.price_kurus))))))
      : el('p', { class: 'muted' }, 'Bu üründe rakip yok.'),
    el('h3', {}, 'Fiyat geçmişi'),
    history.length
      ? el('table', {}, el('tbody', {}, history.map((h) => el('tr', {},
        el('td', {}, new Date(h.created_at).toLocaleString('tr-TR')),
        el('td', { class: 'num' }, money(h.old_kurus)), el('td', {}, '→'),
        el('td', { class: `num ${h.new_kurus < h.old_kurus ? 'better' : 'worse'}` }, money(h.new_kurus)),
        el('td', { class: 'muted' }, state.reasons[h.reason])))))
      : el('p', { class: 'muted' }, 'Henüz fiyat değişikliği yok.'),
  );
  $('#detail').showModal();
}
$('#detail-close').onclick = () => $('#detail').close();

// ---------------- kurallar ----------------
async function loadRules() {
  const rules = await api.listRules();
  $('#rules').replaceChildren(...rules.map((r) => {
    const form = el('form', { class: 'card' },
      el('label', {}, 'Kural adı', el('input', { name: 'name', value: r.name, required: true })),
      el('div', { class: 'grid2' },
        el('label', {}, 'Strateji', el('select', { name: 'strategy' },
          el('option', { value: 'amount', selected: r.strategy === 'amount' }, 'Rakipten X TL ucuz'),
          el('option', { value: 'percent', selected: r.strategy === 'percent' }, 'Rakipten %Y ucuz'))),
        el('label', {}, 'X (TL) / Y (%)', el('input', {
          name: 'value', type: 'number', step: '0.01', min: '0',
          value: r.strategy === 'amount' ? r.amountKurus / 100 : r.percent,
        }))),
      el('div', { class: 'grid2' },
        el('label', {}, 'Minimum kâr marjı (%)', el('input', { name: 'minMargin', type: 'number', step: '0.5', min: '0', max: '80', value: r.minMarginRate * 100 })),
        el('label', {}, 'Tek seferde maks. değişim (%)', el('input', { name: 'maxStep', type: 'number', step: '1', min: '0', max: '100', value: r.maxStepPercent }))),
      el('label', {}, 'Rakip yoksa', el('select', { name: 'noCompetitor' },
        el('option', { value: 'keep', selected: r.noCompetitor === 'keep' }, 'Fiyatı koru'),
        el('option', { value: 'max', selected: r.noCompetitor === 'max' }, 'Maksimum fiyata çık'))),
      el('label', { class: 'check' }, el('input', { name: 'keepBuybox', type: 'checkbox', checked: r.keepBuybox }),
        "Buybox'ı kaybetme (gerekirse marjdan feragat et, başa başın altına inme)"),
      el('div', { class: 'row' }, el('button', { class: 'btn-primary small', type: 'submit' }, 'Kaydet')));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const strategy = f.get('strategy');
      const value = Number(f.get('value'));
      try {
        await api.saveRule({
          id: r.id, name: f.get('name'), strategy,
          amountKurus: strategy === 'amount' ? Math.round(value * 100) : 0,
          percent: strategy === 'percent' ? value : 0,
          minMarginRate: Number(f.get('minMargin')) / 100,
          maxStepPercent: Number(f.get('maxStep')),
          noCompetitor: f.get('noCompetitor'),
          keepBuybox: f.get('keepBuybox') === 'on',
        });
        loadProducts().catch(toast);
      } catch (err) { toast(err); }
    });
    return form;
  }));
}

// ---------------- entegrasyon ----------------
async function loadSettings() {
  const s = await api.getSettings();
  for (const mp of ['trendyol', 'hepsiburada']) {
    const form = $(`#form-${mp}`);
    for (const input of form.querySelectorAll('input')) {
      const v = s[mp]?.[input.name] || '';
      if (input.type === 'password') { input.value = ''; input.placeholder = v ? 'kayıtlı (değiştirmek için yazın)' : ''; }
      else input.value = v;
    }
  }
  $('#enc-info').textContent = s.encrypted
    ? 'Sırlar işletim sisteminin anahtar zinciriyle şifreleniyor.'
    : 'Uyarı: bu sistemde şifreleme kullanılamıyor, sırlar düz metin saklanır.';
}
for (const mp of ['trendyol', 'hepsiburada']) {
  $(`#form-${mp}`).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api.saveSettings(mp, Object.fromEntries(new FormData(e.target)));
      renderModes(res.modes);
      loadSettings();
    } catch (err) { toast(err); }
  });
}
document.querySelectorAll('[data-clear]').forEach((b) => {
  b.onclick = async () => {
    const res = await api.saveSettings(b.dataset.clear, { clear: true }).catch(toast);
    if (res) { renderModes(res.modes); loadSettings(); }
  };
});

// ---------------- aksiyonlar ----------------
$('#btn-reprice').onclick = async () => {
  startTimer('Yeniden fiyatlama sürüyor');
  setProgress(0, 1, 'Worker thread\'ler başlatılıyor...');
  try {
    const { summary, stats } = await api.reprice();
    stopTimer(`${nf.format(summary.total)} ürün · ${nf.format(summary.changed)} değişti · ${summary.workers} worker`, summary.durationMs);
    setProgress(1, 1, `Hesaplama ${nf.format(summary.computeMs)} ms + yazma ${nf.format(summary.writeMs)} ms`);
    renderStats(stats);
    loadProducts().catch(toast);
  } catch (err) { stopTimer('Durdu'); toast(err); }
};

$('#btn-sync').onclick = async () => {
  startTimer('Pazaryerlerine gönderiliyor');
  try {
    const { results, stats } = await api.sync();
    const sent = results.reduce((a, r) => a + r.sent, 0);
    stopTimer(`${nf.format(sent)} fiyat gönderildi`);
    renderStats(stats);
  } catch (err) { stopTimer('Durdu'); toast(err); }
};

$('#btn-cancel').onclick = () => api.cancel().catch(toast);
$('#btn-simulate').onclick = () => api.simulateMarket().then(() => loadProducts()).catch(toast);
$('#btn-requeue').onclick = () => api.requeueFailed().then(renderStats).catch(toast);
$('#btn-reset').onclick = async () => {
  const n = Number($('#catalog-size').value);
  if (!window.confirm(`Mevcut veriler silinip ${nf.format(n)} ürünlük yeni katalog oluşturulacak. Devam?`)) return;
  try {
    renderStats(await api.resetCatalog(n));
    state.page = 1;
    loadRules().catch(toast);
    loadProducts().catch(toast);
  } catch (err) { toast(err); }
};

// ---------------- sekmeler ----------------
document.querySelectorAll('.tab').forEach((t) => {
  t.onclick = () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.tab-body').forEach((b) => b.classList.toggle('active', b.id === `tab-${t.dataset.tab}`));
  };
});

// ---------------- açılış ----------------
(async () => {
  try {
    const info = await api.info();
    state.reasons = info.reasons;
    $('#version').textContent = `v${info.version} · ${info.driver} · ${info.workers} worker`;
    info.logs.forEach(addLog);
    renderModes(info.modes);
    renderStats(info.stats);
    setBusy(info.busy);
    await Promise.all([loadProducts(), loadRules(), loadSettings()]);
  } catch (err) { toast(err); }
})();
