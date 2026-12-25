// Dropbox e cifratura. La chiave dell'app Dropbox è pubblica per natura: da sola non dà accesso a niente.
export const APP_KEY = '6lgp8umr02r5vsr';

const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
const urlSafe = (bytes) => base64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const random = (length) => crypto.getRandomValues(new Uint8Array(length));

/* ---------- Cifratura ---------- */

// shortcut: chiave e accesso a Dropbox in localStorage, va bene per dati finti; prima dei dati veri vanno protetti con il PIN.
async function key() {
  if (!localStorage.chiave) localStorage.chiave = base64(random(32));
  const raw = Uint8Array.from(atob(localStorage.chiave), (letter) => letter.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encrypt(bytes) {
  const iv = random(12);
  const secret = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), bytes);
  return new Uint8Array(await new Blob([iv, secret]).arrayBuffer());
}

export const decrypt = async (bytes) =>
  new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, await key(), bytes.subarray(12)));

/* ---------- Accesso ---------- */

export const isConnected = () => Boolean(localStorage.dropbox);
export const disconnect = () => localStorage.removeItem('dropbox');

/** Pagina di Dropbox che mostra il codice da incollare. Il segreto resta qui, anche se nel frattempo l'app si ricarica. */
export async function loginLink() {
  localStorage.verifica ??= urlSafe(random(48));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(localStorage.verifica));
  return `https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({
    client_id: APP_KEY, response_type: 'code', token_access_type: 'offline', code_challenge_method: 'S256', code_challenge: urlSafe(new Uint8Array(digest)),
  })}`;
}

async function token(fields) {
  const response = await fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST', body: new URLSearchParams({ client_id: APP_KEY, ...fields }) });
  const data = await response.json();
  if (!response.ok) throw new Error(`Dropbox non accetta l'accesso: ${data.error_description ?? data.error}`);
  return data;
}

export async function login(code) {
  const data = await token({ grant_type: 'authorization_code', code: code.trim(), code_verifier: localStorage.verifica });
  localStorage.dropbox = data.refresh_token;
  localStorage.removeItem('verifica');
}

/** Permesso breve, chiesto ogni volta con quello lungo: così si vede se l'accesso dura nei giorni. */
export const access = async () => (await token({ grant_type: 'refresh_token', refresh_token: localStorage.dropbox })).access_token;

/* ---------- File ---------- */

const call = (action, accessToken, options, body) => fetch(`https://content.dropboxapi.com/2/files/${action}`, {
  method: 'POST', body, headers: { Authorization: `Bearer ${accessToken}`, 'Dropbox-API-Arg': JSON.stringify(options), ...(body && { 'Content-Type': 'application/octet-stream' }) },
});

/** Con `rev` scrive solo se il file è ancora quella versione; altrimenti restituisce null. Senza `rev` scrive sempre. */
export async function upload(accessToken, path, bytes, rev) {
  const mode = rev ? { '.tag': 'update', update: rev } : 'overwrite';
  const response = await call('upload', accessToken, { path, mode, autorename: false, mute: true }, bytes);
  const text = await response.text();
  if (response.status === 409 && text.includes('conflict')) return null;
  if (!response.ok) throw new Error(`Invio non riuscito: ${text}`);
  return JSON.parse(text).rev;
}

export async function download(accessToken, path) {
  const response = await call('download', accessToken, { path });
  if (!response.ok) throw new Error(`Scaricamento non riuscito: ${await response.text()}`);
  return new Uint8Array(await response.arrayBuffer());
}
