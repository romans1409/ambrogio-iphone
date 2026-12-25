// L'archivio vive qui: il browser permette di scrivere su file in modo sincrono solo fuori dalla pagina.
import { DATA_API, openDb } from './db.js';
import { createLock } from './pin.js';

const db = openDb('/finanze.db');
const lock = createLock(() => db);
lock.lock();

const { isLocked, unlock, recover, preparePin, confirmPin, removePin } = lock;
const whenLocked = { isLocked, unlock, recover, lock: lock.lock };
const actions = { ...Object.fromEntries(DATA_API.map((name) => [name, db[name]])), preparePin, confirmPin, removePin, settings: lock.state };

onmessage = async ({ data: { id, name, args } }) => {
  try {
    // Il blocco sta qui e non nella pagina: finché il PIN non è giusto, nessun dato esce dall'archivio.
    if (!Object.hasOwn(whenLocked, name) && lock.isLocked()) throw new Error('App bloccata: inserisci il PIN.');
    postMessage({ id, result: await (whenLocked[name] ?? actions[name])(...args) });
  } catch (error) {
    postMessage({ id, error: error.message });
  }
};
postMessage({ ready: true });
