import { dayInMonth } from './calc.js';

// Dalle parole lette su uno scontrino ricava totale, data e negozio. Sono proposte: l'utente le controlla accanto alla foto.

/** Rimette in righe le parole [testo, x, y, larghezza, altezza]: di solito descrizione e prezzo vengono letti separati. */
export function toRows(words) {
  const rows = [];
  for (const [text, x, y, , height] of words.toSorted((a, b) => a[2] + a[4] / 2 - b[2] - b[4] / 2)) {
    const middle = y + height / 2;
    const row = rows.at(-1);
    if (row && middle - row.middle < Math.max(row.height, height) * 0.55) {
      row.words.push({ text, x });
      row.middle += (middle - row.middle) / row.words.length;
    } else rows.push({ middle, height, words: [{ text, x }] });
  }
  return rows.map((row) => row.words.sort((a, b) => a.x - b.x).map((w) => w.text).join(' '));
}

// Lo zero sbarrato viene spesso letto come lettera: "2, 3a" è 2,30 e "l,ea" è 1,00.
const DIGIT = '[\\dOoQaelI|]';
const AMOUNT = new RegExp(`(?<![\\w.,/])[-−]?${DIGIT}{1,3}(?:\\.${DIGIT}{3}|${DIGIT}{0,3})\\s?[.,]\\s?${DIGIT}{2}(?![\\w]|[.,/-]\\w)`, 'g');

/** Importi scritti in una riga, in centesimi. */
export function amountsIn(row) {
  return (row.match(AMOUNT) ?? []).filter((text) => /\d/.test(text)).map((text) => {
    const digits = text.replace(/[OoQae]/g, '0').replace(/[lI|]/g, '1').replace(/\D/g, '');
    return /^[-−]/.test(text) ? -Number(digits) : Number(digits);
  });
}

const letters = (row) => row.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/(?<=[a-z])0|0(?=[a-z])/g, 'o').replace(/(?<=[a-z])1|1(?=[a-z])/g, 'l');

// Dalla più affidabile alla meno.
const TOTALS = [
  /tota[li1]e? (complessivo|euro|eur|da pagare|documento|scontrino|generale|€)/, /importo (pagato|totale)|(netto )?da pagare/, /^tota[li1]e?\b/, /tota[li1]e?\b/,
  /pagamento|bancomat|carta|elettronico|corrisposto|importo/,
];
const NOT_TOTAL = /sub ?tot|parziale|\biva\b|imponibile|impost|sconti|sconto|risparmi|punti|bollini|pezzi|articoli|resto|non riscosso|buon[io]\b/;

function findTotal(rows) {
  const plain = rows.map(letters);
  for (const test of TOTALS) {
    for (const [i, row] of plain.entries()) {
      if (!test.test(row) || NOT_TOTAL.test(row)) continue;
      // Il prezzo può finire nella riga dopo, se è stampato più grande.
      const [own, next] = [amountsIn(rows[i]), /[a-z]{3}/.test(plain[i + 1] ?? 'fine') ? [] : amountsIn(rows[i + 1])];
      const cents = own.at(-1) ?? next.at(-1);
      if (cents > 0) return cents;
    }
  }
  // Senza la parola "totale": il più alto, escluso il contante consegnato.
  const others = rows.filter((_, i) => !/contant|resto|buon[io]\b/.test(plain[i])).flatMap(amountsIn);
  return others.length ? Math.max(0, ...others) || null : null;
}

const pad = (n) => String(n).padStart(2, '0');

function findDate(rows, today) {
  const dates = rows.flatMap((row) => [...row.replace(/(?<=\d)[ea](?=\d)/g, '0').matchAll(/(?<!\d)(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(20\d{2}|\d{2})(?!\d)/g)]).flatMap(([, d, , m, y]) => {
    const month = `20${y.slice(-2)}-${pad(m)}`;
    if (m < 1 || m > 12 || d < 1 || dayInMonth(month, Number(d)).slice(8) !== pad(d)) return [];
    return [`${month}-${pad(d)}`];
  });
  // Le date future sono scadenze di buoni e offerte.
  return dates.filter((date) => date <= today).sort().at(-1) ?? null;
}

/** Divide lo scontrino: alla prima categoria va quello che resta. `parts`: [{ categoryId, cents }]. */
export function splitReceipt(total, categoryId, parts) {
  const rest = total - parts.reduce((sum, p) => sum + p.cents, 0);
  if (parts.length && (rest <= 0 || parts.some((p) => p.cents <= 0))) throw new Error('Le parti superano il totale: alla prima categoria non resta niente.');
  return [{ categoryId, cents: rest }, ...parts];
}

const HEADING = /documento|commerciale|vendita|prestazione|scontrino|fiscale|ricevuta|p\.? ?iva|partita|cod\.? ?fisc|\btel\b|telefono|www|http|@|benvenut|copia|cliente|^(via|viale|piazza|corso|p\.zza|v\.le|strada|largo)\b/;

function findShop(rows) {
  const row = rows.slice(0, 8).find((r) => (r.match(/[a-zà-ù]/gi) ?? []).length >= 3 && !HEADING.test(letters(r)) && !amountsIn(r).length);
  if (!row) return '';
  const name = row.replace(/\b(s\.? ?p\.? ?a|s\.? ?r\.? ?l\.?s?|s\.? ?n\.? ?c|s\.? ?a\.? ?s)\b\.?/gi, '').replace(/[^\p{L}\d&'. -]/gu, '').replace(/\s+/g, ' ').trim();
  return name.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase()).slice(0, 60);
}

/** { cents, date, shop }: quello che non si trova resta vuoto. */
export function readReceipt(words, today) {
  const rows = toRows(words);
  return { cents: findTotal(rows), date: findDate(rows, today), shop: findShop(rows) };
}
