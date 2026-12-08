'use strict';

const path = require('node:path');
const { app, BrowserWindow, ipcMain, safeStorage, shell } = require('electron');
const { openDatabase, migrate, driverName } = require('../db/database');
const { Repository } = require('../db/repository');
const { seedCatalog } = require('../db/seed');
const { runRepriceJob, defaultWorkerCount } = require('../core/repriceJob');
const { REASON_TEXT } = require('../core/pricingEngine');
const { createAdapters, syncOutbox } = require('../integrations/syncService');
const { createCredentialStore } = require('./credentials');
const { setupAutoUpdate } = require('./updater');

const DEFAULT_CATALOG_SIZE = 100_000;

let win;
let db;
let repo;
let creds;
let dbPath;
let running = null; // { kind, controller }
const logBuffer = [];

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function log(msg, level = 'info') {
  const entry = { ts: Date.now(), level, msg };
  logBuffer.push(entry);
  if (logBuffer.length > 500) logBuffer.shift();
  send('log', entry);
}

async function adapters() {
  return createAdapters(await creds.load(), { onLog: log });
}

async function modes() {
  const a = await adapters();
  return { trendyol: a.trendyol.mode, hepsiburada: a.hepsiburada.mode };
}

/** Aynı anda tek ağır iş: ikinci tıklama yeni iş başlatmaz. */
async function exclusive(kind, fn) {
  if (running) throw new Error(`Şu an "${running.kind}" işi çalışıyor`);
  const controller = new AbortController();
  running = { kind, controller };
  send('busy', { kind });
  try {
    return await fn(controller.signal);
  } finally {
    running = null;
    send('busy', null);
  }
}

function initDatabase() {
  dbPath = path.join(app.getPath('userData'), 'fiyat-robotu.db');
  db = openDatabase(dbPath);
  migrate(db);
  repo = new Repository(db);
  creds = createCredentialStore(repo, safeStorage);
  if (repo.idRange().count === 0) {
    const t = Date.now();
    seedCatalog(db, { count: DEFAULT_CATALOG_SIZE });
    log(`İlk açılış: ${DEFAULT_CATALOG_SIZE.toLocaleString('tr-TR')} ürünlük demo katalog ${Date.now() - t} ms'de oluşturuldu`);
  }
}

function registerIpc() {
  const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      log(err.message, 'error');
      return { ok: false, error: err.message };
    }
  });

  handle('app:info', async () => ({
    version: app.getVersion(),
    driver: driverName,
    workers: defaultWorkerCount(),
    modes: await modes(),
    stats: repo.stats(),
    reasons: REASON_TEXT,
    logs: logBuffer,
    busy: running?.kind || null,
  }));
  handle('products:list', (q) => repo.listProducts(q));
  handle('products:detail', (id) => repo.productDetail(id));
  handle('rules:list', () => repo.listRules());
  handle('rules:save', (rule) => {
    const id = repo.saveRule(rule);
    log(`Kural kaydedildi: ${rule.name}`, 'success');
    return id;
  });

  handle('job:reprice', () => exclusive('Yeniden fiyatlama', async (signal) => {
    let last = 0;
    const summary = await runRepriceJob({
      repo, dbPath, signal, onLog: log,
      onProgress: (p) => {
        const now = Date.now();
        if (now - last > 50 || p.processed === p.total) { last = now; send('job:progress', p); }
      },
    });
    return { summary, stats: repo.stats() };
  }));
  handle('job:cancel', () => { running?.controller.abort(); return true; });

  handle('sync:run', () => exclusive('Pazaryerine gönderim', async (signal) => {
    const a = await adapters();
    const results = [];
    for (const mp of ['trendyol', 'hepsiburada']) {
      const t = Date.now();
      log(`${a[mp].adapter.name} gönderimi başladı (${a[mp].mode === 'live' ? 'CANLI' : 'DEMO'} mod)`);
      const r = await syncOutbox({
        repo, marketplace: mp, adapter: a[mp].adapter, signal, onLog: log,
        onProgress: (p) => send('sync:progress', p),
      });
      log(`${a[mp].adapter.name}: ${r.sent.toLocaleString('tr-TR')} gönderildi, ${r.failed} başarısız (${Date.now() - t} ms)`,
        r.failed ? 'warn' : 'success');
      results.push(r);
    }
    return { results, stats: repo.stats() };
  }));
  handle('sync:requeue', () => {
    const n = repo.requeueFailed();
    log(`${n} başarısız kayıt yeniden kuyruğa alındı`);
    return repo.stats();
  });

  handle('market:simulate', () => {
    const n = repo.simulateMarket(30);
    log(`Piyasa simülasyonu: ${n.toLocaleString('tr-TR')} rakip fiyatı değişti`);
    return n;
  });
  handle('catalog:reset', (count) => exclusive('Katalog oluşturma', async () => {
    const n = Math.max(1000, Math.min(1_000_000, Number(count) || DEFAULT_CATALOG_SIZE));
    const t = Date.now();
    seedCatalog(db, { count: n, seed: Date.now() % 100000 });
    log(`${n.toLocaleString('tr-TR')} ürünlük yeni demo katalog ${Date.now() - t} ms'de oluşturuldu`, 'success');
    return repo.stats();
  }));

  handle('settings:get', () => creds.publicView());
  handle('settings:save', async ({ marketplace, values }) => {
    if (!['trendyol', 'hepsiburada'].includes(marketplace)) throw new Error('Bilinmeyen pazaryeri');
    await creds.save(marketplace, values);
    const m = await modes();
    log(`${marketplace} ayarları kaydedildi, mod: ${m[marketplace] === 'live' ? 'CANLI' : 'DEMO'}`, 'success');
    return { view: await creds.publicView(), modes: m };
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1100,
    minHeight: 700,
    title: 'Fiyat Robotu',
    backgroundColor: '#0f1419',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

// Testler ve duman testi kullanıcının gerçek verisine dokunmasın diye ayrı klasör.
if (process.env.FR_USER_DATA) app.setPath('userData', process.env.FR_USER_DATA);

if (!process.env.FR_SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    initDatabase();
    registerIpc();
    createWindow();
    if (process.env.FR_SMOKE) require('./smoke').runSmoke(win, app);
    else setupAutoUpdate({ app, log });
    log(`Hazır. SQLite sürücüsü: ${driverName}, ${defaultWorkerCount()} worker thread`);
  });
  app.on('window-all-closed', () => {
    running?.controller.abort();
    db?.close();
    app.quit();
  });
}
