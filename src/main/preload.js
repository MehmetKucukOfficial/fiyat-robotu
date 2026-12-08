'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Arayüz Node'a doğrudan erişemez; sadece burada açılan dar API'yi görür.
async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

const EVENTS = new Set(['log', 'job:progress', 'sync:progress', 'busy']);

contextBridge.exposeInMainWorld('api', {
  info: () => call('app:info'),
  listProducts: (q) => call('products:list', q),
  productDetail: (id) => call('products:detail', id),
  listRules: () => call('rules:list'),
  saveRule: (rule) => call('rules:save', rule),
  reprice: () => call('job:reprice'),
  cancel: () => call('job:cancel'),
  sync: () => call('sync:run'),
  requeueFailed: () => call('sync:requeue'),
  simulateMarket: () => call('market:simulate'),
  resetCatalog: (count) => call('catalog:reset', count),
  getSettings: () => call('settings:get'),
  saveSettings: (marketplace, values) => call('settings:save', { marketplace, values }),
  on: (channel, cb) => {
    if (!EVENTS.has(channel)) throw new Error(`Bilinmeyen olay: ${channel}`);
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
