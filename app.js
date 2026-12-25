import { APP_KEY, access, decrypt, disconnect, download, encrypt, isConnected, login, loginLink, upload } from './cloud.js';

const FILE = '/prova.ambrogio';
const $ = (id) => document.getElementById(id);

/* ---------- Archivio ---------- */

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
async function archive(name, ...args) {
  await ready;
  return new Promise((resolve, reject) => {
    waiting.set(calls += 1, { resolve, reject });
    worker.postMessage({ id: calls, name, args });
  });
}

/* ---------- Risultati ---------- */

const results = new Map();
/** `ok` vale true, false, oppure null se manca ancora un passo dell'utente. */
function show(name, ok, text) {
  results.set(name, [ok, text]);
  $('results').replaceChildren(...[...results].map(([title, [state, detail]]) => {
    const item = document.createElement('li');
    item.className = state === null ? 'todo' : state ? 'ok' : 'bad';
    item.textContent = `${state === null ? 'Da fare' : state ? 'Riuscito' : 'Non riuscito'} · ${title}: ${detail}`;
    return item;
  }));
}

function showInstalled() {
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  show('Installazione', installed || null, installed ? 'aperta dalla schermata Home' : 'aggiungila alla schermata Home e aprila da lì');
}

async function showArchive() {
  const { opens, born, movements, healthy } = await archive('info');
  const kept = await navigator.storage.persist?.();
  $('archive').textContent = `Movimenti finti: ${movements}. Archivio nato il ${new Date(born).toLocaleString('it-IT')}, aperto ${opens} volte.`;
  show('Archivio', healthy, healthy ? `integro, conservazione ${kept ? 'garantita' : 'non garantita'} dal sistema` : 'danneggiato');
  show('Riapertura', (opens > 1 && movements > 0) || null, opens > 1 && movements > 0 ? `movimenti ritrovati: ${movements}` : 'aggiungi un movimento, chiudi l\'app e riaprila');
}

async function showOffline() {
  await navigator.serviceWorker.register('sw.js', { type: 'module', updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  if (!navigator.onLine) localStorage.senzaRete = new Date().toLocaleString('it-IT');
  show('Senza rete', localStorage.senzaRete ? true : null, localStorage.senzaRete ? `aperta il ${localStorage.senzaRete}` : 'pronta: chiudi l\'app, attiva la modalità aereo e riaprila');
}

/* ---------- Dropbox ---------- */

async function showDropbox() {
  $('nokey').hidden = Boolean(APP_KEY);
  $('login').hidden = !APP_KEY || isConnected();
  $('connected').hidden = !APP_KEY || !isConnected();
  if (APP_KEY && !isConnected()) $('link').href = await loginLink();
  if (!results.has('Dropbox')) show('Dropbox', null, isConnected() ? 'premi "Prova Dropbox"' : 'da collegare');
}

/** Due dispositivi in uno: invia, rilegge come farebbe il PC, poi tenta di scrivere partendo da una versione vecchia. */
async function testDropbox() {
  const { movements } = await archive('info');
  const bytes = await archive('export');
  const accessToken = await access();
  const first = await upload(accessToken, FILE, await encrypt(bytes));
  const copy = await archive('openCopy', await decrypt(await download(accessToken, FILE)));
  if (!copy.healthy || copy.movements !== movements) throw new Error('La copia tornata da Dropbox è diversa.');
  const second = await upload(accessToken, FILE, await encrypt(bytes), first);
  if (!second) throw new Error('Dropbox ha rifiutato una modifica valida.');
  // Un file identico non sarebbe un conflitto, ma la cifratura cambia ogni volta.
  if (await upload(accessToken, FILE, await encrypt(bytes), first)) throw new Error('Dropbox ha accettato una modifica partita da una versione vecchia.');
  show('Dropbox', true, `movimenti inviati cifrati e riletti: ${movements}; conflitto riconosciuto, il ${new Date().toLocaleString('it-IT')}`);
}

/* ---------- Pagina ---------- */

/** Esegue un'azione e mostra l'errore, con il pulsante spento nel frattempo. */
async function run(button, action) {
  $('error').textContent = '';
  if (button) button.disabled = true;
  try {
    await action();
  } catch (error) {
    $('error').textContent = error.message;
  } finally {
    if (button) button.disabled = false;
  }
}

$('add').onclick = ({ currentTarget }) => run(currentTarget, async () => { await archive('add'); await showArchive(); });
$('test').onclick = ({ currentTarget }) => run(currentTarget, () => testDropbox().catch((error) => {
  show('Dropbox', false, 'vedi il messaggio in fondo');
  throw error;
}));
$('logout').onclick = () => run(null, async () => { disconnect(); results.delete('Dropbox'); await showDropbox(); });
$('login').onsubmit = (event) => {
  event.preventDefault();
  run(event.submitter, async () => {
    await login(new FormData(event.target).get('code'));
    event.target.reset();
    results.delete('Dropbox');
    await showDropbox();
  });
};

showInstalled();
showArchive().then(() => { $('add').disabled = false; $('test').disabled = false; }, (error) => {
  $('archive').textContent = 'Archivio non aperto.';
  show('Archivio', false, error.message);
});
showOffline().catch((error) => show('Senza rete', false, error.message));
showDropbox();
