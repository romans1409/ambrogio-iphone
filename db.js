import { existsSync } from './sqlite.js';
import { DatabaseSync } from './sqlite.js';
import { avoidWeekend, dayInMonth, nextDate } from './ui/calc.js';

const CATEGORIES = [
  ['Entrate', 'entrata', '💶'],
  ['Affitto e casa', 'spesa', '🏠'],
  ['Bollette', 'spesa', '💡'],
  ['Spesa alimentare', 'spesa', '🛒'],
  ['Trasporti', 'spesa', '🚆'],
  ['Auto o moto', 'spesa', '🚗'],
  ['Telefono e abbonamenti', 'spesa', '📱'],
  ['Shopping', 'spesa', '🛍️'],
  ['Uscite e ristoranti', 'spesa', '🍽️'],
  ['Salute e cura personale', 'spesa', '🩺'],
  ['Sport e hobby', 'spesa', '🏃'],
  ['Studio e lavoro', 'spesa', '📚'],
  ['Viaggi e vacanze', 'spesa', '✈️'],
  ['Regali', 'spesa', '🎁'],
  ['Altro e imprevisti', 'spesa', '📦'],
  ['Risparmi accantonati', 'risparmio', '🐷'],
];

// Una voce per versione dell'archivio: aggiungere in fondo, mai modificare quelle esistenti.
const MIGRATIONS = [
  (db) => {
    db.exec(`
      CREATE TABLE categories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL CHECK (kind IN ('entrata', 'spesa', 'risparmio')),
        icon TEXT NOT NULL
      ) STRICT;
      CREATE TABLE movements (
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        category_id INTEGER NOT NULL REFERENCES categories(id),
        cents INTEGER NOT NULL CHECK (cents <> 0),
        note TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE INDEX movements_date ON movements(date);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `);
    const insert = db.prepare('INSERT INTO categories (name, kind, icon) VALUES (?, ?, ?)');
    for (const row of CATEGORIES) insert.run(...row);
  },
  (db) => {
    db.exec(`
      ALTER TABLE categories ADD COLUMN color TEXT NOT NULL DEFAULT '#0b6e4f';
      ALTER TABLE categories ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE subcategories (
        id INTEGER PRIMARY KEY,
        category_id INTEGER NOT NULL REFERENCES categories(id),
        name TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        UNIQUE (category_id, name)
      ) STRICT;
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL CHECK (type IN ('corrente', 'credito', 'prepagata', 'contanti')),
        opening_cents INTEGER NOT NULL,
        opening_date TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE transfers (
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        from_id INTEGER NOT NULL REFERENCES accounts(id),
        to_id INTEGER NOT NULL REFERENCES accounts(id),
        cents INTEGER NOT NULL CHECK (cents > 0),
        note TEXT NOT NULL DEFAULT '',
        CHECK (from_id <> to_id)
      ) STRICT;
      ALTER TABLE movements ADD COLUMN subcategory_id INTEGER REFERENCES subcategories(id);
      ALTER TABLE movements ADD COLUMN account_id INTEGER REFERENCES accounts(id);
    `);
    const paint = db.prepare('UPDATE categories SET color = ? WHERE id = ?');
    COLORS.forEach((color, i) => paint.run(color, i + 1));
  },
  (db) => {
    db.exec(`
      ALTER TABLE categories ADD COLUMN budget_cents INTEGER;
      CREATE TABLE recurring (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        category_id INTEGER NOT NULL REFERENCES categories(id),
        subcategory_id INTEGER REFERENCES subcategories(id),
        account_id INTEGER REFERENCES accounts(id),
        cents INTEGER NOT NULL CHECK (cents > 0),
        every INTEGER NOT NULL CHECK (every IN (1, 2, 3, 6, 12)),
        day INTEGER NOT NULL,
        next_date TEXT NOT NULL
      ) STRICT;
      CREATE TABLE goals (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        target_cents INTEGER NOT NULL CHECK (target_cents > 0),
        due_date TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      ALTER TABLE movements ADD COLUMN recurring_id INTEGER REFERENCES recurring(id);
      ALTER TABLE movements ADD COLUMN goal_id INTEGER REFERENCES goals(id);
    `);
  },
  (db) => {
    // SQLite non sa allentare un vincolo: la tabella va ricreata con lo stesso nome e gli stessi id,
    // e il controllo dei collegamenti dai movimenti va rimandato alla fine.
    db.exec(`
      PRAGMA defer_foreign_keys = ON;
      CREATE TEMP TABLE old_recurring AS SELECT * FROM recurring;
      DROP TABLE recurring;
      CREATE TABLE recurring (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        category_id INTEGER REFERENCES categories(id),
        subcategory_id INTEGER REFERENCES subcategories(id),
        account_id INTEGER REFERENCES accounts(id),
        to_account_id INTEGER REFERENCES accounts(id),
        cents INTEGER NOT NULL CHECK (cents > 0),
        unit TEXT NOT NULL DEFAULT 'month' CHECK (unit IN ('month', 'week')),
        every INTEGER NOT NULL CHECK (every > 0),
        day INTEGER NOT NULL,
        next_date TEXT NOT NULL,
        end_date TEXT,
        weekend TEXT NOT NULL DEFAULT '' CHECK (weekend IN ('', 'before', 'after')),
        CHECK ((category_id IS NULL) = (to_account_id IS NOT NULL))
      ) STRICT;
      INSERT INTO recurring (id, name, category_id, subcategory_id, account_id, cents, every, day, next_date)
        SELECT id, name, category_id, subcategory_id, account_id, cents, every, day, next_date FROM old_recurring;
      DROP TABLE old_recurring;
    `);
  },
  (db) => {
    db.exec(`
      CREATE TABLE imports (
        id INTEGER PRIMARY KEY,
        file TEXT NOT NULL,
        date TEXT NOT NULL
      ) STRICT;
      ALTER TABLE movements ADD COLUMN import_id INTEGER REFERENCES imports(id);
      -- Abbinamenti già scelti; senza categoria vuol dire "ignora".
      CREATE TABLE import_rules (
        key TEXT PRIMARY KEY,
        category_id INTEGER REFERENCES categories(id)
      ) STRICT;
    `);
  },
  (db) => {
    db.exec(`
      -- Una foto già vista: anche quelle ignorate restano qui, senza movimenti, per non riproporle.
      CREATE TABLE receipts (
        id INTEGER PRIMARY KEY,
        file TEXT NOT NULL,
        photo TEXT
      ) STRICT;
      ALTER TABLE movements ADD COLUMN receipt_id INTEGER REFERENCES receipts(id);
    `);
  },
  (db) => {
    db.exec('ALTER TABLE recurring ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
  },
  (db) => {
    db.exec(`
      -- Modifiche fatte qui e non ancora inviate agli altri dispositivi: funzione, dati e, per le ricorrenti, la scadenza di partenza.
      CREATE TABLE sync_pending (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        args TEXT NOT NULL,
        due TEXT NOT NULL
      ) STRICT;
      -- Modifiche che dopo uno scambio non sono state applicate (kept = 0) o sono state adattate (kept = 1): l'utente deve saperlo.
      CREATE TABLE sync_notes (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        args TEXT NOT NULL,
        kept INTEGER NOT NULL,
        reason TEXT NOT NULL
      ) STRICT;
    `);
  },
];

const COLORS = ['#0aac23', '#257de0', '#d28e05', '#008a17', '#00a888', '#ec4647', '#6a4ce2', '#e24d8b',
  '#f47230', '#00b894', '#338ced', '#9887ef', '#1b64be', '#dc3c3d', '#8a978f', '#ee7fac'];

function migrate(db, path, keepCopy) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version > MIGRATIONS.length) {
    throw new Error("L'archivio è stato creato da una versione più recente dell'app.");
  }
  // Prima di aggiornare un archivio con dati, ne resta una copia accanto all'originale.
  const copy = path.replace(/\.db$/, `-versione-${version}.db`);
  if (keepCopy && version > 0 && version < MIGRATIONS.length && !existsSync(copy)) db.prepare('VACUUM INTO ?').run(copy);
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[v](db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

function checkDate(date) {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  // Il confronto scarta date inesistenti come il 31 febbraio, che Date sposterebbe a marzo.
  if (!parsed || Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error('Data non valida.');
  }
  return date;
}

function checkName(name) {
  const clean = String(name ?? '').trim().slice(0, 40);
  if (!clean) throw new Error('Scrivi un nome.');
  return clean;
}

const SAME_NAME = 'Esiste già una voce con questo nome.';

const checkNote = (note) => String(note ?? '').trim().slice(0, 200);

/** Funzioni dell'archivio che le pagine possono chiamare, su computer e su iPhone. */
export const DATA_API = [
  'categories', 'saveCategory', 'archiveCategory', 'saveSubcategory', 'archiveSubcategory',
  'accounts', 'saveAccount', 'archiveAccount', 'removeAccount', 'transfers', 'addTransfer', 'removeTransfer',
  'saveBudget', 'recurring', 'saveRecurring', 'registerRecurring', 'skipRecurring', 'removeRecurring', 'goals', 'saveGoal', 'archiveGoal',
  'group', 'lastOperation', 'undo',
  'month', 'year', 'savings', 'history', 'recent', 'movement', 'add', 'update', 'remove', 'importContext', 'undoImport',
];

/** Traduce il vincolo UNIQUE in un messaggio comprensibile. */
function unique(action) {
  try {
    return action();
  } catch (error) {
    if (/UNIQUE constraint/.test(error.message)) throw new Error(SAME_NAME);
    throw error;
  }
}

export function openDb(path, { keepCopy = true, now = Date.now } = {}) {
  const db = new DatabaseSync(path);
  try {
    migrate(db, path, keepCopy);
  } catch (error) {
    db.close();
    throw error;
  }

  const select = `
    SELECT m.id, m.date, m.cents, m.note, m.category_id AS categoryId, c.name AS category, c.kind, c.icon, c.color,
      m.subcategory_id AS subcategoryId, s.name AS subcategory, m.account_id AS accountId, a.name AS account,
      m.goal_id AS goalId, g.name AS goal, r.photo
    FROM movements m JOIN categories c ON c.id = m.category_id
    LEFT JOIN subcategories s ON s.id = m.subcategory_id
    LEFT JOIN accounts a ON a.id = m.account_id
    LEFT JOIN goals g ON g.id = m.goal_id
    LEFT JOIN receipts r ON r.id = m.receipt_id`;

  function checkMovement({ date, categoryId, subcategoryId = null, accountId = null, goalId = null, cents, note }) {
    checkDate(date);
    if (!Number.isSafeInteger(cents) || cents === 0) throw new Error('Importo non valido.');
    const category = Number.isSafeInteger(categoryId) && db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId);
    if (!category) throw new Error('Scegli una categoria.');
    if (subcategoryId !== null && !db.prepare('SELECT 1 FROM subcategories WHERE id = ? AND category_id = ?').get(subcategoryId, categoryId)) {
      throw new Error('La sottocategoria non appartiene a questa categoria.');
    }
    // Accantonare un risparmio non sposta soldi da un conto: resta fuori dai saldi.
    const saving = category.kind === 'risparmio';
    return [date, categoryId, subcategoryId, saving ? null : accountId, saving ? goalId : null, cents, checkNote(note)];
  }

  function exists(table, id, message) {
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw new Error(message);
  }

  const insertMovement = (movement) => db.prepare(`INSERT INTO movements
    (id, date, category_id, subcategory_id, account_id, goal_id, cents, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(newId(), ...checkMovement(movement));

  function updateMovement(id, movement) {
    const { changes } = db.prepare(`UPDATE movements
      SET date = ?, category_id = ?, subcategory_id = ?, account_id = ?, goal_id = ?, cents = ?, note = ? WHERE id = ?`)
      .run(...checkMovement(movement), id);
    if (!changes) throw new Error('Movimento non trovato.');
  }

  const recurringById = (id) => {
    const item = db.prepare('SELECT * FROM recurring WHERE id = ?').get(id);
    if (!item) throw new Error('Voce ricorrente non trovata.');
    return item;
  };
  const advance = (item) =>
    db.prepare('UPDATE recurring SET next_date = ? WHERE id = ?').run(nextDate(item, item.next_date), item.id);

  function insertTransfer({ date, fromId, toId, cents, note }) {
    if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error('Importo non valido.');
    if (fromId === toId) throw new Error('Scegli due conti diversi.');
    db.prepare('INSERT INTO transfers (id, date, from_id, to_id, cents, note) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId(), checkDate(date), fromId, toId, cents, checkNote(note));
  }

  /** Più scritture insieme: o tutte o nessuna. Dentro un'altra transazione ne fa parte. */
  function transaction(action) {
    if (db.isTransaction) return action();
    db.exec('BEGIN');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /* ---------- Annulla ---------- */

  // Tutti i dati dell'utente. Le impostazioni restano fuori: PIN, tema e cartelle non si annullano.
  const UNDO_TABLES = ['categories', 'subcategories', 'accounts', 'recurring', 'goals', 'imports', 'import_rules', 'receipts', 'movements', 'transfers'];
  let operations = 0;
  /** Numero dell'ultima operazione che si può annullare, oppure null. A sincronizzazione attiva è anche il suo codice in sync_pending. */
  let lastOperation = null;

  /** Prima dell'operazione tiene una copia delle tabelle. Se fallisce non cambia niente, nemmeno la copia precedente. */
  function undoable(name, args, action) {
    if (db.isTransaction) return action(); // Fa parte di un'operazione più grande.
    const operation = newOperation();
    const result = transaction(() => {
      for (const table of UNDO_TABLES) db.exec(`DROP TABLE IF EXISTS temp.undo_${table}; CREATE TEMP TABLE undo_${table} AS SELECT * FROM ${table}`);
      const due = dueDates(name, args);
      const done = action();
      if (nextId !== null) db.prepare('INSERT INTO sync_pending VALUES (?, ?, ?, ?)').run(operation, name, JSON.stringify(args), due);
      return done;
    });
    lastOperation = operations = operation;
    return result;
  }

  /* ---------- Sincronizzazione ---------- */

  // Ogni dispositivo tiene l'elenco delle modifiche non ancora inviate (sync_pending). Quando arriva un archivio più recente
  // lo prende e ci rifà sopra le sue modifiche, nello stesso ordine. Lo scambio dei file è in sync.js.
  // Le voci nuove hanno un codice nato dall'ora e non un numero progressivo: due dispositivi non danno lo stesso codice a voci diverse.

  /** Codice della prossima voce nuova, oppure null se la sincronizzazione è spenta: allora sceglie SQLite. */
  let nextId = null;
  const newId = () => (nextId === null ? null : nextId++);

  const syncSetting = (key) => archive.getSetting(`sync.${key}`);
  const applied = () => JSON.parse(syncSetting('applied') ?? '{}');
  const lastPending = () => db.prepare('SELECT max(id) AS id FROM sync_pending').get().id;

  /** Sempre maggiore dei precedenti, anche se l'orologio torna indietro: l'ordine delle modifiche dipende da qui. */
  function newOperation() {
    const device = syncSetting('device');
    if (!device) {
      nextId = null;
      return operations + 1;
    }
    nextId = Math.max(now() * 1000 + Math.floor(Math.random() * 1000), (nextId ?? 0) + 1, (lastPending() ?? 0) + 1, (applied()[device] ?? 0) + 1);
    return nextId;
  }

  /** Scadenze delle voci ricorrenti che l'operazione registra, salta o modifica: se altrove sono già avanzate, rifarla le ripeterebbe. */
  function dueDates(name, [first, second]) {
    const ids = name === 'registerRecurring' || (name === 'saveRecurring' && first.id) ? [first.id] : name === 'skipRecurring' ? [first]
      : name === 'group' && ['registerRecurring', 'skipRecurring'].includes(first) ? second : [];
    return ids.map((id) => db.prepare('SELECT next_date AS next FROM recurring WHERE id = ?').get(id)?.next).join();
  }

  /** Rifà una modifica sui dati arrivati. Restituisce ciò che l'utente deve sapere, oppure null. */
  function replay({ id, name, args: text, due }) {
    const lost = new Set();
    // Come eliminando un conto o un obiettivo da questo dispositivo: il movimento resta, senza.
    const args = JSON.parse(text, (key, value) => {
      const table = { accountId: 'accounts', goalId: 'goals' }[key];
      if (!table || value === null || db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(value)) return value;
      lost.add(key === 'accountId' ? 'Il conto non esiste più: la voce è rimasta senza conto.' : 'L\'obiettivo non esiste più: la voce è rimasta senza obiettivo.');
      return null;
    });
    const [first] = args;
    const wanted = first?.name;
    for (let copy = 1; ; copy += 1) {
      nextId = id;
      db.exec('SAVEPOINT replay');
      try {
        if (dueDates(name, args) !== due) throw new Error('Questa voce ricorrente è già stata registrata, saltata o eliminata sull\'altro dispositivo.');
        archive[name](...args);
        db.exec('RELEASE replay');
        return lost.size ? { kept: 1, reason: [...lost].join(' ') } : null;
      } catch (error) {
        db.exec('ROLLBACK TO replay; RELEASE replay');
        // Lo stesso nome dato a due voci diverse: restano entrambe.
        if (wanted && copy < 9 && error.message === SAME_NAME) {
          first.name = `${checkName(wanted).slice(0, 36)} (${copy + 1})`;
          lost.clear();
          lost.add(`Il nome "${wanted}" esiste già: questa voce ora si chiama "${first.name}".`);
          continue;
        }
        return { kept: 0, reason: /FOREIGN KEY constraint/.test(error.message) ? 'Usa una voce eliminata sull\'altro dispositivo.'
          : / non trovat[oa]\.$/.test(error.message) ? 'Questa voce è stata eliminata sull\'altro dispositivo.' : error.message };
      }
    }
  }

  const sync = {
    /** Da qui in poi le modifiche si annotano. */
    start: () => { if (!syncSetting('device')) archive.setSetting('sync.device', crypto.randomUUID()); },
    state: () => ({
      active: Boolean(syncSetting('device')),
      rev: syncSetting('rev') ?? null,
      /** Dopo un ripristino valgono i dati di qui, non quelli condivisi. */
      restored: syncSetting('restored') === '1',
      pending: db.prepare('SELECT count(*) AS n FROM sync_pending').get().n,
      empty: ['movements', 'accounts', 'recurring', 'goals'].every((table) => !db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()),
    }),
    /** Tutti i dati da condividere, senza impostazioni né PIN. `last` è l'ultima modifica compresa. */
    dump: () => {
      const device = syncSetting('device');
      const last = lastPending() ?? applied()[device] ?? 0;
      lastOperation = null; // Annullare mentre si invia lascerebbe la modifica sugli altri dispositivi e non qui.
      return {
        last,
        data: {
          version: MIGRATIONS.length,
          applied: { ...applied(), [device]: last },
          tables: Object.fromEntries(UNDO_TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()])),
        },
      };
    },
    /** Prende i dati condivisi e ci rifà sopra le modifiche di qui. O tutto o niente. */
    load: ({ version, applied: done, tables }, rev) => {
      // shortcut: un archivio di versione più vecchia entra con i valori predefiniti delle colonne nuove; se un aggiornamento cambierà dati esistenti, andrà convertito qui.
      if (version > MIGRATIONS.length) throw new Error('L\'altro dispositivo ha una versione più recente di Ambrogio: aggiorna l\'app anche qui.');
      transaction(() => {
        // Prima chi dipende dagli altri, poi al contrario: i collegamenti restano sempre controllati.
        for (const table of [...UNDO_TABLES].reverse()) db.exec(`DELETE FROM ${table}`);
        for (const table of UNDO_TABLES) {
          const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name).filter((name) => tables[table][0] && name in tables[table][0]);
          const insert = columns.length && db.prepare(`INSERT INTO ${table} (${columns}) VALUES (${columns.map(() => '?')})`);
          for (const row of tables[table]) insert.run(...columns.map((name) => row[name]));
        }
        // Già comprese nei dati arrivati: succede se l'invio era riuscito ma la conferma no.
        db.prepare('DELETE FROM sync_pending WHERE id <= ?').run(done[syncSetting('device')] ?? 0);
        for (const operation of db.prepare('SELECT * FROM sync_pending ORDER BY id').all()) {
          const note = replay(operation);
          db.prepare('DELETE FROM sync_notes WHERE id = ?').run(operation.id); // Di un tentativo precedente, non arrivato in fondo.
          if (note) db.prepare('INSERT INTO sync_notes VALUES (?, ?, ?, ?, ?)').run(operation.id, operation.name, operation.args, note.kept, note.reason);
        }
        archive.setSetting('sync.applied', JSON.stringify(done));
        archive.setSetting('sync.rev', rev);
      });
      lastOperation = null; // La copia per annullare è di prima dello scambio: toglierebbe le modifiche arrivate.
    },
    /** I dati di qui sostituiranno quelli condivisi; le modifiche altrui già contate restano contate. */
    keepMine: ({ applied: done }) => archive.setSetting('sync.applied', JSON.stringify({ ...applied(), ...done })),
    /** L'invio è riuscito: le modifiche fino a `last` sono condivise. */
    done: (last, rev) => {
      transaction(() => {
        db.prepare('DELETE FROM sync_pending WHERE id <= ?').run(last);
        archive.setSetting('sync.applied', JSON.stringify({ ...applied(), [syncSetting('device')]: last }));
        archive.setSetting('sync.rev', rev);
        archive.removeSetting('sync.restored');
      });
    },
    /** Dopo un ripristino, prima di riaprire l'archivio. */
    restored: () => {
      db.exec('DELETE FROM sync_pending');
      if (syncSetting('device')) archive.setSetting('sync.restored', '1');
    },
    notes: () => db.prepare('SELECT * FROM sync_notes ORDER BY id').all().map((note) => ({ ...note, args: JSON.parse(note.args) })),
    clearNotes: () => { db.exec('DELETE FROM sync_notes'); },
    /** Dispositivo scollegato: i dati restano, le modifiche non si annotano più. */
    stop: () => transaction(() => db.exec("DELETE FROM sync_pending; DELETE FROM sync_notes; DELETE FROM settings WHERE key LIKE 'sync.%'")),
  };

  /* ---------- Azioni su più voci ---------- */

  /** Nome libero per una copia: "Banca (copia)", poi "Banca (copia 2)". */
  function copyName(name, others) {
    const used = new Set(others.map((item) => item.name));
    const copy = (n) => `${name.slice(0, 28)} (copia${n > 1 ? ` ${n}` : ''})`;
    let n = 1;
    while (used.has(copy(n))) n += 1;
    return copy(n);
  }

  /** Cambia solo ciò che è indicato. Spese ed entrate non si mescolano: l'importo cambierebbe significato. */
  function reassign(item, { categoryId = item.categoryId, accountId = item.accountId }) {
    if (categoryId === item.categoryId) return { ...item, accountId };
    if (db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId)?.kind !== item.kind) throw new Error('Scegli una categoria dello stesso tipo.');
    return { ...item, categoryId, subcategoryId: null, accountId };
  }

  const movementById = (id) => {
    const movement = archive.movement(id);
    if (!movement) throw new Error('Movimento non trovato.');
    return movement;
  };

  /** Scrive ogni movimento con la nuova destinazione e salta quelli che ci sono già. */
  function place(ids, { month, date, ...target }, write) {
    let count = 0;
    for (const id of ids) {
      const old = movementById(id);
      const next = reassign(old, target);
      if (old.kind === 'risparmio') next.accountId = null;
      next.date = date ?? (month ? dayInMonth(month, Number(old.date.slice(8))) : old.date);
      if (['date', 'categoryId', 'accountId'].every((key) => next[key] === old[key])) continue;
      write(id, next);
      count += 1;
    }
    if (!count) throw new Error('Questi movimenti sono già lì.');
    return count;
  }

  /** Voce ricorrente che si può registrare o saltare. */
  function dueItem(id) {
    const { name } = recurringById(id);
    const item = archive.recurring().find((r) => r.id === id);
    if (item.finished || item.paused) throw new Error(`"${name}" è conclusa o in pausa: toglila dalla selezione.`);
    return item;
  }

  function accountsById(ids, today) {
    const found = archive.accounts(today).filter((a) => ids.includes(a.id));
    if (found.length !== ids.length) throw new Error('Conto non trovato.');
    return found;
  }

  /** Fissa il saldo di oggi di un conto: la differenza finisce nel saldo iniziale. */
  function setBalance(id, cents, openingDate, today) {
    if (!Number.isSafeInteger(cents)) throw new Error('Saldo non valido.');
    db.prepare('UPDATE accounts SET opening_cents = 0, opening_date = ? WHERE id = ?').run(checkDate(openingDate), id);
    const [{ balance }] = accountsById([id], today);
    db.prepare('UPDATE accounts SET opening_cents = ? WHERE id = ?').run(cents - balance, id);
  }

  /** Il conto `keep` prende tutto ciò che è di `id`. I trasferimenti tra i due non hanno più senso: spariscono. */
  function absorb(keep, id) {
    db.prepare('DELETE FROM transfers WHERE from_id IN (:id, :keep) AND to_id IN (:id, :keep)').run({ id, keep });
    const between = 'account_id IN (:id, :keep) AND to_account_id IN (:id, :keep)';
    db.prepare(`UPDATE movements SET recurring_id = NULL WHERE recurring_id IN (SELECT id FROM recurring WHERE ${between})`).run({ id, keep });
    db.prepare(`DELETE FROM recurring WHERE ${between}`).run({ id, keep });
    for (const [table, column] of [['transfers', 'from_id'], ['transfers', 'to_id'], ['recurring', 'account_id'], ['recurring', 'to_account_id'], ['movements', 'account_id']]) {
      db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(keep, id);
    }
    db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  }

  /** Ogni azione riceve le voci scelte e i suoi dati; può restituire quante ne ha cambiate, se non sono tutte. */
  const GROUP_ACTIONS = {
    copyMovements: (ids, target) => place(ids, target, (_id, movement) => insertMovement(movement)),
    moveMovements: (ids, target) => place(ids, target, updateMovement),
    removeMovements: (ids) => ids.forEach((id) => archive.remove(id)),
    /** Una voce mensile per movimento, dalla prima scadenza dopo oggi. Il movimento resta collegato, così non conta due volte nelle proiezioni. */
    repeatMovements: (ids, { today }) => ids.forEach((id) => {
      const movement = movementById(id);
      const name = (movement.note || movement.subcategory || movement.category).slice(0, 40);
      if (movement.kind === 'risparmio' || movement.cents < 0) throw new Error('Risparmi e rimborsi non possono diventare ricorrenti.');
      if (db.prepare('SELECT recurring_id AS id FROM movements WHERE id = ?').get(id).id) throw new Error(`"${name}" fa già parte di una voce ricorrente.`);
      const rule = { every: 1, day: Number(movement.date.slice(8)) };
      let next = nextDate(rule, movement.date);
      while (next <= today) next = nextDate(rule, next);
      archive.saveRecurring({ ...movement, ...rule, id: undefined, name, nextDate: next });
      db.prepare('UPDATE movements SET recurring_id = last_insert_rowid() WHERE id = ?').run(id);
    }),

    registerRecurring: (ids, { accountId }) => ids.forEach((id) => {
      const { dueDate, cents } = dueItem(id);
      archive.registerRecurring({ id, date: dueDate, cents, accountId });
    }),
    skipRecurring: (ids) => ids.forEach((id) => archive.skipRecurring(dueItem(id).id)),
    changeRecurring: (ids, target) => ids.forEach((id) => {
      if (recurringById(id).to_account_id) throw new Error('I trasferimenti si modificano uno alla volta: toglili dalla selezione.');
      archive.saveRecurring(reassign(archive.recurring().find((r) => r.id === id), target));
    }),
    duplicateRecurring: (ids) => ids.forEach((id) => db.prepare(`
      INSERT INTO recurring (id, name, category_id, subcategory_id, account_id, to_account_id, cents, unit, every, day, next_date, end_date, weekend, paused)
      SELECT ?, substr(name, 1, 32) || ' (copia)', category_id, subcategory_id, account_id, to_account_id, cents, unit, every, day, next_date, end_date, weekend, paused
      FROM recurring WHERE id = ?`).run(newId(), recurringById(id).id)),
    /** Riattivando si riparte dalla prima scadenza da oggi in poi: quelle passate in pausa non vanno registrate. */
    pauseRecurring: (ids, { paused, today }) => ids.forEach((id) => {
      if (!paused) while (recurringById(id).next_date < today) advance(recurringById(id));
      db.prepare('UPDATE recurring SET paused = ? WHERE id = ?').run(Number(paused), recurringById(id).id);
    }),
    removeRecurring: (ids) => ids.forEach((id) => archive.removeRecurring(id)),

    duplicateAccounts: (ids, { today }) => accountsById(ids, today).forEach(({ name, type }) =>
      archive.saveAccount({ name: copyName(name, archive.accounts(today)), type, openingCents: 0, openingDate: today })),
    archiveAccounts: (ids, { archived }) => ids.forEach((id) => archive.archiveAccount(id, archived)),
    removeAccounts: (ids) => ids.forEach((id) => archive.removeAccount(id)),
    /** Il totale di oggi non cambia. Si parte dal saldo iniziale più recente: da lì in poi tutti i conti contavano ogni movimento. */
    mergeAccounts: (ids, { keep, today }) => {
      const found = accountsById(ids, today);
      if (found.length < 2 || !ids.includes(keep)) throw new Error('Scegli almeno due conti.');
      const latest = found.map((a) => a.openingDate).sort().at(-1);
      for (const id of ids) if (id !== keep) absorb(keep, id);
      setBalance(keep, found.reduce((sum, a) => sum + a.balance, 0), latest < today ? latest : today, today);
    },
    /** Stacca un conto nuovo, che oggi vale `cents`, con i movimenti e le ricorrenti delle categorie indicate. */
    splitAccount: (ids, { name, type, cents, categoryIds, today }) => {
      const [old] = accountsById(ids.slice(0, 1), today);
      archive.saveAccount({ name, type, openingCents: 0, openingDate: old.openingDate });
      const { id } = db.prepare('SELECT last_insert_rowid() AS id').get();
      for (const categoryId of categoryIds) {
        for (const table of ['movements', 'recurring']) db.prepare(`UPDATE ${table} SET account_id = ? WHERE account_id = ? AND category_id = ?`).run(id, old.id, categoryId);
      }
      setBalance(id, cents, old.openingDate, today);
      setBalance(old.id, old.balance - cents, old.openingDate, today);
    },
    /** I movimenti restano; nel saldo contano solo quelli aggiunti da ora in poi. */
    resetAccounts: (ids, { balances, today }) => ids.forEach((id) => setBalance(id, balances[id], today, today)),

    archiveGoals: (ids, { archived }) => ids.forEach((id) => archive.archiveGoal(id, archived)),
    duplicateGoals: (ids) => archive.goals().filter((g) => ids.includes(g.id)).forEach(({ name, target, dueDate }) =>
      archive.saveGoal({ name: copyName(name, archive.goals()), target, dueDate })),
    /** L'obiettivo resta e riparte da zero. */
    clearGoals: (ids) => ids.forEach((id) => db.prepare('DELETE FROM movements WHERE goal_id = ?').run(id)),
    /** Senza `savings` gli accantonamenti restano come risparmi senza obiettivo. */
    removeGoals: (ids, { savings }) => {
      if (savings) GROUP_ACTIONS.clearGoals(ids);
      for (const id of ids) {
        db.prepare('UPDATE movements SET goal_id = NULL WHERE goal_id = ?').run(id);
        db.prepare('DELETE FROM goals WHERE id = ?').run(id);
      }
    },
    moveSavings: (ids, { goalId }) => ids.forEach((id) => archive.update(id, { ...movementById(id), goalId })),
  };

  const archive = {
    categories: () => {
      const subs = db.prepare('SELECT id, category_id AS categoryId, name, archived FROM subcategories ORDER BY name COLLATE NOCASE').all();
      return db.prepare('SELECT id, name, kind, icon, color, archived, budget_cents AS budget FROM categories ORDER BY id').all()
        .map((c) => ({ ...c, subs: subs.filter((s) => s.categoryId === c.id) }));
    },
    saveCategory: ({ id, name, kind, icon, color }) => {
      const symbol = String(icon ?? '').trim();
      if (!symbol || symbol.length > 16) throw new Error('Scegli una sola icona.');
      if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Colore non valido.');
      unique(() => {
        // Il tipo non cambia dopo la creazione: falserebbe i totali dei movimenti già registrati.
        if (id) db.prepare('UPDATE categories SET name = ?, icon = ?, color = ? WHERE id = ?').run(checkName(name), symbol, color, id);
        else {
          if (!['spesa', 'entrata'].includes(kind)) throw new Error('Tipo non valido.');
          db.prepare('INSERT INTO categories (id, name, kind, icon, color) VALUES (?, ?, ?, ?, ?)').run(newId(), checkName(name), kind, symbol, color);
        }
      });
    },
    archiveCategory: (id, archived) => {
      const others = db.prepare(`SELECT count(*) AS n FROM categories
        WHERE archived = 0 AND id <> ? AND kind = (SELECT kind FROM categories WHERE id = ?)`).get(id, id).n;
      if (archived && !others) throw new Error('È l\'unica categoria di questo tipo: non si può archiviare.');
      db.prepare('UPDATE categories SET archived = ? WHERE id = ?').run(Number(archived), id);
    },
    saveBudget: ({ id, cents }) => {
      if (cents !== null && (!Number.isSafeInteger(cents) || cents <= 0)) throw new Error('Importo non valido.');
      db.prepare("UPDATE categories SET budget_cents = ? WHERE id = ? AND kind = 'spesa'").run(cents, id);
    },
    saveSubcategory: ({ id, categoryId, name }) => {
      unique(() => (id
        ? db.prepare('UPDATE subcategories SET name = ? WHERE id = ?').run(checkName(name), id)
        : db.prepare('INSERT INTO subcategories (id, category_id, name) VALUES (?, ?, ?)').run(newId(), categoryId, checkName(name))));
    },
    archiveSubcategory: (id, archived) => {
      db.prepare('UPDATE subcategories SET archived = ? WHERE id = ?').run(Number(archived), id);
    },

    /** Conti con il saldo a fine giornata `today`. Conta solo ciò che è successo dal giorno del saldo iniziale. */
    accounts: (today) => db.prepare(`
      SELECT a.id, a.name, a.type, a.opening_cents AS openingCents, a.opening_date AS openingDate, a.archived,
        (SELECT count(*) FROM movements WHERE account_id = a.id) AS movements,
        (SELECT count(*) FROM transfers WHERE a.id IN (from_id, to_id)) AS transfers,
        (SELECT count(*) FROM recurring WHERE to_account_id IS NOT NULL AND a.id IN (account_id, to_account_id)) AS recurringTransfers,
        a.opening_cents
        + coalesce((SELECT sum(CASE c.kind WHEN 'entrata' THEN m.cents ELSE -m.cents END)
            FROM movements m JOIN categories c ON c.id = m.category_id
            WHERE m.account_id = a.id AND m.date BETWEEN a.opening_date AND :today), 0)
        + coalesce((SELECT sum(CASE t.to_id WHEN a.id THEN t.cents ELSE -t.cents END)
            FROM transfers t WHERE a.id IN (t.from_id, t.to_id) AND t.date BETWEEN a.opening_date AND :today), 0) AS balance
      FROM accounts a ORDER BY a.id`).all({ today: checkDate(today) }),
    saveAccount: ({ id, name, type, openingCents, openingDate }) => {
      if (!Number.isSafeInteger(openingCents)) throw new Error('Saldo iniziale non valido.');
      const values = [checkName(name), type, openingCents, checkDate(openingDate)];
      if (id) exists('accounts', id, 'Conto non trovato.');
      unique(() => (id
        ? db.prepare('UPDATE accounts SET name = ?, type = ?, opening_cents = ?, opening_date = ? WHERE id = ?').run(...values, id)
        : db.prepare('INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES (?, ?, ?, ?, ?)').run(newId(), ...values)));
    },
    archiveAccount: (id, archived) => {
      exists('accounts', id, 'Conto non trovato.');
      db.prepare('UPDATE accounts SET archived = ? WHERE id = ?').run(Number(archived), id);
    },
    /** I movimenti restano, senza conto. I trasferimenti, anche ricorrenti, non hanno senso senza uno dei due conti: spariscono. */
    removeAccount: (id) => transaction(() => {
      db.prepare('UPDATE movements SET account_id = NULL WHERE account_id = ?').run(id);
      db.prepare('DELETE FROM transfers WHERE ? IN (from_id, to_id)').run(id);
      const planned = 'to_account_id IS NOT NULL AND ? IN (account_id, to_account_id)';
      db.prepare(`UPDATE movements SET recurring_id = NULL WHERE recurring_id IN (SELECT id FROM recurring WHERE ${planned})`).run(id);
      db.prepare(`DELETE FROM recurring WHERE ${planned}`).run(id);
      db.prepare('UPDATE recurring SET account_id = NULL WHERE account_id = ?').run(id);
      db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
    }),
    transfers: () => db.prepare(`
      SELECT t.id, t.date, t.cents, t.note, f.name AS source, d.name AS target
      FROM transfers t JOIN accounts f ON f.id = t.from_id JOIN accounts d ON d.id = t.to_id
      ORDER BY t.date DESC, t.id DESC`).all(),
    addTransfer: insertTransfer,
    removeTransfer: (id) => { db.prepare('DELETE FROM transfers WHERE id = ?').run(id); },

    /** `nextDate` è la scadenza scelta, `dueDate` quella effettiva dopo lo spostamento dal fine settimana. */
    recurring: () => db.prepare(`
      SELECT r.id, r.name, r.category_id AS categoryId, r.subcategory_id AS subcategoryId, r.account_id AS accountId, r.to_account_id AS toAccountId,
        r.cents, r.unit, r.every, r.day, r.next_date AS nextDate, r.end_date AS endDate, r.weekend, r.paused,
        c.name AS category, coalesce(c.kind, 'trasferimento') AS kind, coalesce(c.icon, '🔁') AS icon, coalesce(c.color, '#8a978f') AS color,
        a.name AS account, b.name AS toAccount
      FROM recurring r LEFT JOIN categories c ON c.id = r.category_id
      LEFT JOIN accounts a ON a.id = r.account_id LEFT JOIN accounts b ON b.id = r.to_account_id
      ORDER BY r.next_date, r.id`).all()
      .map((r) => ({ ...r, dueDate: avoidWeekend(r.nextDate, r.weekend), finished: r.endDate !== null && r.nextDate > r.endDate })),
    saveRecurring: ({ id, name, nextDate: date, day, unit = 'month', every, weekend = '', endDate = null, toAccountId = null, ...movement }) => {
      let target;
      if (toAccountId === null) {
        const [, categoryId, subcategoryId, accountId] = checkMovement({ ...movement, date });
        if (db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId).kind === 'risparmio') throw new Error('Scegli una spesa o un\'entrata.');
        target = [categoryId, subcategoryId, accountId, null];
      } else {
        if (!movement.accountId || movement.accountId === toAccountId) throw new Error('Scegli due conti diversi.');
        target = [null, null, movement.accountId, toAccountId];
      }
      const { cents } = movement;
      if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error('Importo non valido.');
      if (!(unit === 'month' ? [1, 2, 3, 6, 12] : unit === 'week' ? [1, 2] : []).includes(every)) throw new Error('Frequenza non valida.');
      if (!['', 'before', 'after'].includes(weekend)) throw new Error('Scelta sul fine settimana non valida.');
      const old = id ? recurringById(id) : null;
      if (endDate !== null && checkDate(endDate) < checkDate(date) && !old) throw new Error('La data di fine viene prima della prossima scadenza.');
      // Il giorno 31 a febbraio diventa 28: senza una scelta nuova resta il giorno deciso in origine.
      const wanted = [day, old?.next_date === date && old.unit === unit ? old.day : null].find((d) => d && dayInMonth(date.slice(0, 7), d) === date);
      const values = [checkName(name), ...target, cents, unit, every, wanted ?? Number(checkDate(date).slice(8)), date, endDate, weekend];
      if (id) {
        db.prepare(`UPDATE recurring SET name = ?, category_id = ?, subcategory_id = ?, account_id = ?, to_account_id = ?, cents = ?, unit = ?, every = ?,
          day = ?, next_date = ?, end_date = ?, weekend = ? WHERE id = ?`).run(...values, id);
      } else {
        db.prepare(`INSERT INTO recurring (id, name, category_id, subcategory_id, account_id, to_account_id, cents, unit, every, day, next_date, end_date, weekend)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(newId(), ...values);
      }
    },
    /** Crea il movimento, o il trasferimento, e passa alla scadenza successiva. `accountId` serve solo se la voce non ha un conto. */
    registerRecurring: ({ id, date, cents, accountId }) => transaction(() => {
      const item = recurringById(id);
      if (item.to_account_id) insertTransfer({ date, cents, note: item.name, fromId: item.account_id, toId: item.to_account_id });
      else {
        const { lastInsertRowid } = insertMovement({
          date, cents, note: item.name, categoryId: item.category_id, subcategoryId: item.subcategory_id, accountId: item.account_id ?? accountId,
        });
        db.prepare('UPDATE movements SET recurring_id = ? WHERE id = ?').run(id, lastInsertRowid);
      }
      advance(item);
    }),
    skipRecurring: (id) => { advance(recurringById(id)); },
    removeRecurring: (id) => transaction(() => {
      db.prepare('UPDATE movements SET recurring_id = NULL WHERE recurring_id = ?').run(id);
      db.prepare('DELETE FROM recurring WHERE id = ?').run(id);
    }),

    goals: () => db.prepare(`
      SELECT id, name, target_cents AS target, due_date AS dueDate, archived,
        coalesce((SELECT sum(cents) FROM movements WHERE goal_id = goals.id), 0) AS saved
      FROM goals ORDER BY due_date, id`).all(),
    saveGoal: ({ id, name, target, dueDate }) => {
      if (!Number.isSafeInteger(target) || target <= 0) throw new Error('Importo non valido.');
      const values = [checkName(name), target, checkDate(dueDate)];
      if (id) exists('goals', id, 'Obiettivo non trovato.');
      unique(() => (id
        ? db.prepare('UPDATE goals SET name = ?, target_cents = ?, due_date = ? WHERE id = ?').run(...values, id)
        : db.prepare('INSERT INTO goals (id, name, target_cents, due_date) VALUES (?, ?, ?, ?)').run(newId(), ...values)));
    },
    archiveGoal: (id, archived) => {
      exists('goals', id, 'Obiettivo non trovato.');
      db.prepare('UPDATE goals SET archived = ? WHERE id = ?').run(Number(archived), id);
    },

    month: (month) =>
      db.prepare(`${select} WHERE m.date BETWEEN ? AND ? ORDER BY m.date DESC, m.id DESC`)
        .all(`${month}-01`, `${month}-31`),
    /** Accantonamenti, con o senza obiettivo. */
    savings: () => db.prepare(`${select} WHERE c.kind = 'risparmio' ORDER BY m.date DESC, m.id DESC`).all(),
    year: (year) => db.prepare(`${select} WHERE m.date BETWEEN ? AND ?`).all(`${year}-01-01`, `${year}-12-31`),
    /** Tutte le entrate e le spese, con il minimo che serve alle proiezioni. */
    history: () => db.prepare(`
      SELECT m.id, m.date, m.cents, m.category_id AS categoryId, m.subcategory_id AS subcategoryId, m.recurring_id AS recurringId, c.kind
      FROM movements m JOIN categories c ON c.id = m.category_id WHERE c.kind <> 'risparmio'`).all(),
    /** Ciò che serve a preparare un'importazione: movimenti già presenti, abbinamenti ricordati e importazioni passate. */
    importContext: () => ({
      movements: db.prepare(`SELECT m.id, m.date, m.cents, m.note, m.category_id AS categoryId, c.name AS category, c.kind, m.receipt_id AS receiptId, r.photo, i.file AS importFile
        FROM movements m JOIN categories c ON c.id = m.category_id LEFT JOIN receipts r ON r.id = m.receipt_id LEFT JOIN imports i ON i.id = m.import_id`).all(),
      rules: db.prepare('SELECT key, category_id AS categoryId FROM import_rules').all(),
      imports: db.prepare(`SELECT i.id, i.file, i.date, count(m.id) AS count FROM imports i JOIN movements m ON m.import_id = i.id
        GROUP BY i.id ORDER BY i.id DESC`).all(),
    }),
    /** O entra tutto o niente. Una categoria nuova è indicata con la sua posizione in `created`: { created: 0 }. */
    importMovements: ({ file, date, accountId, created, rows, rules }) => transaction(() => {
      if (!rows.length) throw new Error('Non c\'è nessun movimento da importare.');
      const ids = created.map(({ name, kind }) => {
        if (!['spesa', 'entrata'].includes(kind)) throw new Error('Tipo non valido.');
        const clean = checkName(name);
        if (db.prepare('SELECT 1 FROM categories WHERE name = ?').get(clean)) throw new Error(`La categoria "${clean}" esiste già: sceglila dall'elenco, oppure riattivala se è archiviata.`);
        return Number(db.prepare('INSERT INTO categories (id, name, kind, icon) VALUES (?, ?, ?, ?)').run(newId(), clean, kind, '🏷️').lastInsertRowid);
      });
      const category = (ref) => (ref && typeof ref === 'object' ? ids[ref.created] : ref);
      const importId = db.prepare('INSERT INTO imports (id, file, date) VALUES (?, ?, ?)').run(newId(), String(file).slice(0, 200), checkDate(date)).lastInsertRowid;
      const link = db.prepare('UPDATE movements SET import_id = ? WHERE id = ?');
      for (const row of rows) link.run(importId, insertMovement({ ...row, accountId, categoryId: category(row.category) }).lastInsertRowid);
      const remember = db.prepare('INSERT INTO import_rules VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET category_id = excluded.category_id');
      for (const rule of rules) remember.run(rule.key, category(rule.category));
    }),
    /** `photo` è il nome della foto conservata, oppure null. Senza movimenti la foto è solo segnata come vista. */
    addReceipt: ({ file, photo = null, movements = [] }) => transaction(() => {
      const receiptId = db.prepare('INSERT INTO receipts (id, file, photo) VALUES (?, ?, ?)').run(newId(), file, photo).lastInsertRowid;
      const link = db.prepare('UPDATE movements SET receipt_id = ? WHERE id = ?');
      for (const movement of movements) link.run(receiptId, insertMovement(movement).lastInsertRowid);
    }),
    /** Aggiunge la foto a una spesa già presente; se fa parte di uno scontrino diviso, a tutte le sue parti. */
    linkReceipt: ({ file, photo, movementId }) => {
      const { receiptId } = db.prepare('SELECT receipt_id AS receiptId FROM movements WHERE id = ?').get(movementId) ?? {};
      if (receiptId === undefined) throw new Error('Movimento non trovato.');
      const { lastInsertRowid } = db.prepare('INSERT INTO receipts (id, file, photo) VALUES (?, ?, ?)').run(newId(), file, photo);
      db.prepare('UPDATE movements SET receipt_id = ? WHERE id = ? OR receipt_id = ?').run(lastInsertRowid, movementId, receiptId);
    },
    receiptFiles: () => db.prepare('SELECT file FROM receipts').all().map((r) => r.file),
    photos: () => db.prepare('SELECT DISTINCT r.photo FROM receipts r JOIN movements m ON m.receipt_id = r.id WHERE r.photo IS NOT NULL').all().map((r) => r.photo),
    undoImport: (id) => transaction(() => {
      db.prepare('DELETE FROM movements WHERE import_id = ?').run(id);
      db.prepare('DELETE FROM imports WHERE id = ?').run(id);
    }),
    recent: () => db.prepare(`${select} ORDER BY m.id DESC LIMIT 6`).all(),
    movement: (id) => db.prepare(`${select} WHERE m.id = ?`).get(id),
    add: (movement) => { insertMovement(movement); },
    update: updateMovement,
    remove: (id) => { db.prepare('DELETE FROM movements WHERE id = ?').run(id); },

    /** Azione di GROUP_ACTIONS su più voci: o tutte o nessuna. Restituisce quante ne ha cambiate. */
    group: (action, ids, data) => {
      if (!Object.hasOwn(GROUP_ACTIONS, action) || !ids.length) throw new Error('Scegli almeno una voce.');
      return GROUP_ACTIONS[action](ids, data) ?? ids.length;
    },
    lastOperation: () => lastOperation,
    undo: () => {
      if (lastOperation === null) throw new Error('Non c\'è niente da annullare.');
      transaction(() => {
        db.exec('PRAGMA defer_foreign_keys = ON');
        for (const table of UNDO_TABLES) db.exec(`DELETE FROM ${table}; INSERT INTO ${table} SELECT * FROM temp.undo_${table}`);
        db.prepare('DELETE FROM sync_pending WHERE id = ?').run(lastOperation);
      });
      lastOperation = null;
    },

    settings: () => db.prepare('SELECT key, value FROM settings').all(),
    getSetting: (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value,
    setSetting: (key, value) => {
      db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
    },
    removeSetting: (key) => { db.prepare('DELETE FROM settings WHERE key = ?').run(key); },
    /** Per una copia che finirà altrove: via PIN, codice di recupero e tutto ciò che riguarda la sincronizzazione, anche dallo spazio libero del file. */
    removePrivate: () => db.exec(`PRAGMA secure_delete = ON; DELETE FROM sync_pending; DELETE FROM sync_notes;
      DELETE FROM settings WHERE key IN ('pin', 'recovery') OR key LIKE 'sync.%'; VACUUM`),
    sync,
    copyTo: (file) => { db.prepare('VACUUM INTO ?').run(file); },
    changes: () => db.prepare('SELECT total_changes() AS n').get().n,
    check: () => db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok',
    close: () => db.close(),
  };
  for (const name of ['saveCategory', 'archiveCategory', 'saveBudget', 'saveSubcategory', 'archiveSubcategory', 'saveAccount', 'archiveAccount', 'removeAccount',
    'addTransfer', 'removeTransfer', 'saveRecurring', 'registerRecurring', 'skipRecurring', 'removeRecurring', 'saveGoal', 'archiveGoal',
    'importMovements', 'undoImport', 'addReceipt', 'linkReceipt', 'add', 'update', 'remove', 'group']) {
    const action = archive[name];
    archive[name] = (...args) => undoable(name, args, () => action(...args));
  }
  return archive;
}
