// Scambia l'archivio tra i dispositivi attraverso un unico file cifrato. Funziona uguale su computer e iPhone.
// `remote` è il posto dove sta il file:
//   download(rev): null se il file non c'è, { rev } se è ancora quella versione, altrimenti { rev, bytes };
//   upload(bytes, rev): scrive solo se il file è ancora alla versione `rev`, o solo se manca quando `rev` è null.
//     Restituisce la versione nuova, oppure null se nel frattempo qualcun altro ha scritto.
import { plainCode } from './pin.js';

const IV_BYTES = 12;
const ATTEMPTS = 5;

/** Chiave ricavata dal codice di collegamento. I 20 caratteri casuali valgono 100 bit: non si indovinano. */
export async function keyFrom(code) {
  const text = plainCode(code);
  if (text.length !== 20) throw new Error('Il codice di collegamento ha 20 caratteri.');
  const encode = (value) => new TextEncoder().encode(value);
  const base = await crypto.subtle.importKey('raw', encode(text), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encode('Ambrogio'), iterations: 200_000 }, base, 256));
}
const aesKey = (key) => crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
const through = (bytes, transform) => new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer();

export async function pack(data, key) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const small = await through(JSON.stringify(data), new CompressionStream('gzip'));
  const secret = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(key), small);
  return new Uint8Array(await new Blob([iv, secret]).arrayBuffer());
}

export async function unpack(bytes, key) {
  let small;
  try {
    small = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, IV_BYTES) }, await aesKey(key), bytes.subarray(IV_BYTES));
  } catch {
    throw new Error('I dati condivisi non si aprono: la chiave è di un altro archivio, oppure il file è rovinato.');
  }
  return JSON.parse(new TextDecoder().decode(await through(small, new DecompressionStream('gzip'))));
}

/**
 * Prende le modifiche degli altri dispositivi, ci rifà sopra le proprie e invia il risultato.
 * Se si interrompe in qualunque punto non perde e non ripete niente: basta rilanciarla.
 * `replace` serve solo la prima volta, se qui ci sono già dati e vanno sostituiti con quelli condivisi.
 * Restituisce true se qui è cambiato qualcosa.
 */
export async function synchronize({ sync }, remote, key, { replace = false } = {}) {
  let changed = false;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const { rev } = sync.state();
    const found = await remote.download(rev);
    // Da rileggere: mentre si scaricava l'utente può aver modificato o ripristinato i dati.
    const { restored, empty } = sync.state();
    if (found && found.rev !== rev) {
      const data = await unpack(found.bytes, key);
      if (restored) sync.keepMine(data);
      else {
        if (!rev && !empty && !replace) throw new Error('Qui ci sono già dei dati: collegando questo dispositivo verrebbero sostituiti.');
        sync.load(data, found.rev);
        changed = true;
      }
    }
    if (found && !restored && !sync.state().pending) return changed;
    const { last, data } = sync.dump();
    const sent = await remote.upload(await pack(data, key), found?.rev ?? null);
    if (sent) {
      sync.done(last, sent);
      return changed;
    }
  }
  throw new Error('Un altro dispositivo sta inviando modifiche proprio adesso: riprova tra poco.');
}
