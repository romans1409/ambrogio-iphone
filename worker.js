// L'archivio vive qui: il browser permette di scrivere su file in modo sincrono solo fuori dalla pagina.
import { DATA_API, openDb } from './db.js';
import { cleanPhotos, readPhoto, removePhoto, writePhoto } from './photos.js';
import { createLock } from './pin.js';
import { createShare } from './share.js';

const db = openDb('/finanze.db');
const lock = createLock(() => db);
lock.lock();
// Accesso e codice stanno nell'archivio, accanto ai dati che aprono: da qui non escono, tranne il codice quando l'utente chiede di vederlo.
const share = createShare({ archive: () => db });

await cleanPhotos(db.photos()).catch(console.error);

/** Scrive la foto, se va conservata, e poi i dati. Se i dati falliscono la foto non resta. */
async function storeReceipt({ id, file, jpeg, movements, movementId }) {
  const photo = jpeg ? `${id}.jpg` : null;
  try {
    if (photo) await writePhoto(photo, jpeg);
    if (movementId) db.linkReceipt({ file, photo, movementId });
    else db.addReceipt({ file, photo, movements });
  } catch (error) {
    if (photo) await removePhoto(photo).catch(() => {});
    throw error;
  }
}

const { isLocked, unlock, recover, preparePin, confirmPin, removePin } = lock;
const whenLocked = { isLocked, unlock, recover, lock: lock.lock };
const actions = { ...Object.fromEntries(DATA_API.map((name) => [name, db[name]])), preparePin, confirmPin, removePin,
  settings: () => ({ ...lock.state(), sync: share.state() }),
  storeReceipt,
  photo: (id) => readPhoto(db.movement(id)?.photo ?? ''),
  share: (action, ...args) => {
    if (!Object.hasOwn(share, action)) throw new Error('Azione non valida.');
    return share[action](...args);
  },
};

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
