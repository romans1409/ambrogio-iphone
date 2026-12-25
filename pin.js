import { hash, matches } from './secret.js';

const ATTEMPTS = 5;
const WAIT_MS = 30_000;

// 32 caratteri, senza quelli che scritti a mano si confondono: 0 e O, 1 e I.
const CODE_LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export async function hashPin(pin) {
  if (!/^\d{4,8}$/.test(pin)) throw new Error('Il PIN deve avere da 4 a 8 cifre.');
  return hash(pin);
}

/** Spazi, trattini e minuscole non contano. */
export const plainCode = (text) => String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Codice casuale da ricopiare, a gruppi di quattro. */
export const randomCode = (length) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => CODE_LETTERS[byte % CODE_LETTERS.length]).join('').match(/.{4}/g).join('-');

/** Codice di recupero nuovo: `code` si mostra una volta sola, `stored` è ciò che resta salvato. */
export async function newRecoveryCode() {
  const code = randomCode(16);
  return { code, stored: await hash(plainCode(code)) };
}

/** Controllo del PIN o del codice: dopo 5 errori di fila bisogna aspettare 30 secondi. */
export function pinChecker(now = Date.now, wrong = 'PIN sbagliato.') {
  let failures = 0;
  let blockedUntil = 0;
  return async (pin, stored) => {
    const seconds = Math.ceil((blockedUntil - now()) / 1000);
    if (seconds > 0) throw new Error(`Troppi tentativi. Riprova tra ${seconds} secondi.`);
    // Il tentativo conta prima del controllo: più richieste insieme non devono aggirare il limite.
    if (++failures >= ATTEMPTS) {
      failures = 0;
      blockedUntil = now() + WAIT_MS;
    }
    if (!await matches(pin, stored)) throw new Error(wrong);
    failures = 0;
    blockedUntil = 0;
  };
}

/** Blocco dell'app con PIN e codice di recupero. `archive` restituisce l'archivio aperto: dopo un ripristino è un altro. */
export function createLock(archive) {
  const checkPin = pinChecker();
  const checkCode = pinChecker(Date.now, 'Codice sbagliato.');
  let locked = false;
  /** Entrati con il codice di recupero: per cambiare il PIN non serve quello dimenticato. */
  let recovered = false;
  /** PIN scelto ma non ancora attivo, finché l'utente non dimostra di avere il codice: { pin, recovery, ending }. */
  let newPin = null;

  const stored = (key) => archive().getSetting(key);
  async function checkCurrentPin(pin) {
    if (stored('pin') && !recovered) await checkPin(pin, stored('pin'));
  }

  const lock = {
    isLocked: () => locked,
    /** Chiude l'app a chiave, se c'è un PIN: all'avvio e, su iPhone, dopo un po' che si sta altrove. */
    lock: () => {
      locked = Boolean(stored('pin'));
      recovered = false;
      newPin = null;
    },
    state: () => ({ hasPin: Boolean(stored('pin')), needsPin: Boolean(stored('pin')) && !recovered }),
    clear: () => {
      archive().removeSetting('pin');
      archive().removeSetting('recovery');
      recovered = false;
    },
    unlock: async (pin) => {
      if (!locked) return;
      await checkPin(pin, stored('pin'));
      locked = false;
    },
    recover: async (code) => {
      if (!stored('recovery')) throw new Error('Per questo PIN non esiste un codice di recupero.');
      await checkCode(plainCode(code), stored('recovery'));
      locked = false;
      recovered = true;
    },
    preparePin: async ({ current, next }) => {
      await checkCurrentPin(current);
      const { code, stored: recovery } = await newRecoveryCode();
      newPin = { pin: await hashPin(next), recovery, ending: code.slice(-4) };
      return code;
    },
    confirmPin: (ending) => {
      if (!newPin) throw new Error('Ricomincia: scegli di nuovo il PIN.');
      if (plainCode(ending) !== newPin.ending) throw new Error('Non coincidono: guarda gli ultimi 4 caratteri del codice che hai salvato.');
      archive().setSetting('pin', newPin.pin);
      archive().setSetting('recovery', newPin.recovery);
      newPin = null;
      recovered = false;
    },
    removePin: async (current) => {
      await checkCurrentPin(current);
      lock.clear();
    },
  };
  return lock;
}
