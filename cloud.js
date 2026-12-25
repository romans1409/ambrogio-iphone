// Il file condiviso su Dropbox. Funziona uguale su computer e iPhone; qui passano solo dati già cifrati da sync.js.
// La chiave dell'app Dropbox è pubblica per natura: da sola non dà accesso a niente.
const APP_KEY = '6lgp8umr02r5vsr';
const FILE = '/ambrogio.dati';
const WAIT_MS = 60_000;

const urlSafe = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

/** `kind`: "rete" se basta riprovare più tardi, "accesso" se bisogna rientrare in Dropbox. */
const fault = (message, kind) => Object.assign(new Error(message), { kind });

/** Con `known` si ferma prima di scaricare il contenuto, se il file è ancora quella versione. */
async function send(url, options, known) {
  let response;
  let rev;
  let text = '';
  let bytes;
  try {
    response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(WAIT_MS), ...options });
    rev = JSON.parse(response.headers.get('Dropbox-API-Result') ?? '{}').rev;
    if (known && rev === known) {
      await response.body?.cancel();
      return { rev };
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw fault('Non riesco a raggiungere Dropbox: controlla la connessione.', 'rete');
  }
  if (response.ok) return { rev, bytes, json: () => JSON.parse(new TextDecoder().decode(bytes)) };
  text = new TextDecoder().decode(bytes);
  if (response.status === 429 || response.status >= 500 && response.status !== 507) throw fault('Dropbox è occupato: riprovo più tardi.', 'rete');
  if (response.status === 401 || text.includes('invalid_grant')) throw fault('Dropbox non accetta più l\'accesso, oppure il codice è scaduto.', 'accesso');
  if (text.includes('insufficient_space')) throw fault('Il tuo Dropbox è pieno: libera un po\' di spazio.');
  if (response.status === 409 && text.includes('conflict')) return { conflict: true };
  if (response.status === 409 && text.includes('not_found')) return { missing: true };
  throw fault(`Dropbox ha risposto con un errore: ${text.slice(0, 200)}`);
}

export const newVerifier = () => urlSafe(crypto.getRandomValues(new Uint8Array(48)));

/** Pagina di Dropbox che mostra il codice da incollare nell'app. */
export async function loginLink(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return `https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({
    client_id: APP_KEY, response_type: 'code', token_access_type: 'offline', code_challenge_method: 'S256', code_challenge: urlSafe(new Uint8Array(digest)),
  })}`;
}

const token = async (fields) => (await send('https://api.dropboxapi.com/oauth2/token', { body: new URLSearchParams({ client_id: APP_KEY, ...fields }) })).json();

/** Scambia il codice con un accesso che dura finché l'utente non lo toglie. */
export const login = async (code, verifier) =>
  (await token({ grant_type: 'authorization_code', code, code_verifier: verifier })).refresh_token;

/** Il posto condiviso, con le regole scritte in sync.js. */
export function dropbox(refreshToken) {
  let pass = null;
  async function call(address, headers, body, known) {
    if (!pass || pass.until < Date.now()) {
      const { access_token: value, expires_in: seconds } = await token({ grant_type: 'refresh_token', refresh_token: refreshToken });
      pass = { value, until: Date.now() + (seconds - 300) * 1000 };
    }
    try {
      return await send(`https://${address}`, { body, headers: { Authorization: `Bearer ${pass.value}`, ...headers } }, known);
    } catch (error) {
      if (error.kind === 'accesso') pass = null; // Potrebbe essere scaduto solo questo permesso breve: al prossimo giro se ne chiede uno nuovo.
      throw error;
    }
  }
  return {
    async download(rev) {
      const found = await call('content.dropboxapi.com/2/files/download', { 'Dropbox-API-Arg': JSON.stringify({ path: FILE }) }, undefined, rev);
      return found.missing ? null : { rev: found.rev, bytes: found.bytes };
    },
    async upload(bytes, rev) {
      const mode = rev ? { '.tag': 'update', update: rev } : 'add';
      const sent = await call('content.dropboxapi.com/2/files/upload', {
        'Dropbox-API-Arg': JSON.stringify({ path: FILE, mode, autorename: false, mute: true }), 'Content-Type': 'application/octet-stream',
      }, bytes);
      return sent.conflict ? null : sent.json().rev;
    },
    erase: () => call('api.dropboxapi.com/2/files/delete_v2', { 'Content-Type': 'application/json' }, JSON.stringify({ path: FILE })),
  };
}
