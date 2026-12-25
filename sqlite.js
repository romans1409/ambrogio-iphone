// Sul browser prende il posto di node:sqlite e node:fs: db.js resta lo stesso del computer.
import sqlite3InitModule from './sqlite/sqlite.js';

const sqlite3 = await sqlite3InitModule();

/** Chi riapre subito l'app può trovare i file ancora occupati dalla volta prima: si riprova per qualche secondo. */
async function openPool(attempts = 8) {
  try {
    return await sqlite3.installOpfsSAHPoolVfs({
      // Senza preserveOnInitFailure la libreria cancella tutti i dati se l'apertura fallisce.
      preserveOnInitFailure: true, forceReinitIfPreviouslyFailed: true,
    });
  } catch (error) {
    if (attempts <= 1) throw error;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return openPool(attempts - 1);
  }
}

// Con Node, nelle prove automatiche, esistono solo gli archivi in memoria.
export const pool = globalThis.navigator?.storage?.getDirectory ? await openPool() : null;

export const existsSync = (path) => pool.getFileNames().includes(path);

export class DatabaseSync {
  #db;

  constructor(path) {
    this.#db = path === ':memory:' ? new sqlite3.oo1.DB(path) : new pool.OpfsSAHPoolDb(path);
    this.#db.exec('PRAGMA foreign_keys = ON'); // Come node:sqlite.
  }

  get isTransaction() { return !sqlite3.capi.sqlite3_get_autocommit(this.#db.pointer); }

  exec(sql) { this.#db.exec(sql); }

  close() { this.#db.close(); }

  prepare(sql) {
    const rows = (args, limit) => {
      const statement = this.#db.prepare(sql);
      try {
        const [first] = args;
        if (first !== null && typeof first === 'object') statement.bind(Object.fromEntries(Object.entries(first).map(([key, value]) => [`:${key}`, value])));
        else if (args.length) statement.bind(args);
        const found = [];
        while (found.length < limit && statement.step()) found.push(statement.get({}));
        return found;
      } finally {
        statement.finalize();
      }
    };
    return {
      all: (...args) => rows(args, Infinity),
      get: (...args) => rows(args, 1)[0],
      run: (...args) => {
        rows(args, Infinity);
        return { changes: this.#db.changes(), lastInsertRowid: Number(sqlite3.capi.sqlite3_last_insert_rowid(this.#db.pointer)) };
      },
    };
  }
}
