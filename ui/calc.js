// Gli importi sono sempre centesimi interi: i decimali darebbero errori di arrotondamento.

const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' });
const plain = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, useGrouping: 'always' });

export const formatEuro = (cents) => euro.format(cents / 100);
export const formatPlain = (cents) => plain.format(cents / 100);
/** Senza punti né ",00": comodo da correggere mentre si scrive. Lo zero sparisce, o resterebbe davanti alle nuove cifre. */
export const formatTyping = (cents) => (cents === 0 ? '' : (cents / 100).toFixed(2).replace('.00', '').replace('.', ','));

/** Legge "12,5", "12.50", "1.234,56" o "-6,20". Restituisce i centesimi, oppure null. */
export function parseAmount(text) {
  let value = text.replace(/[\s€]/g, '');
  if (/^-?[1-9]\d{0,2}(\.\d{3})+(,\d{1,2})?$/.test(value)) value = value.replaceAll('.', '');
  const match = /^(-?)(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(value);
  if (!match) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return cents === 0 ? null : match[1] ? -cents : cents;
}

/** Come parseAmount, ma accetta anche lo zero: un conto può partire vuoto. */
export const parseBalance = (text) => (/^\s*0+([.,]0{1,2})?\s*€?\s*$/.test(text) ? 0 : parseAmount(text));

/** Testo per un file che Excel in italiano apre già diviso in colonne. L'apostrofo impedisce che una nota diventi una formula. */
export const toCsv = (rows) => '\ufeff' + rows.map((row) => row.map((value) => {
  if (typeof value === 'number') return (value / 100).toFixed(2).replace('.', ',');
  const text = String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&");
  return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}).join(';')).join('\r\n');

export function totals(movements) {
  const sum = { entrata: 0, spesa: 0, risparmio: 0 };
  for (const m of movements) sum[m.kind] += m.cents;
  const balance = sum.entrata - sum.spesa;
  return {
    income: sum.entrata,
    expenses: sum.spesa,
    savings: sum.risparmio,
    balance,
    available: balance - sum.risparmio,
    rate: sum.entrata > 0 ? balance / sum.entrata : null,
  };
}

/** Somma per categoria e giorno: Map<categoryId, { total, days: Map<giorno, centesimi> }> */
export function byCategoryAndDay(movements) {
  const result = new Map();
  for (const m of movements) {
    if (!result.has(m.categoryId)) result.set(m.categoryId, { total: 0, days: new Map() });
    const row = result.get(m.categoryId);
    const day = Number(m.date.slice(8));
    row.total += m.cents;
    row.days.set(day, (row.days.get(day) ?? 0) + m.cents);
  }
  return result;
}

const pad = (n) => String(n).padStart(2, '0');

export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function shiftMonth(month, by) {
  const [y, m] = month.split('-').map(Number);
  return isoDate(new Date(y, m - 1 + by, 1)).slice(0, 7);
}

export function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/** Il giorno scelto dentro un mese: 31 vuol dire "l'ultimo", anche a febbraio. */
export const dayInMonth = (month, day) => `${month}-${pad(Math.min(day, daysInMonth(month)))}`;

function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return isoDate(new Date(y, m - 1, d + days));
}

/** Scadenza successiva, o precedente con `steps` -1. `day` è il giorno scelto in origine: dopo il 28 febbraio si torna al 31 marzo. */
export function nextDate({ unit = 'month', every, day }, date, steps = 1) {
  if (unit === 'week') return addDays(date, 7 * every * steps);
  return dayInMonth(shiftMonth(date.slice(0, 7), every * steps), day);
}

/** Sposta sabato e domenica al venerdì prima ('before') o al lunedì dopo ('after'). Non conosce le feste. */
export function avoidWeekend(date, weekend) {
  const day = new Date(`${date}T00:00:00`).getDay();
  if (!weekend || (day !== 0 && day !== 6)) return date;
  return addDays(date, weekend === 'before' ? (day === 6 ? -1 : -2) : (day === 6 ? 2 : 1));
}

const monthNumber = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
const dayNumber = (date) => Date.parse(date) / 86_400_000;
const SIMILAR = 0.2;
const MAX_DAYS_AWAY = 31;

/**
 * Riconosce i movimenti passati di ogni voce ricorrente: Map<id movimento, id voce>.
 * Conta quelli registrati dalla voce e, per ogni scadenza passata, il movimento vicino della stessa categoria
 * con l'importo più simile, entro il 20%. Senza questo passo l'affitto peserebbe due volte: nella media e come voce fissa.
 */
export function matchRecurring(history, recurring) {
  const matched = new Map(history.filter((m) => m.recurringId).map((m) => [m.id, m.recurringId]));
  if (!history.length) return matched;
  const oldest = Math.min(...history.map((m) => dayNumber(m.date))) - MAX_DAYS_AWAY;
  for (const r of recurring.filter((item) => item.categoryId)) {
    const past = [];
    for (let date = nextDate(r, r.nextDate, -1); dayNumber(date) >= oldest; date = nextDate(r, date, -1)) past.push(dayNumber(date));
    if (!past.length) continue;
    const away = (m, day) => Math.abs(dayNumber(m.date) - day);
    const nearest = (m) => past.reduce((best, day) => (away(m, day) < away(m, best) ? day : best));
    const done = new Set(history.filter((m) => m.recurringId === r.id).map(nearest));
    const best = new Map();
    for (const m of history) {
      const gap = Math.abs(m.cents - r.cents);
      if (matched.has(m.id) || m.date >= r.nextDate || m.categoryId !== r.categoryId || gap > r.cents * SIMILAR) continue;
      if (r.subcategoryId && m.subcategoryId && m.subcategoryId !== r.subcategoryId) continue;
      const day = nearest(m);
      if (done.has(day) || away(m, day) > MAX_DAYS_AWAY) continue;
      if (!best.has(day) || gap < best.get(day).gap) best.set(day, { id: m.id, gap });
    }
    for (const { id } of best.values()) matched.set(id, r.id);
  }
  return matched;
}

/** Somme per mese e categoria: get(mese, categoria) vale 0 se manca. */
function table() {
  const cells = new Map();
  const key = (month, category) => `${month}/${category}`;
  return {
    get: (month, category) => cells.get(key(month, category)) ?? 0,
    add: (month, category, cents) => cells.set(key(month, category), (cells.get(key(month, category)) ?? 0) + cents),
  };
}

/** Voci ricorrenti ancora da registrare, da `current` a `end`. Quelle in ritardo cadono nel mese in corso. */
export function plannedByCategory(recurring, current, end) {
  const planned = table();
  // I trasferimenti tra conti non sono né entrate né spese; le voci in pausa non hanno scadenze.
  for (const r of recurring.filter((item) => item.categoryId && !item.paused)) {
    for (let date = r.nextDate; !r.endDate || date <= r.endDate; date = nextDate(r, date)) {
      const month = avoidWeekend(date, r.weekend).slice(0, 7);
      if (month > end) break;
      planned.add(month < current ? current : month, r.categoryId, r.cents);
    }
  }
  return planned;
}

const RECENT_MONTHS = 3;
const RECENT_WEIGHT = 0.7;

/** Ultimi mesi conclusi che hanno almeno un movimento, dal più vecchio. */
export const recentMonths = (history, today) =>
  [...new Set(history.map((m) => m.date.slice(0, 7)))].filter((month) => month < today.slice(0, 7)).sort().slice(-RECENT_MONTHS);

/**
 * Proiezione da questo mese a dicembre dell'anno prossimo, oppure null se non c'è ancora un mese chiuso.
 * Le voci ricorrenti entrano con il loro importo nel loro mese. Tutto il resto vale 70% media degli ultimi
 * 3 mesi chiusi e 30% stesso mese dell'anno prima, se esiste. I movimenti già scritti con data futura si aggiungono.
 * `start` è il totale dei conti a oggi; con `budgets` (Map<categoria, centesimi>) le spese si fermano al tetto.
 */
export function project({ history, recurring, today, start, budgets = new Map() }) {
  const current = today.slice(0, 7);
  const end = `${Number(current.slice(0, 4)) + 1}-12`;
  const recent = recentMonths(history, today);
  if (!recent.length) return null;

  const kinds = new Map([...recurring.filter((r) => r.categoryId), ...history].map((m) => [m.categoryId, m.kind]));
  const months = new Set(history.map((m) => m.date.slice(0, 7)));
  const matched = matchRecurring(history, recurring);
  const [recorded, upcoming, variable] = [table(), table(), table()];
  for (const m of history) {
    const cell = [m.date.slice(0, 7), m.categoryId, m.cents];
    recorded.add(...cell);
    if (m.date > today) upcoming.add(...cell);
    if (!matched.has(m.id) && cell[0] <= current) variable.add(...cell);
  }
  const planned = plannedByCategory(recurring, current, end);

  const rows = [];
  let balance = start;
  for (let month = current; month <= end; month = shiftMonth(month, 1)) {
    const lastYear = shiftMonth(month, -12);
    // Un mese dell'anno prima non ancora chiuso vale con la sua stima, che `variable` contiene già.
    const seasonal = months.has(lastYear) || lastYear >= current;
    // Il mese in corso tiene ciò che è già registrato e stima solo i giorni che mancano.
    const share = month === current ? 1 - Number(today.slice(8)) / daysInMonth(month) : 1;
    const sum = { entrata: 0, spesa: 0 };
    for (const [category, kind] of kinds) {
      const average = recent.reduce((total, m) => total + variable.get(m, category), 0) / recent.length;
      const estimate = Math.round((seasonal ? RECENT_WEIGHT * average + (1 - RECENT_WEIGHT) * variable.get(lastYear, category) : average) * share);
      variable.add(month, category, estimate);
      const known = recorded.get(month, category);
      let total = known + estimate + planned.get(month, category);
      if (kind === 'spesa' && budgets.has(category)) total = Math.min(total, Math.max(budgets.get(category), known));
      sum[kind] += total;
      // Ciò che è già successo sta già nel saldo di partenza.
      const change = total - known + upcoming.get(month, category);
      balance += kind === 'entrata' ? change : -change;
    }
    rows.push({ month, income: sum.entrata, expenses: sum.spesa, saved: sum.entrata - sum.spesa, balance, lastYear: seasonal ? lastYear : null });
  }
  return { rows, recent, closed: [...months].filter((month) => month < current).length };
}

/**
 * Per ogni obiettivo aperto: quanto manca, quanto accantonare al mese e se le proiezioni bastano.
 * Chi scade prima ha la precedenza: `short` è ciò che manca dopo aver coperto anche gli obiettivi precedenti.
 */
export function goalOutlook(goals, rows, today, start) {
  let needed = 0;
  return goals.map((goal) => {
    const left = Math.max(0, goal.target - goal.saved);
    needed += left;
    const months = monthNumber(goal.dueDate) - monthNumber(today) + 1;
    const row = rows?.find((r) => r.month === goal.dueDate.slice(0, 7));
    const late = goal.dueDate < today;
    return { ...goal, left, late, monthly: late ? null : Math.ceil(left / months), short: row && !late ? Math.max(0, needed - (row.balance - start)) : null };
  });
}

/**
 * Riepilogo di un anno. Il confronto con l'anno prima usa solo i mesi presenti in entrambi e, nel mese in corso,
 * solo i giorni già passati: altrimenti un anno iniziato a metà sembrerebbe sempre più economico.
 */
export function yearSummary(movements, previous, today) {
  const monthOf = (m) => m.date.slice(5, 7);
  const byMonth = Map.groupBy(movements, monthOf);
  const months = [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([month, list]) => ({ month, ...totals(list) }));

  const current = movements[0]?.date.slice(0, 4) === today.slice(0, 4);
  const past = (m) => !current || m.date.slice(5) <= today.slice(5);
  const [mine, theirs] = [movements.filter(past), previous.filter(past)];
  const before = new Set(theirs.map(monthOf));
  const common = [...new Set(mine.map(monthOf))].filter((month) => before.has(month)).sort();
  const shared = (list) => list.filter((m) => common.includes(monthOf(m)));
  const [now, then] = [shared(mine), shared(theirs)];
  const spent = (list, id) => list.reduce((sum, m) => sum + (m.kind === 'spesa' && m.categoryId === id ? m.cents : 0), 0);

  const sum = totals(movements);
  const ranking = [...byCategoryAndDay(movements.filter((m) => m.kind === 'spesa'))].filter(([, { total }]) => total > 0)
    .map(([categoryId, { total }]) => ({
      categoryId, total, share: total / sum.expenses, average: Math.round(total / months.length),
      change: common.length ? spent(now, categoryId) - spent(then, categoryId) : null,
    }))
    .sort((a, b) => b.total - a.total);
  return { months, sum, ranking, common, now: totals(now), then: totals(then) };
}
