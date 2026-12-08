'use strict';

const { SCHEMA, SCHEMA_VERSION } = require('./schema');

/**
 * Sürücü seçimi: önce Node'un yerleşik `node:sqlite` modülü (Node >= 22.13,
 * Electron >= 35). Yerel derleme gerektirmez, worker thread'lerde de çalışır.
 * Yoksa kuruluysa `better-sqlite3`'e düşer. İkisinin API'si (prepare/run/get/
 * all/exec) bu projede kullanılan kısımlarda aynıdır.
 */
function loadDriver() {
  try {
    const { DatabaseSync } = require('node:sqlite');
    return {
      name: 'node:sqlite',
      open: (file, { readonly }) => new DatabaseSync(file, { readOnly: !!readonly }),
    };
  } catch (err) {
    try {
      const BetterSqlite = require('better-sqlite3');
      return {
        name: 'better-sqlite3',
        open: (file, { readonly }) => new BetterSqlite(file, { readonly: !!readonly }),
      };
    } catch {
      throw new Error(
        'SQLite sürücüsü bulunamadı. Node >= 22.13 kullanın ya da `npm i better-sqlite3` kurun.',
      );
    }
  }
}

const driver = loadDriver();

function openDatabase(file, { readonly = false } = {}) {
  const db = driver.open(file, { readonly });
  db.exec('PRAGMA busy_timeout = 5000;');
  if (!readonly) {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
    `);
  }
  return db;
}

function migrate(db) {
  const { user_version: v } = db.prepare('PRAGMA user_version').get();
  if (v >= SCHEMA_VERSION) return;
  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

/** Senkron fonksiyonu tek transaction içinde çalıştırır. */
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { openDatabase, migrate, transaction, driverName: driver.name };
