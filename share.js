// Collegamento tra i dispositivi: accesso a Dropbox, codice che apre i dati condivisi, scambi. Uguale su computer e iPhone.
import { dropbox, login, loginLink, newVerifier } from './cloud.js';
import { plainCode, randomCode } from './pin.js';
import { keyFrom, synchronize, unpack } from './sync.js';

/**
 * `archive` restituisce l'archivio aperto: dopo un ripristino è un altro.
 * `seal` e `open` proteggono accesso e codice con il sistema, dove si può. `beforeReplace` salva una copia dei dati che stanno per essere sostituiti.
 */
export function createShare({ archive, seal = (text) => text, open = (text) => text, beforeReplace = () => {} }) {
  /** Collegamento a metà: niente è salvato finché il primo scambio non riesce. */
  let draft = null;
  let cached = null;
  let running = null;
  let problem = null;

  const setting = (name) => archive().getSetting(`sync.${name}`);
  const save = (sealed) => archive().setSetting('sync.secret', sealed);
  const pack = (token, code) => seal(JSON.stringify({ token, code }));

  async function access() {
    const sealed = setting('secret');
    if (cached?.sealed !== sealed) {
      let secret;
      try { secret = JSON.parse(open(sealed)); } catch { throw new Error('Non riesco più a leggere la chiave salvata: scollega questo dispositivo e collegalo di nuovo.'); }
      cached = { sealed, code: secret.code, key: await keyFrom(secret.code), remote: dropbox(secret.token) };
    }
    return cached;
  }

  /** Una cosa alla volta: chi arriva nel frattempo aspetta il suo turno. */
  let queue = Promise.resolve();
  function exclusive(action) {
    const turn = queue.then(action);
    queue = turn.catch(() => {});
    return turn;
  }

  const connect = (how) => exclusive(async () => {
    const { token, code, key, remote } = draft;
    const db = archive();
    const sealed = pack(token, code); // Subito: se il sistema non può proteggere la chiave, non si invia niente.
    try {
      db.sync.start();
      if (how === 'mine') db.sync.restored();
      await synchronize(db, remote, key, { replace: how === 'theirs' });
    } catch (error) {
      db.sync.stop();
      throw error;
    }
    save(sealed);
    archive().setSetting('sync.last', new Date().toISOString());
    draft = problem = null;
  });

  const summary = (dates) => ({ movements: dates.length, last: dates.reduce((a, b) => (a > b ? a : b), '') });

  return {
    state: () => ({
      connected: Boolean(setting('secret')), last: setting('last') ?? null, problem,
      pending: archive().sync.state().pending, notes: archive().sync.notes(),
    }),

    /** Indirizzo di Dropbox. Il segreto che accompagna il codice resta salvato: su iPhone l'app può ricaricarsi mentre si è altrove. */
    link: () => {
      if (!setting('verifier')) archive().setSetting('sync.verifier', newVerifier());
      return loginLink(setting('verifier'));
    },
    /** Restituisce che cosa fare dopo: "nuovo" se su Dropbox non c'è niente, "codice" se ci sono già dati, "fatto" se si doveva solo rientrare. */
    login: async (text) => {
      const code = String(text).trim();
      if (!code) throw new Error('Incolla il codice di Dropbox.');
      // Un codice vale una volta sola: se dopo l'accesso è caduta la rete, si riparte da lì.
      if (draft?.login !== code) {
        if (!setting('verifier')) throw new Error('Prima apri Dropbox e copia il codice.');
        const token = await login(code, setting('verifier'));
        draft = { login: code, token, remote: dropbox(token) };
        archive().removeSetting('sync.verifier');
      }
      if (setting('secret')) {
        save(pack(draft.token, (await access()).code));
        draft = problem = null;
        return 'fatto';
      }
      draft.found = await draft.remote.download(null);
      return draft.found ? 'codice' : 'nuovo';
    },

    /** Primo dispositivo: il codice si vede ora, e il collegamento parte quando se ne riscrive la fine. */
    begin: () => {
      if (!draft) throw new Error('Ricomincia: collega di nuovo Dropbox.');
      draft.code = randomCode(20);
      return draft.code;
    },
    confirm: async (ending) => {
      if (!draft?.code) throw new Error('Ricomincia: collega di nuovo Dropbox.');
      if (plainCode(ending) !== draft.code.slice(-4)) throw new Error('Non coincidono: guarda gli ultimi 4 caratteri del codice che hai salvato.');
      draft.key = await keyFrom(draft.code);
      await connect('new');
    },

    /** Altri dispositivi: apre i dati condivisi. Se qui ce ne sono già, restituisce i due riassunti e aspetta `join`. */
    unlock: async (text) => {
      if (!draft?.found) throw new Error('Ricomincia: collega di nuovo Dropbox.');
      const key = await keyFrom(text);
      let data;
      try { data = await unpack(draft.found.bytes, key); } catch { throw new Error('Codice sbagliato: controllalo su un dispositivo già collegato, in Impostazioni.'); }
      Object.assign(draft, { key, code: plainCode(text).match(/.{4}/g).join('-') });
      if (archive().sync.state().empty) return connect('theirs').then(() => null);
      return { shared: summary(data.tables.movements.map((m) => m.date)), here: summary(archive().importContext().movements.map((m) => m.date)) };
    },
    join: async (keep) => {
      if (!draft?.key) throw new Error('Ricomincia: collega di nuovo Dropbox.');
      if (!['mine', 'theirs'].includes(keep)) throw new Error('Scegli quali dati tenere.');
      if (keep === 'theirs') beforeReplace();
      await connect(keep);
    },

    /** Scambia le modifiche. Non dà mai errore: il problema resta in `state`. Restituisce true se qui è cambiato qualcosa. */
    run: () => (running ??= exclusive(async () => {
      if (!setting('secret')) return false;
      const { rev } = archive().sync.state();
      try {
        const { remote, key } = await access();
        const changed = await synchronize(archive(), remote, key);
        archive().setSetting('sync.last', new Date().toISOString());
        problem = null;
        return changed;
      } catch (error) {
        problem = { text: error.message, kind: error.kind ?? '' };
        return archive().sync.state().rev !== rev; // I dati possono essere arrivati anche se l'invio è fallito.
      }
    }).finally(() => { running = null; })),

    code: async () => (await access()).code,
    seen: () => archive().sync.clearNotes(),
    /** I dati restano qui. Con `erase` si tolgono da Dropbox. */
    stop: ({ erase }) => exclusive(async () => {
      if (erase) await (await access()).remote.erase();
      archive().sync.stop();
      cached = draft = problem = null;
    }),
  };
}
