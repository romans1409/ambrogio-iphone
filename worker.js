// L'archivio vive qui: il browser permette di scrivere su file in modo sincrono solo fuori dalla pagina.
import { openDb } from './db.js';
import { pool } from './sqlite.js';

const FILE = '/finanze.db';
const COPY = '/copia.db';
const db = openDb(FILE);
const count = (archive) => archive.history().length;

// Da quando esiste l'archivio e quante volte è stato riaperto: dice se l'iPhone lo conserva davvero.
const opens = Number(db.getSetting('aperture') ?? 0) + 1;
db.setSetting('aperture', String(opens));
if (opens === 1) db.setSetting('nato', new Date().toISOString());

const actions = {
  info: () => ({ opens, born: db.getSetting('nato'), movements: count(db), healthy: db.check() }),
  add: () => db.add({ date: new Date().toISOString().slice(0, 10), categoryId: 4, cents: 1234, note: 'Movimento finto' }),
  export: () => pool.exportFile(FILE),
  /** Apre la copia tornata da Dropbox come farebbe un altro dispositivo e conta i movimenti. */
  openCopy: (bytes) => {
    pool.importDb(COPY, bytes);
    const copy = openDb(COPY);
    try {
      return { movements: count(copy), healthy: copy.check() };
    } finally {
      copy.close();
      pool.unlink(COPY);
    }
  },
};

onmessage = ({ data: { id, name, args } }) => {
  try {
    postMessage({ id, result: actions[name](...args) });
  } catch (error) {
    postMessage({ id, error: error.message });
  }
};
postMessage({ ready: true });
