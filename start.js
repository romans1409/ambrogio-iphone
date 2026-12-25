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

const special = {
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
