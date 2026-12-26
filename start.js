// Avvio su iPhone: dà alle pagine del computer la stessa `window.api`, con l'archivio nel worker.
const worker = new Worker('worker.js', { type: 'module' });
const waiting = new Map();
let calls = 0;
const ready = new Promise((resolve, reject) => {
  worker.onmessage = ({ data }) => {
    if (data.ready) return resolve();
    const { resolve: done, reject: fail } = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error === undefined) done(data.result);
    else fail(new Error(data.error));
  };
  worker.onerror = (event) => reject(new Error(event.message || 'il motore non parte'));
});
const call = (name, ...args) => new Promise((resolve, reject) => {
  waiting.set(calls += 1, { resolve, reject });
  worker.postMessage({ id: calls, name, args });
});

// Il tema sta nella pagina e non nell'archivio: serve anche prima del PIN.
const SCHEMES = { system: 'light dark', light: 'light', dark: 'dark' };
const theme = () => (Object.hasOwn(SCHEMES, localStorage.tema ?? '') ? localStorage.tema : 'system');
const applyTheme = () => { document.documentElement.style.colorScheme = SCHEMES[theme()]; };
applyTheme();

/** Foto in attesa di essere salvata: { id, file, jpeg }. Sta nella pagina, così non si perde se intanto scatta il blocco. */
let pending = null;
const LONG_SIDE = 2000;
/** Rimpicciolisce la foto. Passando da un'immagine si raddrizza da sola e i dati nascosti, come il luogo dello scatto, spariscono. */
async function shrink(blob) {
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  try {
    await image.decode().catch(() => { throw new Error('Questo file non è una foto leggibile.'); });
    const scale = Math.min(1, LONG_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff'; // Un PNG trasparente diventerebbe nero.
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.7));
    canvas.width = 0; // L'iPhone libera tardi la memoria delle immagini.
    if (!jpeg) throw new Error('Non riesco a preparare la foto: chiudi qualche app e riprova.');
    return new Uint8Array(await jpeg.arrayBuffer());
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

const PATIENCE_MS = 15_000;
/** Totale, data e negozio della foto. Se non ci riesce o ci mette troppo restano vuoti: si scrivono a mano. */
async function readText(jpeg) {
  let engine;
  let timer;
  try {
    const [{ OCRClient }, { readPhoto }, { isoDate }, image, ...files] = await Promise.all([import('./tesseract/lib.js'), import('./reader.js'), import('./ui/calc.js'),
      createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' })), ...['tesseract-core.wasm', 'ita.traineddata'].map(async (name) => (await fetch(`tesseract/${name}`)).arrayBuffer())]);
    engine = new OCRClient({ wasmBinary: files[0] });
    const draw = (scale) => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const pen = canvas.getContext('2d', { willReadFrequently: true });
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      const points = pen.getImageData(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      return points;
    };
    return await Promise.race([
      engine.loadModel(files[1]).then(() => readPhoto(engine, draw, isoDate(new Date()))),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Lettura troppo lenta.')), PATIENCE_MS); }),
    ]);
  } catch (error) {
    console.warn(error);
    return { cents: null, date: null, shop: '' };
  } finally {
    clearTimeout(timer);
    engine?.destroy(); // Libera la memoria.
  }
}
const base64 = (bytes) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(',')[1]);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(new Blob([bytes]));
});
async function storeReceipt({ id, keep, ...rest }) {
  if (pending?.id !== id) throw new Error('Questa foto non è più aperta: sceglila di nuovo.');
  await call('storeReceipt', { id, file: pending.file, jpeg: keep ? pending.jpeg : null, ...rest });
  pending = null;
}

const special = {
  readReceipt: async (name, bytes) => {
    const jpeg = await shrink(new Blob([bytes]));
    pending = { id: crypto.randomUUID(), file: `${name}|${bytes.length}`, jpeg };
    return { id: pending.id, found: await readText(jpeg), image: await base64(jpeg) };
  },
  saveReceipt: storeReceipt,
  linkReceipt: ({ id, movementId }) => storeReceipt({ id, keep: true, movementId }),
  photo: async (id) => base64(await call('photo', id)),
  settings: async () => ({ ...await call('settings'), theme: theme(), backup: {} }),
  setTheme: async (name) => { localStorage.tema = name; applyTheme(); },
};
window.api = new Proxy(special, { get: (own, name) => own[name] ?? ((...args) => call(name, ...args)) });

for (const name of ['chiave', 'dropbox', 'verifica', 'senzaRete']) localStorage.removeItem(name); // Lasciati dalla pagina di prova della tappa 1.
navigator.serviceWorker?.register('sw.js', { type: 'module', updateViaCache: 'none' }).catch(console.error);
navigator.storage.persist?.().catch(console.error);

try {
  await ready;
  document.querySelector('#menu').hidden = false;
  await import('./ui/app.js');
} catch (error) {
  document.querySelector('#menu').hidden = true;
  document.querySelector('#page').textContent = `Non riesco ad aprire l'archivio: ${error.message}. Chiudi del tutto Ambrogio e riaprilo.`;
}
