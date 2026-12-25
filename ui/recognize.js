import { daysInMonth } from './calc.js';

// Capisce com'è fatto un foglio e ne ricava i movimenti. Due formati:
// - elenco: una riga per movimento, con data e importo;
// - griglia: categorie da un lato, giorni o mesi dall'altro.
// Una riga trovata è { date, cents, signed, label, note, monthly }: se `signed`, cents positivo vuol dire soldi in entrata;
// altrimenti il segno segue la categoria, come nell'app. `monthly`: è il totale di un mese, non un singolo movimento.

const MONTHS = ['gennaio january', 'febbraio february', 'marzo march', 'aprile april', 'maggio may', 'giugno june', 'luglio july', 'agosto august',
  'settembre september sett sept', 'ottobre october', 'novembre november', 'dicembre december']
  .map((names) => names.split(' ').flatMap((name) => [name, name.slice(0, 3)]));
const TOTAL = /^(sub ?totale?|tot\b|total[ei]?\b|saldo|balance|disponibil|rimanenz|residuo|differenz|bilancio|media\b|average|resto\b|netto\b)/;
const MIN_DAYS = 7;
const NEAR_DAYS = 3;

export const normal = (text) => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const isText = (cell) => typeof cell === 'string';
const pad = (n) => String(n).padStart(2, '0');

/* ---------- Celle ---------- */

function makeDate(year, month, day) {
  const y = Number(year) < 100 ? 2000 + Number(year) : Number(year);
  const [m, d] = [Number(month), Number(day)];
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > daysInMonth(`${y}-${pad(m)}`)) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

const monthNumber = (word) => MONTHS.findIndex((names) => names.includes(word)) + 1;

/** "Ott", "ottobre 2026", "ott-26", "2026-10" → { month, year } */
function monthOf(cell) {
  if (!isText(cell)) return null;
  const text = normal(cell);
  const [, word, year] = /^([a-z]{3,9})\.?[\s\-/']*(\d{4}|\d{2})?$/.exec(text) ?? [];
  if (word) return monthNumber(word) ? { month: monthNumber(word), year: year ? Number(year) % 100 + 2000 : null } : null;
  const [, y, m] = /^(20\d{2})-(\d{2})$/.exec(text) ?? /^(\d{1,2})\/(20\d{2})$/.exec(text)?.with(1, text.slice(-4)).with(2, text.split('/')[0]) ?? [];
  return m >= 1 && m <= 12 ? { month: Number(m), year: Number(y) } : null;
}

/** Mese e anno scritti da qualche parte in un titolo, nel nome del foglio o del file. */
function periodIn(cell) {
  if (cell?.date) return { year: Number(cell.date.slice(0, 4)), month: Number(cell.date.slice(5, 7)) };
  if (typeof cell === 'number') return cell >= 2000 && cell <= 2100 && Number.isInteger(cell) ? { year: cell } : {};
  if (!isText(cell)) return {};
  const exact = monthOf(cell);
  if (exact) return exact;
  const words = normal(cell).split(/[^a-z0-9]+/);
  const month = words.map((w) => (w.length > 3 ? monthNumber(w) : 0)).find(Boolean);
  const year = words.find((w) => /^20\d{2}$/.test(w));
  return { month: month || null, year: year ? Number(year) : null };
}

function dateOf(cell, { american = false, year = null, month = null, days = false } = {}) {
  if (cell?.date) return makeDate(...cell.date.split('-'));
  if (typeof cell === 'number') {
    if (cell > 19900000 && cell < 21001232) return makeDate(...(/(\d{4})(\d\d)(\d\d)/.exec(cell) ?? []).slice(1));
    return days && year && month ? makeDate(year, month, cell) : null;
  }
  if (!isText(cell)) return null;
  const text = normal(cell).replace(/^(lun|mar|mer|gio|ven|sab|dom)[a-z]*[,.]? (?=\d)/, ''); // "gio 01/10/2026"
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(text))) return makeDate(m[1], m[2], m[3]);
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(text))) return american ? makeDate(m[3], m[1], m[2]) : makeDate(m[3], m[2], m[1]);
  if ((m = /^(\d{1,2})[-/. ]+([a-z]{3,9})\.?(?:[-/. ]+(\d{4}|\d{2}))?$/.exec(text)) && monthNumber(m[2])) return m[3] || year ? makeDate(m[3] ?? year, monthNumber(m[2]), m[1]) : null;
  if ((m = /^(\d{1,2})[-/](\d{1,2})$/.exec(text))) return year ? makeDate(year, american ? m[1] : m[2], american ? m[2] : m[1]) : null;
  if ((m = /^(20\d{2})(\d{2})(\d{2})$/.exec(text))) return makeDate(m[1], m[2], m[3]);
  return days && year && month && /^\d{1,2}$/.test(text) ? makeDate(year, month, text) : null;
}

const cleanNumber = (text) => normal(text).replace(/€|\beuro?\b|[\s'’]/g, '').replace(/[−–]/g, '-');

/** Nei testi "1.234" può essere mille o uno virgola: decide guardando tutta la colonna. */
function decimalMark(cells) {
  const texts = cells.filter(isText).map(cleanNumber).filter((t) => /^[-+(]?\d[\d.,]*[-)]?$/.test(t)).map((t) => t.replace(/[^\d.,]/g, ''));
  for (const t of texts) if (t.includes('.') && t.includes(',')) return t.lastIndexOf(',') > t.lastIndexOf('.') ? ',' : '.';
  if (texts.some((t) => /,\d{1,2}$/.test(t))) return ',';
  return texts.some((t) => /\.\d{1,2}$/.test(t)) ? '.' : ',';
}

/** Centesimi, oppure null se la cella non è un numero. */
function centsOf(cell, mark = ',') {
  if (typeof cell === 'number') return Math.round(cell * 100);
  if (typeof cell?.value === 'number') return Math.round(cell.value * 100);
  if (!isText(cell)) return null;
  const text = cleanNumber(cell);
  if (!/^[-+]?\(?[-+]?\d[\d.,]*\)?-?$/.test(text)) return null;
  const digits = text.replace(/[^\d.,]/g, '').replaceAll(mark === ',' ? '.' : ',', '').replace(mark, '.');
  const value = Math.round(Number(digits) * 100);
  return Number.isNaN(value) ? null : /-|\(/.test(text) ? -value : value;
}

/** "=20+15,5" sono due movimenti; "=50-10" una spesa e un rimborso. */
function amountsOf(cell, mark) {
  const total = centsOf(cell, mark);
  const parts = cell?.parts?.map((p) => Math.round(p * 100)) ?? [];
  return parts.length > 1 && parts.reduce((a, b) => a + b, 0) === total ? parts.filter(Boolean) : [total];
}

const mostlyNegative = (values) => values.filter((v) => v < 0).length > values.filter((v) => v > 0).length;

/* ---------- Griglia ---------- */

/** Riga che fa da calendario: giorni 1, 2, 3… oppure nomi di mesi oppure date. */
function timeCells(row) {
  const months = row.flatMap((cell, column) => { const m = monthOf(cell); return m ? [[column, m]] : []; });
  if (new Set(months.map(([, m]) => `${m.year}-${m.month}`)).size >= 2) return new Map(months);
  const dates = row.flatMap((cell, column) => { const date = dateOf(cell); return date ? [[column, { date }]] : []; });
  if (dates.length >= 3) {
    // Date tutte al primo del mese: sono mesi scritti come date.
    const whole = dates.every(([, { date }]) => date.endsWith('-01'));
    return new Map(whole ? dates.map(([c, { date }]) => [c, periodIn({ date })]) : dates);
  }
  let run = [];
  for (const [column, cell] of row.entries()) {
    const day = isText(cell) && /^\d{1,2}$/.test(cell) ? Number(cell) : cell;
    if (day === 1) run = [];
    if (day === run.length + 1 && day <= 31) run.push([column, { day }]);
    else if (run.length >= MIN_DAYS) break;
  }
  return run.length >= MIN_DAYS ? new Map(run) : null;
}

function readGrid(rows, { fallback, year }) {
  const axes = rows.flatMap((row, index) => { const cells = timeCells(row); return cells ? [{ index, cells }] : []; });
  if (!axes.length) return null;
  const mark = decimalMark(rows.flat());
  const found = [];
  const excluded = new Set();
  const problems = new Set();
  let unnamed = 0;

  axes.forEach(({ index, cells }, n) => {
    const first = Math.min(...cells.keys());
    // Il titolo più vicino vince: prima la stessa riga, poi quelle sopra, poi il nome del foglio e del file.
    const titles = [rows[index].slice(0, first)];
    for (let r = index - 1; r > (axes[n - 1]?.index ?? -1) && (n === 0 || r >= index - 4); r--) {
      if (rows[r].filter((cell) => cell !== null).length <= 3 || rows[r].some((cell) => isText(cell) && periodIn(cell).month) || rows[r][0]?.date) titles.push(rows[r]);
    }
    const periods = [...titles.flat().map(periodIn), ...fallback];
    const near = { year: periods.find((p) => p.year)?.year ?? year, month: periods.find((p) => p.month)?.month };

    const block = rows.slice(index + 1, axes[n + 1]?.index);
    let labels = -1;
    let most = 0;
    for (let c = 0; c < first; c++) {
      const count = block.filter((row) => isText(row[c]) && centsOf(row[c], mark) === null).length;
      if (count && count >= most) [labels, most] = [c, count];
    }
    let entries = 0;
    for (const row of block) {
      // Una nuova riga di titoli sotto la tabella: comincia un'altra cosa, per esempio una classifica.
      const under = [...cells.keys()].map((c) => row[c] ?? null).filter((cell) => cell !== null);
      if (entries && under.length >= 2 && under.every((cell) => isText(cell) && centsOf(cell, mark) === null)) break;
      const filled = [...cells].flatMap(([c, time]) => { const cents = centsOf(row[c], mark); return cents ? [{ time, cents, cell: row[c] }] : []; });
      if (!filled.length) continue;
      entries++;
      const label = isText(row[labels]) ? row[labels] : '';
      if (!label) { unnamed += filled.length; continue; }
      if (TOTAL.test(normal(label)) || filled.every(({ cell }) => cell.sum === 'v')) { excluded.add(label); continue; }
      const sign = mostlyNegative(filled.map((f) => f.cents)) ? -1 : 1;
      const calc = filled.every(({ cell }) => cell.calc);
      for (const { time, cell } of filled) {
        const month = time.month ?? near.month;
        const wanted = time.year ?? near.year;
        if (!time.date && !month) { problems.add('month'); continue; }
        if (!time.date && !wanted) { problems.add('year'); continue; }
        const date = time.date ?? makeDate(wanted, month, time.day ?? 1);
        if (!date) { unnamed++; continue; }
        for (const cents of amountsOf(cell, mark)) {
          found.push({ date, cents: cents * sign, signed: false, label, note: '', monthly: !time.date && !time.day, calc });
        }
      }
    }
  });
  if (!found.length && !problems.size && !excluded.size) return null;
  // Se tutto il foglio è fatto di formule è un riepilogo; altrimenti lo sono solo le righe tutte calcolate.
  const summary = found.length > 0 && found.every((row) => row.calc);
  for (const row of found) if (row.calc && !summary) excluded.add(row.label);
  return {
    kind: 'grid', summary, excluded: [...excluded], skipped: unnamed, problem: problems.has('month') ? 'month' : problems.has('year') ? 'year' : null,
    rows: found.filter((row) => summary || !row.calc).map(({ calc, ...row }) => row),
  };
}

const transpose = (rows) => Array.from({ length: Math.max(0, ...rows.map((r) => r.length)) }, (_, c) => rows.map((row) => row[c] ?? null));

/* ---------- Elenco ---------- */

const HEADERS = {
  balance: /saldo|balance|disponibil|progressiv/,
  code: /^(n|nr|num|numero|id|codice|abi|cab|cap|carta|conto|riga|#|anno|mese|km|quantita|qta|cambio|commission\w*)\b/,
  income: /entrat|accredit|\bavere|\bcredit|incass|ricav|\bincome/,
  expense: /uscit|addebit|\bdare\b|\bdebit|\bspes[ae]|expense|pagat/,
  amount: /import|ammontare|amount|valore|euro|€|\beur\b|prezzo|costo|somma|cifra|totale/,
  category: /categor|tipologia|\btag\b|^voce$|^tipo$|capitolo/,
  description: /descri|causale|\bnot[ae]\b|dettagl|operazione|beneficiar|esercente|negozio|\bcosa\b|memo|motivo|controparte/,
};
const IN = new Set(['entrata', 'entrate', 'e', 'accredito', 'avere', 'a', 'credito', 'income', 'credit', 'in', '+']);
const OUT = new Set(['uscita', 'uscite', 'u', 'spesa', 'spese', 's', 'addebito', 'dare', 'd', 'debito', 'expense', 'debit', 'out', '-']);

/** Sceglie il ruolo di ogni colonna. Null: non sembra un elenco. */
function findColumns(rows, context) {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const columns = [...Array(width).keys()];
  const cells = (c) => rows.map((row) => row[c] ?? null);
  // "13/10/2026" in una colonna di date vuol dire giorno/mese; "10/13/2026" mese/giorno.
  const pairs = rows.flat().filter(isText).map((t) => /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec(t)).filter(Boolean);
  const american = pairs.some((m) => m[2] > 12) && !pairs.some((m) => m[1] > 12);

  // La riga dei titoli è quella con più parole note: sopra possono esserci intestazioni della banca, anche con date.
  const known = [/^data|^date|giorno/, ...Object.values(HEADERS)];
  const titles = rows.slice(0, 40).map((row) => known.filter((test) => row.some((cell) => isText(cell) && test.test(normal(cell)))).length);
  const title = Math.max(...titles) >= 2 ? titles.indexOf(Math.max(...titles)) : -1;

  const dated = columns.map((c) => {
    const named = cells(c).findIndex((cell) => isText(cell) && /^(giorno|data|day|gg|date)$/.test(normal(cell)));
    const days = named >= 0 && context.month;
    const found = cells(c).flatMap((cell, r) => (r > title && dateOf(cell, { ...context, american, days: days && r > named }) ? [r] : []));
    return { c, days: Boolean(days), found };
  }).filter(({ found }) => found.length);
  if (!dated.length) return null;
  const most = Math.max(...dated.map(({ found }) => found.length));
  const headerOf = (first) => (title >= 0 ? title : rows.slice(0, first).findLastIndex((row) => row.filter(isText).length >= 2));
  const weight = ({ c, found }) => {
    const name = normal(rows[headerOf(found[0])]?.[c]);
    return found.length * (/operaz/.test(name) ? 1.2 : /valuta|value/.test(name) ? 0.8 : 1);
  };
  const date = dated.filter(({ found }) => found.length >= most * 0.6).sort((a, b) => weight(b) - weight(a) || a.c - b.c)[0];
  const header = headerOf(date.found[0]);
  const names = columns.map((c) => (header >= 0 && isText(rows[header][c]) ? rows[header][c] : ''));
  const is = (role, c) => HEADERS[role].test(normal(names[c]));
  const values = (c) => date.found.map((r) => rows[r][c] ?? null).filter((cell) => cell !== null);
  const dates = new Set(dated.filter(({ found }) => found.length >= most * 0.6).map(({ c }) => c));

  const numeric = [];
  const texts = [];
  for (const c of columns) {
    const filled = values(c);
    if (dates.has(c) || !filled.length) continue;
    if (filled.filter((cell) => centsOf(cell) !== null).length >= filled.length * 0.8) numeric.push(c);
    else if (filled.some(isText)) texts.push(c);
  }
  const money = numeric.filter((c) => !is('balance', c) && !is('code', c));
  const both = (c) => is('income', c) && is('expense', c);
  const income = money.find((c) => is('income', c) && !both(c));
  const expense = money.find((c) => is('expense', c) && !both(c));
  const amount = money.find((c) => (is('amount', c) || both(c)) && c !== income && c !== expense);
  const others = money.filter((c) => names[c] && ![income, expense, amount].includes(c));
  // Più colonne di soldi con nomi propri: sono categorie, quindi è una griglia con le date in verticale.
  const onlyTotal = amount === undefined || TOTAL.test(normal(names[amount]));
  if (onlyTotal && others.length >= ((income ?? expense) === undefined ? 2 : 1)) return null;

  const roles = { date: date.c };
  if (amount !== undefined && (income === undefined || expense === undefined)) roles.amount = amount;
  else if ((income ?? expense) !== undefined) Object.assign(roles, income !== undefined && { income }, expense !== undefined && { expense });
  else roles.amount = money.find((c) => values(c).some((cell) => centsOf(cell) % 100 || centsOf(cell) < 0)) ?? money[0];

  const share = (c, test) => values(c).filter(test).length / values(c).length;
  roles.direction = texts.find((c) => share(c, (cell) => IN.has(normal(cell)) || OUT.has(normal(cell))) >= 0.8);
  roles.category = texts.find((c) => c !== roles.direction && is('category', c));
  const length = (c) => values(c).reduce((sum, cell) => sum + String(cell).length, 0) / values(c).length;
  const free = texts.filter((c) => c !== roles.direction && c !== roles.category);
  const described = free.filter((c) => is('description', c));
  roles.description = (described.length ? described : free.filter((c) => length(c) > 3)).sort((a, b) => length(b) - length(a))[0];
  return { roles, names: columns.map((c) => names[c] || `Colonna ${c + 1}`), header, american, days: date.days };
}

function readList(rows, context, wanted) {
  const layout = findColumns(rows, context);
  if (!layout) return null;
  const roles = { ...layout.roles, ...wanted.columns };
  const at = (row, role) => (Number.isInteger(roles[role]) ? row[roles[role]] ?? null : null);
  const body = rows.map((row, r) => ({ row, r })).slice(layout.header + 1);
  const mark = decimalMark(body.flatMap(({ row }) => [at(row, 'amount'), at(row, 'income'), at(row, 'expense')]));
  const cents = (row, role) => centsOf(at(row, role), mark) ?? 0;
  const flip = (role) => (mostlyNegative(body.map(({ row }) => cents(row, role))) ? -1 : 1);
  const [incomeSign, expenseSign] = [flip('income'), flip('expense')];
  const separate = !Number.isInteger(roles.amount);
  const negatives = body.some(({ row }) => cents(row, 'amount') < 0);
  const sign = wanted.sign ?? (negatives ? 'negative' : Number.isInteger(roles.category) ? 'category' : 'positive');

  const found = [];
  const skipped = [];
  let last = null;
  for (const { row, r } of body) {
    const [label, note] = [at(row, 'category'), at(row, 'description')].map((cell) => (cell === null || cell.date ? '' : String(cell.value ?? cell)));
    const money = separate ? cents(row, 'income') * incomeSign - cents(row, 'expense') * expenseSign : cents(row, 'amount');
    const written = at(row, 'date');
    let date = dateOf(written, { ...context, american: layout.american, days: layout.days });
    const total = row.some((cell) => isText(cell) && TOTAL.test(normal(cell)));
    if (!date && written === null && last && (label || note) && !total) date = last; // La data scritta solo sulla prima riga del giorno.
    if (!money) {
      const unreadable = ['amount', 'income', 'expense'].some((role) => isText(at(row, role)) && centsOf(at(row, role), mark) === null && at(row, role) !== '-');
      if (date && unreadable) skipped.push(r + 1);
      continue;
    }
    if (/^saldo (iniziale|finale|contabile|precedente)/.test(normal(note)) || (!date && total)) continue;
    if (!date) { skipped.push(r + 1); continue; }
    last = date;
    const way = normal(at(row, 'direction'));
    const signed = separate || sign !== 'category' || IN.has(way) || OUT.has(way);
    const flow = IN.has(way) ? Math.abs(money) : OUT.has(way) ? -Math.abs(money) : !separate && sign === 'positive' ? -money : money;
    const cell = at(row, 'amount');
    const parts = separate ? [money] : amountsOf(cell, mark);
    for (const part of parts) found.push({ date, cents: Math.sign(flow) * Math.sign(money) * part, signed, label, note, monthly: false });
  }
  const real = found.length + skipped.length;
  if (!wanted.columns && (!found.length || found.length < real * 0.5)) return found.length || skipped.length ? { kind: null, skipped: real } : null;
  return { kind: 'list', columns: roles, names: layout.names, sign: separate || Number.isInteger(roles.direction) ? null : sign, rows: found, skipped: skipped.length, skippedRows: skipped, excluded: [] };
}

/* ---------- Foglio e file ---------- */

/** `wanted` contiene le correzioni dell'utente: { year, columns, sign }. */
export function readSheet(sheet, file, wanted = {}) {
  const fallback = [periodIn(sheet.name), { year: periodIn(file).year }];
  const titles = sheet.rows.slice(0, 5).filter((row) => row.filter((cell) => cell !== null).length <= 3).flat().map(periodIn);
  const context = {
    year: [...titles, ...fallback].find((p) => p.year)?.year ?? wanted.year ?? null,
    month: [...fallback, ...titles].find((p) => p.month)?.month ?? null,
  };
  const grid = readGrid(sheet.rows, { fallback, year: wanted.year });
  if (grid?.rows.length || grid?.problem) return grid;
  const list = readList(sheet.rows, context, wanted);
  if (list?.kind) return list;
  const turned = readGrid(transpose(sheet.rows), { fallback: [...titles, ...fallback], year: wanted.year });
  if (turned?.rows.length || turned?.problem) return turned;
  return { kind: null, rows: [], excluded: [], skipped: list?.skipped ?? 0 };
}

const monthsOf = (rows) => new Set(rows.map((row) => row.date.slice(0, 7)));

/** Legge tutti i fogli e propone quali importare, evitando di contare due volte i riepiloghi. */
export function readFile({ name, sheets }, wanted = {}) {
  const read = sheets.map((sheet) => ({ name: sheet.name, ...readSheet(sheet, name, wanted[sheet.name]) }));
  const detailed = monthsOf(read.filter((s) => !s.summary).flatMap((s) => s.rows.filter((row) => !row.monthly)));
  return read.map((s) => {
    const repeated = s.rows.some((row) => row.monthly && detailed.has(row.date.slice(0, 7)));
    const reason = !s.rows.length ? '' : s.summary ? 'È un riepilogo fatto di formule' : repeated ? 'Gli stessi mesi sono già in un foglio più dettagliato' : '';
    return { ...s, reason, include: wanted[s.name]?.include ?? (s.rows.length > 0 && !reason) };
  });
}

/* ---------- Categorie ---------- */

// Parole che indicano la stessa cosa: servono a proporre un abbinamento, che l'utente conferma.
const RELATED = [
  'spesa alimentare alimentari supermercato cibo grocery groceries food alimenti', 'affitto casa mutuo condominio rent arredamento',
  'bollette bolletta luce gas acqua utenze energia rifiuti tari bills', 'trasporti trasporto treno treni autobus bus metro mezzi taxi transport',
  'auto moto benzina carburante bollo assicurazione meccanico parcheggio autostrada car fuel', 'telefono telefonia abbonamenti abbonamento internet netflix spotify streaming subscriptions',
  'shopping vestiti abbigliamento scarpe acquisti amazon clothes', 'uscite ristoranti ristorante bar aperitivo aperitivi pizza cena cene pranzo svago divertimento restaurants',
  'salute cura farmacia medico medicine dentista parrucchiere estetista health', 'sport hobby palestra piscina calcio libri giochi gym',
  'studio lavoro universita scuola tasse corsi cancelleria education', 'viaggi viaggio vacanze vacanza hotel voli travel',
  'regali regalo donazioni gifts', 'altro imprevisti varie vario extra other', 'entrate entrata stipendio salario reddito pensione rimborsi bonus income salary',
  'risparmi risparmio accantonati accantonamento investimenti savings',
].map((words) => new Set(words.split(' ')));
const wordsOf = (text) => normal(text).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !['per', 'del', 'della', 'the', 'and', 'con'].includes(w));

/** La categoria più simile a un nome trovato nel file, oppure null. */
function similarCategory(label, categories) {
  const words = wordsOf(label);
  let best = { score: 0, id: null };
  for (const c of categories) {
    const own = wordsOf(c.name);
    const shared = words.filter((w) => own.includes(w)).length;
    const related = words.filter((w) => RELATED.some((group) => group.has(w) && own.some((o) => group.has(o)))).length;
    const score = shared * 2 + related;
    if (score > best.score) best = { score, id: c.id };
  }
  return best.id;
}

// Parole che le banche ripetono in ogni riga e che non dicono dove sono finiti i soldi.
const NOISE = new Set(('pagamento pagamenti pos carta carte card del dal delle della presso acquisto acquisti operazione addebito accredito bonifico sepa sdd '
  + 'favore ordine contactless internazionale nazionale euro eur ore data valuta debito credito num numero causale circuito mastercard visa maestro pagobancomat bancomat '
  + 'ita italia srl spa sas snc online per con cod rif disposizione vostra vostro ricevuto disposto mandato').split(' '));

/** "PAGAMENTO POS 12/10 ESSELUNGA MILANO CARTA *1234" → "esselunga milano" */
export const merchant = (note) => normal(note).split(/[^a-z0-9&]+/).filter((w) => w.length > 2 && !/\d/.test(w) && !NOISE.has(w)).slice(0, 2).join(' ');

/** Chiave con cui un gruppo di movimenti viene abbinato a una categoria e ricordato. */
export const ruleKey = (row) => (row.label ? `nome:${normal(row.label)}` : `${row.signed && row.cents > 0 ? 'entrata' : 'spesa'}:${merchant(row.note)}`);

/**
 * Riunisce le righe da abbinare. `rules`: Map<chiave, id categoria o null se da ignorare>, le scelte già fatte.
 * `sure` dice che l'abbinamento non è una supposizione.
 */
export function groupRows(rows, categories, rules) {
  const groups = new Map();
  for (const row of rows) {
    const key = ruleKey(row);
    if (!groups.has(key)) groups.set(key, { key, name: row.label || merchant(row.note) || 'Senza descrizione', count: 0, cents: 0, income: false, example: row.label ? '' : row.note });
    const group = groups.get(key);
    group.count++;
    group.cents += row.cents;
    group.income ||= row.signed && row.cents > 0;
  }
  const open = categories.filter((c) => !c.archived);
  const known = (id) => id === null || open.some((c) => c.id === id);
  const incomes = open.filter((c) => c.kind === 'entrata');
  for (const group of groups.values()) {
    const [kind, name] = [group.key.slice(0, group.key.indexOf(':')), group.key.slice(group.key.indexOf(':') + 1)];
    const same = kind === 'nome' && open.find((c) => normal(c.name) === name);
    if (rules.has(group.key) && known(rules.get(group.key))) Object.assign(group, { choice: rules.get(group.key) ?? 'ignora', sure: true });
    else if (same) Object.assign(group, { choice: same.id, sure: true });
    else if (kind === 'nome') group.choice = similarCategory(name, open);
    else {
      // Stesso negozio, altra città: vale la scelta già fatta, se è sempre la stessa.
      const first = `${kind}:${name.split(' ')[0]}`;
      const seen = new Set([...rules].filter(([key, id]) => name.split(' ')[0].length > 3 && (key === first || key.startsWith(`${first} `)) && known(id)).map(([, id]) => id));
      group.choice = seen.size === 1 ? [...seen][0] ?? 'ignora' : kind === 'entrata' ? (incomes.length === 1 ? incomes[0].id : null) : similarCategory(name, open.filter((c) => c.kind === 'spesa'));
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Le note scritte a mano nell'app insegnano già qualcosa: Map<chiave, id categoria>. Vince la più recente. */
export const rulesFromHistory = (history) => new Map(history.toSorted((a, b) => a.date.localeCompare(b.date)).flatMap((m) =>
  (m.note && merchant(m.note) ? [[`${m.kind === 'entrata' ? 'entrata' : 'spesa'}:${merchant(m.note)}`, m.categoryId]] : [])));

/* ---------- Doppioni ---------- */

/** Importo come lo salva l'app: positivo nel verso della categoria, negativo per un rimborso. */
export const storedCents = (row, kind) => (row.signed && kind !== 'entrata' ? -row.cents : row.cents);

const dayNumber = (date) => Date.parse(date) / 86_400_000;

/** Gli scontrini divisi tra più categorie, ognuno come una spesa sola; `ids` sono i movimenti che lo compongono. */
const dividedReceipts = (existing) => [...Map.groupBy(existing.filter((m) => m.receiptId), (m) => m.receiptId).values()].filter((list) => list.length > 1)
  .map((list) => ({ ...list[0], ids: list.map((m) => m.id), cents: list.reduce((sum, m) => sum + m.cents, 0), category: 'uno scontrino diviso' }));

// Parole che da sole non dicono di quale negozio si tratta.
const COMMON_SHOP = new Set(['supermercato', 'supermercati', 'ristorante', 'pizzeria', 'farmacia', 'trattoria', 'negozio', 'centro', 'commerciale', 'mercato', 'market', 'italia', 'della', 'delle', 'dello']);
const shopWords = (name) => normal(name).replace(/[^a-z0-9 ]/g, '').split(' ').filter((word) => word.length > 1);

/** Uguali, o diverse per un solo carattere: la lettura della foto ne sbaglia spesso uno. */
function almostEqual(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1);
}

/** Lo stesso negozio, anche scritto in modo un po' diverso: "Coop" e "COOP Alleanza 3.0". */
export function sameShop(a, b) {
  const [first, second] = [shopWords(a), shopWords(b)];
  if (!first.length || !second.length) return false;
  if (first.join('') === second.join('')) return true;
  return first.some((word) => word.length > 3 && !COMMON_SHOP.has(word) && second.some((other) => other.length > 3 && almostEqual(word, other)));
}

/**
 * Cerca tra le spese lo scontrino { cents, date, shop }: { twin, sure, reason }, oppure null. Serve l'importo uguale e almeno
 * uno tra data e negozio; `sure` se coincide tutto. Senza data, basta il negozio.
 */
export function findReceiptTwin({ cents, date, shop }, existing) {
  const spent = existing.filter((m) => m.kind === 'spesa');
  const near = [...dividedReceipts(spent), ...spent].filter((m) => m.cents === cents)
    .map((twin) => ({ twin, away: date ? Math.abs(dayNumber(twin.date) - dayNumber(date)) : 0, same: sameShop(twin.note, shop) }));
  const checks = [
    [(m) => date && m.same && m.away === 0, 'Stessa azienda, stesso importo e stessa data.'],
    [(m) => date && m.away === 0, 'Stesso importo e stessa data, ma il nome è diverso o manca.'],
    [(m) => m.same && m.away <= NEAR_DAYS, date ? 'Stessa azienda e stesso importo, ma la data è diversa di pochi giorni.' : 'Stessa azienda e stesso importo; sullo scontrino non ho trovato la data.'],
  ];
  for (const [i, [test, reason]] of checks.entries()) {
    const found = near.filter(test).sort((a, b) => a.away - b.away || b.twin.date.localeCompare(a.twin.date))[0];
    if (found) return { twin: found.twin, sure: i === 0, reason };
  }
  return null;
}

/**
 * Trova le righe già presenti nell'app: Map<riga, motivo>. `rows` ha già categoryId e kind.
 * Ogni movimento dell'app vale per una riga sola: due caffè uguali nel file e uno nell'app danno un solo doppione.
 */
export function findDuplicates(rows, existing) {
  const flow = (kind, cents) => (kind === 'entrata' ? cents : -cents);
  // La banca vede una sola spesa anche quando lo scontrino è stato diviso tra più categorie.
  const divided = dividedReceipts(existing);
  const byFlow = Map.groupBy([...divided, ...existing], (m) => flow(m.kind, m.cents));
  const months = new Set(existing.map((m) => `${m.date.slice(0, 7)}|${m.categoryId}`));
  const used = new Set();
  const found = new Map();
  const pass = (match, reason) => {
    for (const row of rows) {
      if (found.has(row) || row.monthly) continue;
      const twin = byFlow.get(flow(row.kind, storedCents(row, row.kind)))?.find((m) => !used.has(m) && match(row, m));
      if (twin) { used.add(twin); found.set(row, reason(twin)); }
    }
  };
  pass((row, m) => row.date === m.date && row.categoryId === m.categoryId, () => 'Già presente');
  pass((row, m) => row.date === m.date, (m) => `Già presente in ${m.category}`);
  pass((row, m) => Math.abs(dayNumber(row.date) - dayNumber(m.date)) <= NEAR_DAYS && (!row.label || row.categoryId === m.categoryId),
    (m) => `Simile a quello del ${m.date.split('-').reverse().join('/')}`);
  for (const row of rows) if (row.monthly && months.has(`${row.date.slice(0, 7)}|${row.categoryId}`)) found.set(row, 'Mese già compilato nell\'app');
  return found;
}
