import {
  byCategoryAndDay, dayInMonth, daysInMonth, formatEuro, formatPlain, formatTyping, goalOutlook, isoDate, matchRecurring, parseAmount, parseBalance,
  plannedByCategory, project, recentMonths, shiftMonth, toCsv, totals, yearSummary,
} from './calc.js';
import { iconPath } from './icons.js';
import { readReceipt, splitReceipt } from './receipt.js';
import { findDuplicates, findReceiptTwin, groupRows, readFile, ruleKey, rulesFromHistory, storedCents } from './recognize.js';

const { api } = window;
/** Su iPhone la pagina è la stessa, con iphone/index.html, iphone/start.js e iphone/phone.css. */
const PHONE = document.documentElement.classList.contains('phone');
/** In basso ci stanno cinque pagine: le altre si aprono da Altro. */
const PHONE_TABS = ['home', 'aggiungi', 'storico', 'conti', 'altro'];
const PC_ONLY = ['importa'];
const page = document.querySelector('#page');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');

const MENU = [
  { route: 'home', label: 'Home', icon: 'home', render: home },
  { route: 'aggiungi', label: 'Aggiungi', icon: 'add', render: form },
  { route: 'storico', label: 'Storico', icon: 'history', render: history },
  { route: 'scontrini', label: 'Scontrini', icon: 'camera', render: receiptsPage },
  { route: 'budget', label: 'Budget', icon: 'budget', render: budgetPage },
  { route: 'ricorrenti', label: 'Ricorrenti', icon: 'repeat', render: recurringPage },
  { route: 'obiettivi', label: 'Obiettivi', icon: 'flag', render: goalsPage },
  { route: 'conti', label: 'Conti', icon: 'card', render: accountsPage },
  { route: 'analisi', label: 'Analisi', icon: 'chart', render: analysisPage },
  { route: 'impostazioni', label: 'Impostazioni', icon: 'settings', render: settings },
  { route: 'categorie', parent: 'impostazioni', label: 'Categorie', icon: 'tag', render: categoriesPage },
  { route: 'importa', parent: 'impostazioni', render: importPage },
  { route: 'altro', label: 'Altro', icon: 'more', render: morePage },
].filter(({ route }) => (PHONE ? !PC_ONLY.includes(route) : route !== 'altro'));

const EVERY = [['week-1', 'Ogni settimana'], ['week-2', 'Ogni 2 settimane'], ['month-1', 'Ogni mese'], ['month-2', 'Ogni 2 mesi'],
  ['month-3', 'Ogni 3 mesi'], ['month-6', 'Ogni 6 mesi'], ['month-12', 'Ogni anno']];
// Il valore è il giorno del mese: 31 diventa l'ultimo giorno anche nei mesi più corti.
const WHEN = [['1', 'Primo del mese'], ['15', 'Metà mese (il 15)'], ['31', 'Ultimo del mese']];
const WEEKEND = [['', 'Lascia la data'], ['before', 'Venerdì prima'], ['after', 'Lunedì dopo']];
const ACCOUNT_TYPES = {
  corrente: ['🏦', 'Conto corrente'],
  credito: ['💳', 'Carta di credito'],
  prepagata: ['📲', 'Prepagata o PayPal'],
  contanti: ['👛', 'Contanti'],
};

const today = () => isoDate(new Date());
const state = { month: today().slice(0, 7), year: Number(today().slice(0, 4)), view: PHONE ? 'elenco' : 'griglia', home: 'mese', search: '', category: '', accountFilter: '', kind: 'spesa', date: today() };
let categories = [];
let accounts = [];
let goals = [];
/** File in corso di importazione, con le scelte fatte finora: niente è salvato finché non si preme Importa. */
let draft = null;
/** Scontrino appena letto e non ancora salvato: { id, image, cents, date, shop }. */
let scan = null;
/** Id delle voci scelte nella pagina aperta, oppure null se non si sta selezionando. */
let picked = null;
/** Elenco in cui si sceglie: una chiave di PICK_ACTIONS. */
let pickScope = '';
/** Voci che ora si possono scegliere. */
let listed = [];
/** Movimenti da evidenziare nello Storico, finché non si cambia pagina. */
let shown = [];
/** Ultima operazione per cui è già stato proposto Annulla. */
let offered = null;

/* ---------- Strumenti ---------- */

class Safe extends String {}
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const toHtml = (value) => (Array.isArray(value) ? value.map(toHtml).join('') : value instanceof Safe ? value : escape(value ?? ''));
/** Modello HTML che neutralizza da solo i testi scritti dall'utente. */
const html = (parts, ...values) => new Safe(String.raw({ raw: parts }, ...values.map(toHtml)));

const icon = (name) => html`<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${iconPath(name)}"/></svg>`;
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const localDate = (iso, options) => new Date(`${iso}T00:00:00`).toLocaleDateString('it-IT', options);
const monthName = (month) => capital(localDate(`${month}-01`, { month: 'long', year: 'numeric' }));

let toastTimer;
function notify(text) {
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

/** Propone di annullare l'ultima operazione. Dopo 10 secondi la voce si dissolve da sola: il tempo sta in style.css. */
const undoSlot = document.querySelector('#undo');
undoSlot.addEventListener('animationend', () => { undoSlot.innerHTML = ''; });
async function offerUndo() {
  const last = await api.lastOperation();
  if (last === offered) return;
  offered = last;
  undoSlot.innerHTML = last ? html`<button data-undo>${icon('undo')} Annulla ultima operazione</button>` : '';
  if (last) syncSoon();
}

/* Scambio con gli altri dispositivi. Appena parte non si può più annullare: dopo una modifica si aspetta che Annulla sparisca. */
const SYNC_EVERY = 120_000;
let syncTimer;
const syncSoon = (wait = 11_000) => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => (document.hidden || !undoSlot.innerHTML || wait === 0 ? syncNow() : syncSoon(2000)), wait);
};
async function syncNow() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncSoon(0), SYNC_EVERY);
  if (document.querySelector('#menu').hidden) return; // App bloccata.
  const changed = await api.share('run').catch(() => false);
  if (!changed) return offerUndo();
  notify('Aggiornato con le modifiche di un altro dispositivo');
  // Chi sta scrivendo o scegliendo non deve perdere niente: vedrà i dati nuovi alla prossima pagina.
  const busy = dialog.open || picked || draft || scan || document.activeElement.matches('input, select') || (currentRoute()[0] === 'aggiungi' && currentRoute()[1]);
  if (busy) await offerUndo(); else await renderKeeping();
}

const errorText = (error) => error.message.replace(/^Error invoking remote method '\w+': (\w*Error: )?/, '');

function monthPicker() {
  return html`<div class="month-picker">
    <button class="square" data-month="${shiftMonth(state.month, -1)}" aria-label="Mese precedente">${icon('previous')}</button>
    <strong aria-live="polite">${monthName(state.month)}</strong>
    <button class="square" data-month="${shiftMonth(state.month, 1)}" aria-label="Mese successivo">${icon('next')}</button>
    ${state.month === today().slice(0, 7) ? '' : html`<button class="quiet" data-month="${today().slice(0, 7)}">Mese attuale</button>`}
  </div>`;
}

const options = (items, selected) => items.map((item) => html`<option value="${item.id}" ${String(item.id) === String(selected ?? '') ? 'selected' : ''}>${item.name}</option>`);
const pairs = (items, selected) => options(items.map(([id, name]) => ({ id, name })), selected);
/** Le voci archiviate spariscono dalle scelte, tranne quella già usata dal movimento che si modifica. */
const active = (items, selected) => items.filter((item) => !item.archived || item.id === selected);

/** Chi aggiunge ha sempre un conto: se è uno solo è già scelto, altrimenti va indicato. `editing` è la voce che si modifica: può restare senza. */
function accountField(kind, editing) {
  const choices = active(accounts, editing?.accountId);
  if (kind === 'risparmio' || !choices.length) return '';
  const empty = editing ? 'Senza conto' : choices.length > 1 && 'Scegli il conto';
  return html`<div class="field"><label for="account">Conto</label>
    <select id="account" name="account" ${editing ? '' : 'required'}>${empty ? html`<option value="">${empty}</option>` : ''}${options(choices, editing?.accountId)}</select></div>`;
}
/** Va subito dopo una casella di denaro che può essere negativa: la tastiera numerica dell'iPhone non ha il meno. */
const signButton = PHONE ? html`<button type="button" class="square sign" data-sign aria-label="Cambia segno, più o meno">±</button>` : '';
const accountMissing = ({ elements: { account } }) => account?.required && !account.value;

function goalField(kind, selected) {
  const choices = active(goals, selected);
  if (kind !== 'risparmio' || !choices.length) return '';
  return html`<div class="field"><label for="goal">Obiettivo</label>
    <select id="goal" name="goal"><option value="">Nessuno</option>${options(choices, selected)}</select></div>`;
}

function subcategoryField(categoryId, selected) {
  const choices = active(categories.find((c) => c.id === Number(categoryId))?.subs ?? [], selected);
  if (!choices.length) return '';
  return html`<div class="field"><label for="subcategory">Sottocategoria</label>
    <select id="subcategory" name="subcategory"><option value="">Nessuna</option>${options(choices, selected)}</select></div>`;
}

const badge = (item) => html`<span class="badge" style="--tint:${item.color}" aria-hidden="true">${item.icon}</span>`;

/** Entrate con +, spese con −. I rimborsi (spese negative) diventano +. */
function amount(m) {
  const cents = m.kind === 'entrata' ? m.cents : -m.cents;
  const tone = m.kind === 'risparmio' ? '' : cents > 0 ? 'positive' : '';
  return html`<span class="amount ${tone}">${cents > 0 ? '+' : ''}${formatEuro(cents)}</span>`;
}

/* ---------- Selezione di più voci ---------- */

/** Aggiorna le voci che si possono scegliere: chi esce dall'elenco, per un filtro o un altro mese, esce anche dalla scelta. */
function setListed(items) {
  listed = items;
  if (picked) picked = new Set(items.map((item) => item.id).filter((id) => picked.has(id)));
}
const chosen = () => listed.filter((item) => picked.has(item.id));

const picking = (scope) => picked && pickScope === scope;
const selectButton = (scope, items = listed) => (picking(scope) || items.length ? html`<button class="quiet" data-select="${scope}" aria-pressed="${Boolean(picking(scope))}">${picking(scope) ? 'Fine' : 'Seleziona'}</button>` : '');
const pickBox = ({ id }, name) => html`<input type="checkbox" class="pick" data-pick="${id}" aria-label="Seleziona ${name}" ${picked.has(id) ? 'checked' : ''}>`;

/** Azioni di ogni elenco: [testo, attributi del pulsante, si può usare con le voci scelte]. */
const PICK_ACTIONS = {
  storico: () => [
    ['Copia in', html`data-open="copyMovements"`],
    ['Sposta in', html`data-open="moveMovements"`],
    ['Rendi ricorrenti', html`data-group="repeatMovements" data-done="Voci ricorrenti create"`],
    ...(PHONE ? [] : [['Esporta per Excel', html`data-export`]]),
    ['Elimina', html`data-open="removeMovements"`],
  ],
  ricorrenti: (items) => {
    const paused = items.length > 0 && items.every((r) => r.paused);
    return [
      ['Registra', html`data-open="registerGroup"`],
      ['Salta questa volta', html`data-group="skipRecurring" data-done="Scadenze saltate"`],
      ['Cambia conto o categoria', html`data-open="changeRecurring"`, items.every((r) => !r.toAccountId)],
      ['Duplica', html`data-group="duplicateRecurring" data-done="Voci duplicate"`],
      [paused ? 'Riattiva' : 'Metti in pausa', html`data-group="pauseRecurring" data-value='{"paused":${!paused}}' data-done="${paused ? 'Voci riattivate' : 'Voci in pausa'}"`],
      ['Elimina', html`data-open="removeRecurringGroup"`],
    ];
  },
  conti: (items) => {
    const archived = items.length > 0 && items.every((a) => a.archived);
    const open = items.every((a) => !a.archived); // Gli archiviati non contano nel totale: unirli o separarli lo cambierebbe.
    return [
      ['Duplica', html`data-group="duplicateAccounts" data-done="Conti duplicati"`],
      ['Unisci', html`data-open="mergeAccounts"`, open && items.length > 1],
      ['Separa', html`data-open="splitAccount"`, open && items.length === 1],
      ['Resetta', html`data-open="resetAccounts"`],
      [archived ? 'Riattiva' : 'Archivia', html`data-group="archiveAccounts" data-value='{"archived":${!archived}}' data-done="${archived ? 'Conti riattivati' : 'Conti archiviati'}"`],
      ['Elimina', html`data-open="removeAccounts"`],
    ];
  },
  obiettivi: (items) => {
    const archived = items.length > 0 && items.every((g) => g.archived);
    return [
      ['Duplica', html`data-group="duplicateGoals" data-done="Obiettivi duplicati"`],
      [archived ? 'Riattiva' : 'Archivia', html`data-group="archiveGoals" data-value='{"archived":${!archived}}' data-done="${archived ? 'Obiettivi riattivati' : 'Obiettivi archiviati'}"`],
      ['Azzera risparmi', html`data-open="clearGoals"`, items.some((g) => g.saved)],
      ['Elimina', html`data-open="removeGoals"`],
    ];
  },
  accantonamenti: () => [
    ['Sposta in un obiettivo', html`data-open="moveSavings"`, goals.length > 0],
    ['Elimina', html`data-open="removeSavings"`],
  ],
};

function selectionContent() {
  const items = chosen();
  const signed = (item) => item.balance ?? item.saved ?? (item.toAccountId ? 0 : item.kind === 'entrata' ? item.cents : -item.cents);
  return html`<span aria-live="polite"><b>${plural(items.length, 'voce scelta', 'voci scelte')}</b> · ${formatEuro(items.reduce((sum, item) => sum + signed(item), 0))}</span>
    <button class="quiet" data-pick-all>${items.length && items.length === listed.length ? 'Togli tutto' : 'Seleziona tutto'}</button>
    <span class="pick-actions">${PICK_ACTIONS[pickScope](items).map(([label, attributes, usable = true]) => html`<button class="quiet" ${attributes} ${items.length && usable ? '' : 'disabled'}>${label}</button>`)}</span>`;
}
const selectionBar = (scope) => (picking(scope) ? html`<div class="selection" id="selection" role="group" aria-label="Azioni sulle voci scelte">${selectionContent()}</div>` : '');
const refreshSelection = () => { if (picked) document.querySelector('#selection').innerHTML = selectionContent(); };

/** Esegue un'azione di gruppo sulle voci scelte e chiude la selezione. Restituisce il messaggio per l'utente. */
async function runGroup(action, message, data) {
  const count = await api.group(action, [...picked], { today: today(), ...data });
  picked = null;
  return `${message}: ${count}`;
}

/** Scarica i movimenti scelti: il computer chiede dove salvarli. */
function exportChosen() {
  const rows = chosen().sort((a, b) => a.date.localeCompare(b.date)).map((m) => [localDate(m.date, { day: '2-digit', month: '2-digit', year: 'numeric' }),
    capital(m.kind), m.category, m.subcategory, m.note, m.account, m.kind === 'entrata' ? m.cents : -m.cents]);
  const url = URL.createObjectURL(new Blob([toCsv([['Data', 'Tipo', 'Categoria', 'Sottocategoria', 'Nota', 'Conto', 'Importo'], ...rows])], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), { href: url, download: `ambrogio-${state.month}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function movementList(movements, { actions = false } = {}) {
  const title = (m) => m.note || m.subcategory || m.goal || m.category;
  const details = (m) => [title(m) !== m.category && m.category, title(m) !== m.subcategory && m.subcategory, title(m) !== m.goal && m.goal,
    localDate(m.date, { day: 'numeric', month: 'short', year: 'numeric' }), m.account].filter(Boolean).join(' · ');
  return html`<ul class="movements">${movements.map((m) => html`<li class="${shown.includes(m.id) ? 'shown' : ''}">
    ${badge(m)}
    <span class="what"><b>${title(m)}</b><small>${details(m)}</small></span>
    ${amount(m)}
    ${actions && picked ? pickBox(m, `${title(m)}, ${formatEuro(m.cents)}`) : ''}
    ${m.photo ? html`<button class="square" data-open="photo" data-id="${m.id}" aria-label="Foto dello scontrino di ${title(m)}" title="Foto dello scontrino">${icon('camera')}</button>` : ''}
    ${actions && !picked ? html`<span class="actions">
      <a class="square" href="#/aggiungi/${m.id}" aria-label="Modifica ${title(m)}" title="Modifica">${icon('edit')}</a>
      <button class="square" data-remove="${m.id}" aria-label="Elimina ${title(m)}" title="Elimina">${icon('remove')}</button>
    </span>` : ''}
  </li>`)}</ul>`;
}

const empty = (text) => html`<div class="empty"><p>${text}</p><a class="primary" href="#/aggiungi">Aggiungi un movimento</a></div>`;

/* ---------- Pagine ---------- */

const homeSwitch = () => html`<div class="segmented" role="group" aria-label="Vista della Home">
  ${[['mese', 'Mese'], ['proiezioni', 'Proiezioni']].map(([value, label]) => html`<button data-home="${value}" aria-pressed="${value === state.home}">${label}</button>`)}</div>`;

const percent = (part, whole) => (whole > 0 ? (part / whole).toLocaleString('it-IT', { style: 'percent' }) : '—');
const shortMonth = (month) => localDate(`${month}-01`, { month: 'short', year: 'numeric' });

/** Proiezioni con i dati attuali; `capped` è la stessa stima con le spese fermate ai budget, se ce ne sono. */
async function forecast() {
  const start = accounts.filter((a) => !a.archived).reduce((sum, a) => sum + a.balance, 0);
  const [history, recurring] = await Promise.all([api.history(), api.recurring()]);
  const data = { history, recurring, today: today(), start };
  const budgets = new Map(categories.filter((c) => c.budget).map((c) => [c.id, c.budget]));
  return { start, plan: project(data), capped: budgets.size ? project({ ...data, budgets }) : null };
}

function goalVerdict(goal) {
  if (!goal.left) return html`<span class="positive">Raggiunto</span>`;
  if (goal.late) return html`<span class="error">Data passata: mancano ${formatEuro(goal.left)}</span>`;
  if (goal.short === null) return 'Le proiezioni non arrivano a quella data';
  return goal.short ? html`<span class="error">A rischio: con le proiezioni attuali mancherebbero ${formatEuro(goal.short)}</span>`
    : html`<span class="positive">Raggiungibile con le proiezioni attuali</span>`;
}

async function projections() {
  const open = accounts.filter((a) => !a.archived);
  const { plan, start, capped } = await forecast();
  const header = html`<header class="top"><h1>Home</h1>${homeSwitch()}</header>`;
  if (!plan) return html`${header}${empty('Serve almeno un mese concluso con dei movimenti per fare una stima.')}`;
  const { rows, recent, closed } = plan;
  const [first, last] = [rows[0], rows.at(-1)];
  const balanceName = open.length ? 'Saldo' : 'Messo da parte da oggi';

  return html`${header}
    ${open.length ? '' : html`<p class="notice">Non hai ancora conti: qui vedi solo quanto si aggiungerà da oggi. <a href="#/conti">Crea un conto</a> per vedere il saldo vero.</p>`}
    <section class="tiles" aria-label="Riepilogo delle proiezioni">
      <div class="tile hero"><h2>${balanceName} a fine ${monthName(last.month).toLowerCase()}</h2><p>${formatEuro(last.balance)}</p><small>${capped ? `Rispettando i budget: ${formatEuro(capped.rows.at(-1).balance)}` : 'Se continui come adesso'}</small></div>
      <div class="tile"><h2>${balanceName} a fine mese</h2><p>${formatEuro(first.balance)}</p><small>${monthName(first.month)}</small></div>
      <div class="tile"><h2>Risparmio del mese</h2><p>${formatEuro(first.saved)}</p><small>Previsto a fine mese</small></div>
      <div class="tile"><h2>Tasso di risparmio</h2><p>${percent(first.saved, first.income)}</p><small>Risparmio diviso entrate</small></div>
    </section>
    <section class="card"><h2>${balanceName} previsto a fine mese</h2>${balanceChart(rows)}</section>
    ${active(goals).length ? html`<section class="card"><h2>Obiettivi</h2><ul class="movements">${goalOutlook(active(goals), rows, today(), start).map((g) => html`<li>
      <span class="what"><b>${g.name}</b><small>${goalVerdict(g)}</small></span><span class="amount">${formatEuro(g.saved)} di ${formatEuro(g.target)}</span></li>`)}</ul></section>` : ''}
    <section class="card"><h2>Mese per mese</h2>
      <div class="plan-scroll"><table class="plan"><thead><tr>${['Mese', 'Entrate', 'Spese', 'Risparmio', 'Tasso', balanceName, 'In base a'].map((name) => html`<th scope="col">${name}</th>`)}</tr></thead>
        <tbody>${rows.map((r) => html`<tr><th scope="row">${capital(shortMonth(r.month))}</th><td>${formatEuro(r.income)}</td><td>${formatEuro(r.expenses)}</td><td>${formatEuro(r.saved)}</td>
          <td>${percent(r.saved, r.income)}</td><td><b>${formatEuro(r.balance)}</b></td><td>${r.lastYear ? `Ultimi mesi e ${shortMonth(r.lastYear)}` : 'Ultimi mesi'}</td></tr>`)}</tbody></table></div>
      <p class="muted">Le voci ricorrenti contano con il loro importo, nel mese in cui cadono. Per tutto il resto ogni mese pesa al 70% la media degli ultimi mesi conclusi (${recent.map(shortMonth).join(', ')}) e al 30% lo stesso mese dell'anno prima, quando c'è. Il mese in corso tiene i movimenti già scritti e stima i giorni che mancano; quelli già scritti nei mesi futuri si aggiungono.
        ${closed < 12 ? `Per ora ${closed === 1 ? 'c\'è un solo mese concluso' : `ci sono solo ${closed} mesi conclusi`}: la stima è indicativa.` : ''}</p></section>`;
}

/** Linea del saldo; al passaggio del mouse ogni colonna mostra mese e valore. La tabella sotto ha gli stessi dati. */
/** Scala verticale di un grafico: posizione in percento di un importo e linee di riferimento. */
function scale(values) {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  // Passo "tondo" (1, 2 o 5 per una potenza di 10) che dà al massimo 5 intervalli.
  const rough = Math.max(high - low, 100) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find((n) => n * power >= rough) * power;
  const bottom = Math.floor(low / step) * step;
  const top = Math.max(Math.ceil(high / step) * step, bottom + step);
  const y = (cents) => 100 - ((cents - bottom) / (top - bottom)) * 100;
  const marks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => bottom + i * step);
  return { y, ticks: marks.map((t) => html`<span class="tick ${t === 0 ? 'zero' : ''}" style="top:${y(t)}%"><small>${(t / 100).toLocaleString('it-IT', { useGrouping: 'always' })} €</small></span>`) };
}

function balanceChart(rows) {
  const values = rows.map((r) => r.balance);
  const { y, ticks } = scale([0, ...values]);
  const points = rows.map((r, i) => `${((i + 0.5) / rows.length) * 100},${y(r.balance)}`).join(' ');
  const every = Math.ceil(rows.length / 7);
  return html`<div class="line-chart" role="img" aria-label="Il saldo previsto va da ${formatEuro(values[0])} a ${formatEuro(values.at(-1))}">
    ${ticks}
    <div class="plot"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points}"/></svg>
      ${rows.map((r, i) => html`<div class="point ${i === rows.length - 1 ? 'last' : ''} ${i < rows.length / 2 ? '' : 'left'}" style="--y:${y(r.balance)}%"><i></i>
        <span class="tip"><b>${formatEuro(r.balance)}</b><br>${monthName(r.month)}</span>${(rows.length - 1 - i) % every ? '' : html`<small>${shortMonth(r.month)}</small>`}</div>`)}</div></div>`;
}

async function home() {
  if (state.home === 'proiezioni') return projections();
  const [movements, { backup, sync }, recurring] = await Promise.all([api.month(state.month), api.settings(), api.recurring()]);
  const current = state.month === today().slice(0, 7);
  const soon = new Date();
  soon.setDate(soon.getDate() + 14);
  const due = current ? recurring.filter((r) => !r.finished && !r.paused && r.dueDate <= isoDate(soon)) : [];
  const risky = budgetRows(movements, current ? recurring : []).filter((b) => b.budget && b.level);
  const t = totals(movements);
  const grouped = byCategoryAndDay(movements);
  const ranking = categories
    .filter((c) => c.kind === 'spesa' && grouped.get(c.id)?.total > 0)
    .map((c) => ({ ...c, total: grouped.get(c.id).total }))
    .sort((a, b) => b.total - a.total);

  return html`
    <header class="top"><h1>Home</h1>${homeSwitch()}${monthPicker()}<a class="primary" href="#/aggiungi">${icon('add')} Aggiungi</a></header>
    ${sync.problem && sync.problem.kind !== 'rete' ? html`<p class="notice"><b>Sincronizzazione ferma.</b> ${sync.problem.text} <a href="#/impostazioni">Controlla</a></p>` : ''}
    ${sync.notes.length ? html`<p class="notice">${sync.notes.length === 1 ? 'Una modifica fatta' : `${sync.notes.length} modifiche fatte`} su due dispositivi insieme: guarda che cosa è cambiato. <button class="link" data-open="shareNotes">Vedi</button></p>` : ''}
    ${PHONE ? sync.connected ? '' : html`<p class="notice"><b>Non è collegato.</b> I dati restano solo su questo iPhone, senza copie. <a href="#/impostazioni">Collega il computer</a></p>` : backup.dir && !backup.error ? '' : html`<p class="notice">${backup.error ? `Copia di sicurezza non riuscita: ${backup.error}` : 'Le copie di sicurezza non sono attive.'}
      <a href="#/impostazioni">${backup.error ? 'Controlla' : 'Attivale'}</a></p>`}
    <section class="tiles" aria-label="Riepilogo del mese">
      <div class="tile hero"><h2>Saldo del mese</h2><p>${formatEuro(t.balance)}</p>
        <small>${t.savings ? `Disponibile, tolti i risparmi: ${formatEuro(t.available)}` : 'Entrate meno spese'}</small></div>
      <div class="tile"><h2>Entrate</h2><p>${formatEuro(t.income)}</p></div>
      <div class="tile"><h2>Spese</h2><p>${formatEuro(t.expenses)}</p></div>
      <div class="tile"><h2>Tasso di risparmio</h2><p>${t.rate === null ? '—' : t.rate.toLocaleString('it-IT', { style: 'percent' })}</p>
        <small>${t.rate === null ? 'Nessuna entrata nel mese' : 'Saldo diviso entrate'}</small></div>
    </section>
    ${due.length || risky.length ? html`<div class="columns">
      ${due.length ? html`<section class="card"><h2>In scadenza</h2>${recurringList(due)}<a href="#/ricorrenti">Tutte le ricorrenti</a></section>` : ''}
      ${risky.length ? html`<section class="card"><h2>Budget a rischio</h2>${budgetList(risky)}<a href="#/budget">Tutti i budget</a></section>` : ''}
    </div>` : ''}
    ${movements.length === 0 ? empty(`Nessun movimento a ${monthName(state.month).toLowerCase()}.`) : html`
    <div class="columns">
      <section class="card"><h2>Dove vanno i soldi</h2>
        ${ranking.length === 0 ? html`<p class="muted">Nessuna spesa nel mese.</p>` : html`<ul class="bars">${ranking.map((c) => html`
          <li title="${c.name}: ${formatEuro(c.total)}, ${(c.total / t.expenses).toLocaleString('it-IT', { style: 'percent' })} delle spese">
            <span class="bar-name">${c.icon} ${c.name}</span>
            <span class="bar-track"><span class="bar" style="width:${(c.total / ranking[0].total) * 100}%"></span></span>
            <span class="amount">${formatEuro(c.total)}</span>
          </li>`)}</ul>`}
      </section>
      <section class="card"><h2>Movimenti del mese</h2>
        ${movementList(movements.slice(0, 7), { actions: true })}
        <a href="#/storico">Vedi tutto lo storico</a>
      </section>
    </div>`}`;
}

async function form(id) {
  const editing = id ? await api.movement(Number(id)) : null;
  if (id && !editing) return empty('Questo movimento non esiste più.');
  if (editing) state.kind = editing.kind;
  const recent = editing ? [] : await api.recent();
  const choices = active(categories, editing?.categoryId).filter((c) => c.kind === state.kind);
  const kinds = [['spesa', 'Spesa'], ['entrata', 'Entrata'], ['risparmio', 'Risparmio']];

  return html`
    <header class="top">${editing ? html`<button class="back" data-back aria-label="Torna indietro" title="Torna indietro">${icon('back')}</button>` : ''}<h1>${editing ? 'Modifica movimento' : 'Aggiungi'}</h1>${PHONE && !editing ? html`
      <div class="row"><a class="quiet" href="#/scontrini">${icon('camera')} Scontrino</a></div>` : ''}</header>
    <div class="columns form-columns">
      <form class="card" id="movement" data-form="movement" data-id="${editing?.id}" novalidate>
        ${editing ? '' : html`<div class="segmented" role="group" aria-label="Tipo di movimento">${kinds.map(([kind, label]) => html`
          <button type="button" data-kind="${kind}" aria-pressed="${kind === state.kind}">${label}</button>`)}</div>`}
        <div class="row top-row"><div class="field big"><label for="amount">Importo in euro</label>
          <input id="amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0,00" aria-describedby="amount-help"
            value="${editing ? formatPlain(editing.cents) : ''}">${signButton}
          <small id="amount-help">${state.kind === 'spesa' ? `Per un rimborso ${PHONE ? 'premi ±' : 'scrivi l\'importo con il meno'}, per esempio -6,20.` : 'Per esempio 1.700,00.'}</small></div>
          <div class="field grow"><label for="note">Nota (facoltativa)</label><input id="note" name="note" maxlength="200" autocomplete="off" value="${editing?.note}"></div></div>
        <fieldset class="categories" ${choices.length === 1 ? 'hidden' : ''}><legend>Categoria</legend>
          ${choices.map((c) => html`<label><input type="radio" name="category" value="${c.id}"
            ${c.id === editing?.categoryId || choices.length === 1 ? 'checked' : ''}><span><i aria-hidden="true">${c.icon}</i>${c.name}</span></label>`)}
        </fieldset>
        <div class="row">
          <div id="subcategory-slot">${subcategoryField(editing?.categoryId ?? (choices.length === 1 ? choices[0].id : ''), editing?.subcategoryId)}</div>
          <div class="field"><label for="date">Data</label><input id="date" name="date" type="date" value="${editing?.date ?? state.date}"></div>
          ${accountField(state.kind, editing)}${goalField(state.kind, editing?.goalId)}
        </div>
        <p class="error" role="alert" id="form-error"></p>
        <div class="row save-row"><button class="primary">${editing ? 'Salva modifiche' : 'Salva movimento'}</button>
          ${editing ? html`<button type="button" class="quiet" data-back>Annulla</button>` : ''}
          ${editing && PHONE ? html`<button type="button" class="quiet remove" data-remove="${editing.id}">${icon('remove')} Elimina</button>` : ''}</div>
      </form>
      ${editing ? '' : html`<section class="card"><h2>Ultimi inseriti</h2>
        ${recent.length ? movementList(recent, { actions: true }) : html`<p class="muted">I movimenti che salvi compaiono qui.</p>`}</section>`}
    </div>`;
}

async function history() {
  const movements = await api.month(state.month);
  // Il conto scelto come filtro può non esistere più.
  if (state.accountFilter !== 'nessuno' && !accounts.some((a) => String(a.id) === state.accountFilter)) state.accountFilter = '';
  setListed(state.view === 'griglia' ? movements : filtered(movements));
  return html`
    <header class="top"><h1>Storico</h1>${monthPicker()}
      <div class="row">${selectButton('storico')}<div class="segmented" role="group" aria-label="Vista">
        <button data-view="griglia" aria-pressed="${state.view === 'griglia'}">Griglia</button>
        <button data-view="elenco" aria-pressed="${state.view === 'elenco'}">Elenco</button>
      </div></div></header>
    ${selectionBar('storico')}
    ${state.view === 'griglia' ? grid(movements) : html`
      <div class="row filters">
        <input type="search" id="search" placeholder="Cerca nota o categoria" aria-label="Cerca nota o categoria" value="${state.search}">
        <select id="category" aria-label="Filtra per categoria"><option value="">Tutte le categorie</option>${options(categories, state.category)}</select>
        ${accounts.length ? html`<select id="accountFilter" aria-label="Filtra per conto"><option value="">Tutti i conti</option>
          ${options([{ id: 'nessuno', name: 'Senza conto' }, ...accounts], state.accountFilter)}</select>` : ''}
      </div>
      <section class="card" id="results">${results(movements)}</section>`}`;
}

function filtered(movements) {
  const search = state.search.trim().toLowerCase();
  return movements.filter((m) =>
    (!state.category || m.categoryId === Number(state.category))
    && (!state.accountFilter || String(m.accountId ?? 'nessuno') === state.accountFilter)
    && `${m.note} ${m.category} ${m.subcategory ?? ''}`.toLowerCase().includes(search));
}

function results(movements) {
  const found = filtered(movements);
  if (!movements.length) return empty(`Nessun movimento a ${monthName(state.month).toLowerCase()}.`);
  return found.length ? movementList(found, { actions: true }) : html`<p class="muted">Nessun movimento corrisponde ai filtri.</p>`;
}

function grid(movements) {
  const grouped = byCategoryAndDay(movements);
  const days = Array.from({ length: daysInMonth(state.month) }, (_, i) => i + 1);
  const iso = (day) => `${state.month}-${String(day).padStart(2, '0')}`;
  const daily = days.map((day) => totals(movements.filter((m) => m.date === iso(day))));
  const all = totals(movements);
  const highest = Math.max(1, ...categories.filter((c) => c.kind === 'spesa').flatMap((c) => [...(grouped.get(c.id)?.days.values() ?? [])]));

  const categoryRow = (c) => {
    const row = grouped.get(c.id);
    return html`<tr class="${c.kind}"><th scope="row">${c.icon} ${c.name}</th>${days.map((day) => {
      const cents = row?.days.get(day);
      if (cents === undefined) return picked ? html`<td></td>` : html`<td data-day="${iso(day)}" data-category="${c.id}"></td>`;
      const heat = c.kind === 'spesa' ? Math.round(10 + 45 * Math.sqrt(Math.max(0, cents) / highest)) : 0;
      const ids = picked && movements.filter((m) => m.categoryId === c.id && m.date === iso(day)).map((m) => m.id);
      const action = picked ? html`data-pick="${ids.join()}" aria-pressed="${ids.every((id) => picked.has(id))}"` : html`data-day="${iso(day)}" data-category="${c.id}"`;
      return html`<td><button ${action} style="--heat:${heat}%"
        aria-label="${c.name}, ${day} ${monthName(state.month)}: ${formatEuro(cents)}">${formatPlain(cents)}</button></td>`;
    })}<td class="total">${row ? formatPlain(row.total) : '–'}</td></tr>`;
  };
  const sumRow = (label, key) => html`<tr class="sum"><th scope="row">${label}</th>
    ${daily.map((t) => html`<td>${t[key] ? formatPlain(t[key]) : ''}</td>`)}<td class="total">${formatPlain(all[key])}</td></tr>`;
  const ofKind = (kind) => categories.filter((c) => c.kind === kind && (!c.archived || grouped.has(c.id))).map(categoryRow);

  return html`<div class="sheet" tabindex="0" role="region" aria-label="Griglia di ${monthName(state.month)}"><table>
    <thead><tr><th scope="col">Categoria</th>${days.map((day) => html`<th scope="col" class="${iso(day) === today() ? 'today' : ''} ${[0, 6].includes(new Date(`${iso(day)}T00:00:00`).getDay()) ? 'weekend' : ''}">
      <small>${localDate(iso(day), { weekday: 'short' })}</small>${day}</th>`)}<th scope="col" class="total">Totale</th></tr></thead>
    <tbody>${ofKind('entrata')}${ofKind('spesa')}${sumRow('Totale spese', 'expenses')}${sumRow('Saldo', 'balance')}${ofKind('risparmio')}${sumRow('Disponibile', 'available')}</tbody>
  </table></div>
  <p class="muted">Importi in euro. ${picked ? `${PHONE ? 'Un tocco' : 'Un clic'} su un importo sceglie tutti i movimenti di quella casella; per sceglierne uno solo passa all'Elenco.`
    : PHONE ? 'Tocca una casella vuota per aggiungere, un importo per vedere i movimenti e aggiungerne altri. Scorri di lato per gli altri giorni.'
    : 'Doppio clic su una casella vuota per aggiungere; un clic su un importo per vedere i movimenti e aggiungerne altri.'}</p>`;
}

const every = ({ unit, every: n, day }) => [EVERY.find(([key]) => key === `${unit}-${n}`)[1],
  unit === 'month' && WHEN.find(([key]) => key === String(day))?.[1].toLowerCase()].filter(Boolean).join(', ');

function recurringList(items, { actions = false, matched } = {}) {
  return html`<ul class="movements">${items.map((r) => {
    const late = r.dueDate <= today();
    const day = localDate(r.dueDate, { day: 'numeric', month: 'short', year: 'numeric' });
    const seen = matched?.get(r.id);
    return html`<li>${badge(r)}
      <span class="what"><b>${r.name}</b><small>${[r.finished ? 'Conclusa' : r.paused ? 'In pausa' : late ? `Da registrare dal ${day}` : day, actions && every(r),
        actions && r.endDate && `fino al ${localDate(r.endDate, { day: 'numeric', month: 'short', year: 'numeric' })}`, r.toAccount ? `${r.account} → ${r.toAccount}` : r.account,
        seen && `${seen} ${seen === 1 ? 'movimento passato riconosciuto' : 'movimenti passati riconosciuti'}`].filter(Boolean).join(' · ')}</small></span>
      ${r.toAccount ? html`<span class="amount">${formatEuro(r.cents)}</span>` : amount(r)}
      ${actions && picked ? pickBox(r, r.name) : html`<span class="actions">${!r.finished && !r.paused && (late || actions) ? html`<button class="quiet" data-open="register" data-id="${r.id}" aria-label="Registra ${r.name}">Registra</button>` : ''}
        ${actions ? html`<button class="square" data-open="recurring" data-id="${r.id}" aria-label="Modifica ${r.name}" title="Modifica">${icon('edit')}</button>` : ''}</span>`}</li>`;
  })}</ul>`;
}

async function recurringPage() {
  const [items, history] = await Promise.all([api.recurring(), api.history()]);
  const matched = new Map();
  for (const id of matchRecurring(history, items).values()) matched.set(id, (matched.get(id) ?? 0) + 1);
  const [open, paused, closed] = [items.filter((r) => !r.finished && !r.paused), items.filter((r) => !r.finished && r.paused), items.filter((r) => r.finished)];
  setListed(items);
  const monthly = (kind) => open.filter((r) => r.kind === kind).reduce((sum, r) => sum + (r.cents / r.every) * (r.unit === 'week' ? 52 / 12 : 1), 0);
  return html`
    <header class="top">${backToMore()}<h1>Ricorrenti</h1><div class="row">${selectButton('ricorrenti')}<button class="primary" data-open="recurring">${icon('add')} Nuova voce</button></div></header>
    ${selectionBar('ricorrenti')}
    ${items.length ? html`<section class="card"><h2>In media ogni mese: ${formatEuro(monthly('entrata'))} di entrate, ${formatEuro(monthly('spesa'))} di spese</h2>
      ${recurringList(open, { actions: true, matched })}</section>
      ${paused.length ? html`<section class="card"><h2>In pausa</h2><p class="muted">Non hanno scadenze e non contano nelle proiezioni. Per farle ripartire: Seleziona, poi Riattiva.</p>${recurringList(paused, { actions: true, matched })}</section>` : ''}
      ${closed.length ? html`<section class="card"><h2>Concluse</h2>${recurringList(closed, { actions: true, matched })}</section>` : ''}
      <p class="muted">Alla scadenza la voce compare nella Home: premi Registra, controlla l'importo e diventa un movimento o un trasferimento. I trasferimenti tra conti non cambiano le proiezioni. I movimenti passati riconosciuti (stessa categoria, importo simile) non si contano due volte nelle proiezioni.</p>`
      : html`<div class="empty"><p>Aggiungi affitto, abbonamenti, stipendio. Alla scadenza li trovi già pronti nella Home e contano nelle proiezioni.</p></div>`}`;
}

/** Spese del mese confrontate con i tetti. `planned` sono le ricorrenti del mese ancora da registrare. */
function budgetRows(movements, recurring) {
  const spent = byCategoryAndDay(movements);
  const planned = plannedByCategory(recurring, state.month, state.month);
  return categories.filter((c) => c.kind === 'spesa' && (!c.archived || spent.has(c.id))).map((c) => {
    const row = { ...c, spent: spent.get(c.id)?.total ?? 0, planned: planned.get(state.month, c.id) };
    const total = row.spent + row.planned;
    return { ...row, level: !c.budget ? '' : total > c.budget ? 'over' : total >= c.budget * 0.8 ? 'near' : '' };
  });
}

function budgetText({ budget, spent, planned, level }) {
  const fixed = planned ? `, più ${formatEuro(planned)} di ricorrenti in arrivo` : '';
  if (spent > budget) return html`<span class="error">Superato di ${formatEuro(spent - budget)}</span>${fixed}`;
  if (level === 'over') return html`<span class="error">Con le ricorrenti in arrivo supererai di ${formatEuro(spent + planned - budget)}</span>`;
  return html`${level === 'near' ? 'Quasi finito: restano' : 'Restano'} ${formatEuro(budget - spent)}${fixed}`;
}

const meter = (part, whole, level = '') => html`<span class="meter ${level}" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, (part / whole) * 100))}%"></span></span>`;

const budgetList = (rows, { actions = false } = {}) => html`<ul class="movements">${rows.map((b) => html`<li>${badge(b)}
  <span class="what"><b>${b.name}</b>${b.budget ? html`${meter(b.spent, b.budget, b.level)}<small>${budgetText(b)}</small>` : ''}</span>
  <span class="amount">${formatEuro(b.spent)}${b.budget ? html`<small> di ${formatEuro(b.budget)}</small>` : ''}</span>
  ${actions ? html`<button class="${b.budget ? 'square' : 'quiet'}" data-open="budget" data-id="${b.id}" aria-label="${b.budget ? 'Modifica' : 'Imposta'} il budget di ${b.name}">${b.budget ? icon('edit') : 'Imposta'}</button>` : ''}</li>`)}</ul>`;

async function budgetPage() {
  const [movements, recurring] = await Promise.all([api.month(state.month), api.recurring()]);
  const rows = budgetRows(movements, state.month === today().slice(0, 7) ? recurring : []);
  const [set, unset] = [rows.filter((b) => b.budget), rows.filter((b) => !b.budget && !b.archived)];
  const sum = (key) => set.reduce((total, b) => total + b[key], 0);
  return html`
    <header class="top">${backToMore()}<h1>Budget</h1>${monthPicker()}</header>
    ${set.length ? html`<div class="tile hero"><h2>Speso nelle categorie con un budget</h2><p>${formatEuro(sum('spent'))}</p><small>su ${formatEuro(sum('budget'))} al mese</small></div>
      <section class="card">${budgetList(set, { actions: true })}</section>`
      : html`<p class="notice">Imposta un tetto mensile: la Home ti avvisa quando arrivi all'80% e le Proiezioni mostrano il saldo che avresti rispettandolo.</p>`}
    ${unset.length ? html`<section class="card"><h2>Senza budget</h2>${budgetList(unset, { actions: true })}</section>` : ''}`;
}

async function goalsPage() {
  const { plan, start } = await forecast();
  const open = goalOutlook(active(goals), plan?.rows, today(), start);
  const closed = goals.filter((g) => g.archived);
  // Qui un accantonamento è un aumento, non un'uscita: si mostra con il più.
  const savings = (await api.savings()).map((m) => ({ ...m, kind: 'entrata' }));
  const [pickGoals, pickSavings] = [picking('obiettivi'), picking('accantonamenti')];
  setListed(pickSavings ? savings : goals);
  return html`
    <header class="top">${backToMore()}<h1>Obiettivi</h1><div class="row">${selectButton('obiettivi', goals)}<button class="primary" data-open="goal">${icon('add')} Nuovo obiettivo</button></div></header>
    ${selectionBar('obiettivi')}
    ${open.length ? html`<ul class="accounts">${open.map((g) => html`<li class="card goal">
      <div class="goal-head"><span class="what"><b>${g.name}</b><small>Entro il ${localDate(g.dueDate, { day: 'numeric', month: 'long', year: 'numeric' })}</small></span>
        ${pickGoals ? pickBox(g, g.name) : html`<button class="square" data-open="goal" data-id="${g.id}" aria-label="Modifica ${g.name}" title="Modifica">${icon('edit')}</button>
        <button class="square" data-act="archiveGoal" data-id="${g.id}" data-value="true" aria-label="Archivia ${g.name}" title="Archivia">${icon('archive')}</button>`}</div>
      <p class="balance">${formatEuro(g.saved)}</p>
      ${meter(g.saved, g.target)}
      <p class="muted">di ${formatEuro(g.target)}${g.left && !g.late ? ` · servono ${formatEuro(g.monthly)} al mese` : ''}</p>
      <p>${goalVerdict(g)}</p>
      ${pickGoals ? '' : html`<div><button class="quiet" data-open="saving" data-id="${g.id}">Accantona</button></div>`}</li>`)}</ul>
      <p class="muted">Accantonare mette da parte i soldi solo nell'app: non è una spesa e il saldo dei conti non cambia. La stima usa ciò che risparmierai da oggi; se due obiettivi si contendono i soldi, ha la precedenza quello che scade prima.</p>`
      : html`<div class="empty"><p>Crea un obiettivo con importo e data, per esempio una vacanza. L'app calcola quanto accantonare al mese e se le proiezioni bastano.</p></div>`}
    ${closed.length ? html`<section class="card"><h2>Obiettivi archiviati</h2><ul class="movements">${closed.map((g) => html`<li><span class="what"><b>${g.name}</b></span>
      <span class="amount">${formatEuro(g.saved)} di ${formatEuro(g.target)}</span>${pickGoals ? pickBox(g, g.name) : html`<button class="quiet" data-act="archiveGoal" data-id="${g.id}" data-value="false">Riattiva</button>`}</li>`)}</ul></section>` : ''}
    ${savings.length ? html`<section class="card"><header class="top"><h2>Risparmi accantonati</h2>${selectButton('accantonamenti', savings)}</header>
      ${selectionBar('accantonamenti')}${movementList(savings, { actions: !pickGoals })}</section>` : ''}`;
}

const removeAccountButton = (a) => html`<button class="square" data-open="removeAccount" data-id="${a.id}" aria-label="Elimina ${a.name}" title="Elimina">${icon('remove')}</button>`;

async function accountsPage() {
  const transfers = await api.transfers();
  const open = accounts.filter((a) => !a.archived);
  const closed = accounts.filter((a) => a.archived);
  setListed(accounts);
  const card = (a) => html`<li class="card account"><span class="badge" aria-hidden="true">${ACCOUNT_TYPES[a.type][0]}</span>
    <span class="what"><b>${a.name}</b><small>${ACCOUNT_TYPES[a.type][1]}</small></span>
    ${picked ? pickBox(a, a.name) : html`<span class="actions">
      <button class="square" data-open="account" data-id="${a.id}" aria-label="Modifica ${a.name}" title="Modifica">${icon('edit')}</button>
      <button class="square" data-act="archiveAccount" data-id="${a.id}" data-value="true" aria-label="Archivia ${a.name}" title="Archivia">${icon('archive')}</button>
      ${removeAccountButton(a)}</span>`}
    <p class="balance">${formatEuro(a.balance)}</p><small class="muted">Da ${formatEuro(a.openingCents)} del ${localDate(a.openingDate, { day: 'numeric', month: 'short', year: 'numeric' })}</small></li>`;

  return html`
    <header class="top"><h1>Conti</h1><div class="row">${selectButton('conti')}
      ${open.length > 1 ? html`<button class="quiet" data-open="transfer">${icon('transfer')} Trasferimento</button>` : ''}
      <button class="primary" data-open="account">${icon('add')} Nuovo conto</button></div></header>
    ${selectionBar('conti')}
    ${accounts.length ? '' : html`<div class="empty"><p>Crea il primo conto con il saldo che ha oggi. Da quel momento ogni spesa e ogni entrata che aggiungi si collega al conto, e il saldo si aggiorna da solo. Con più conti scegli tu quale, ogni volta.</p></div>`}
    ${open.length ? html`<div class="tile hero"><h2>Totale dei conti a oggi</h2><p>${formatEuro(open.reduce((sum, a) => sum + a.balance, 0))}</p>
      <small>I movimenti con data futura si contano dal loro giorno</small></div>
    <ul class="accounts">${open.map(card)}</ul>` : ''}
    ${open.some((a) => a.type === 'credito') ? html`<p class="muted">Carta di credito: registra ogni spesa sulla carta. Quando la banca addebita il totale, aggiungi un trasferimento dal conto alla carta: così la spesa non si conta due volte.</p>` : ''}
    ${transfers.length ? html`<section class="card"><h2>Trasferimenti</h2><ul class="movements">${transfers.map((t) => html`<li>
      <span class="what"><b>${t.source} → ${t.target}</b><small>${t.note ? `${t.note} · ` : ''}${localDate(t.date, { day: 'numeric', month: 'short', year: 'numeric' })}</small></span>
      <span class="amount">${formatEuro(t.cents)}</span>
      <button class="square" data-open="removeTransfer" data-id="${t.id}" aria-label="Elimina trasferimento ${t.source} ${t.target}" title="Elimina">${icon('remove')}</button></li>`)}</ul></section>` : ''}
    ${closed.length ? html`<section class="card"><h2>Conti archiviati</h2><p class="muted">Non contano nel totale e non compaiono quando aggiungi un movimento.</p><ul class="movements">${closed.map((a) => html`<li>
      <span class="what"><b>${a.name}</b></span><span class="amount">${formatEuro(a.balance)}</span>
      ${picked ? pickBox(a, a.name) : html`<button class="quiet" data-act="archiveAccount" data-id="${a.id}" data-value="false">Riattiva</button>${removeAccountButton(a)}`}</li>`)}</ul></section>` : ''}`;
}

/** Solo su iPhone: le pagine che non sono nel menù in basso. */
const backToMore = () => (PHONE ? html`<a class="back" href="#/altro" aria-label="Torna ad Altro" title="Torna ad Altro">${icon('back')}</a>` : '');
const MORE = [['scontrini', 'Una foto e l\'importo della spesa'], ['budget', 'Un tetto alle spese di ogni mese'], ['ricorrenti', 'Affitto, abbonamenti, stipendio'], ['obiettivi', 'Quanto mettere da parte, e per quando'],
  ['analisi', 'Un anno intero, mese per mese'], ['categorie', 'Nomi, icone, colori e sottocategorie'], ['impostazioni', 'Dispositivi collegati, PIN e aspetto']];
function morePage() {
  return html`<header class="top"><h1>Altro</h1></header>
    <section class="card"><ul class="movements more">${MORE.map(([route, text]) => {
      const { label, icon: symbol } = MENU.find((item) => item.route === route);
      return html`<li><a href="#/${route}"><span class="badge">${icon(symbol)}</span><span class="what"><b>${label}</b><small>${text}</small></span>${icon('next')}</a></li>`;
    })}</ul></section>`;
}

const backToSettings = () => html`<a class="back" href="#/impostazioni" aria-label="Torna a Impostazioni" title="Torna a Impostazioni">${icon('back')}</a>`;

function categoriesPage() {
  const row = (c) => html`<li class="${c.archived ? 'archived' : ''}">${badge(c)}
    <span class="what"><b>${c.name}</b>${c.archived ? html`<small>Archiviata</small>` : html`<span class="chips">
      ${c.subs.map((s) => html`<button class="chip ${s.archived ? 'archived' : ''}" data-open="subcategory" data-id="${s.id}" data-parent="${c.id}">${s.name}${s.archived ? ' (archiviata)' : ''}</button>`)}
      <button class="chip add" data-open="subcategory" data-parent="${c.id}" aria-label="Aggiungi sottocategoria a ${c.name}">+ Sottocategoria</button></span>`}</span>
    <span class="actions"><button class="square" data-open="category" data-id="${c.id}" aria-label="Modifica ${c.name}" title="Modifica">${icon('edit')}</button>
      ${c.archived ? html`<button class="quiet" data-act="archiveCategory" data-id="${c.id}" data-value="false">Riattiva</button>`
        : html`<button class="square" data-act="archiveCategory" data-id="${c.id}" data-value="true" aria-label="Archivia ${c.name}" title="Archivia">${icon('archive')}</button>`}</span></li>`;
  return html`
    <header class="top">${PHONE ? backToMore() : backToSettings()}<h1>Categorie</h1><button class="primary" data-open="category">${icon('add')} Nuova categoria</button></header>
    <p class="muted">Archiviare toglie una voce dalle scelte, ma i movimenti già registrati restano.</p>
    ${[['spesa', 'Spese'], ['entrata', 'Entrate'], ['risparmio', 'Risparmi']].map(([kind, label]) => html`
      <section class="card"><h2>${label}</h2><ul class="movements">${categories.filter((c) => c.kind === kind).map(row)}</ul></section>`)}`;
}

/** Collegamento con gli altri dispositivi. Lo scambio sta in share.js. */
function shareSection({ connected, last, problem, pending, notes }) {
  if (!connected) {
    return html`<section class="card narrow"><h2>Dispositivi collegati</h2>
      <p>Usa gli stessi dati su computer e iPhone. Passano dal tuo Dropbox in un file cifrato, che si apre solo con un codice che resta a te.</p>
      <div class="row"><button class="primary" data-open="share">Collega questo ${PHONE ? 'iPhone' : 'computer'}</button></div></section>`;
  }
  const time = new Date(last);
  const when = `${isoDate(time) === today() ? 'oggi' : localDate(isoDate(time), { day: 'numeric', month: 'long' })} alle ${time.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
  return html`<section class="card narrow"><h2>Dispositivi collegati</h2>
    <p>Collegato. Ultimo scambio riuscito: ${when}.${pending ? html` <b>${plural(pending, 'modifica da inviare', 'modifiche da inviare')}.</b>` : ''}</p>
    ${problem ? html`<p class="${problem.kind === 'rete' ? 'muted' : 'error'}" role="alert">${problem.text}</p>` : ''}
    <p class="muted">Le modifiche partono da sole dopo qualche secondo e arrivano quando apri l'app sull'altro dispositivo. PIN, tema e foto degli scontrini restano su ogni dispositivo.</p>
    <div class="row"><button class="primary" data-sync>Sincronizza ora</button>
      ${problem?.kind === 'accesso' ? html`<button class="quiet" data-open="share">Rientra in Dropbox</button>` : ''}
      ${notes.length ? html`<button class="quiet" data-open="shareNotes">Modifiche da controllare</button>` : ''}
      <button class="quiet" data-open="shareCode">Mostra il codice</button><button class="quiet" data-open="shareStop">Scollega</button></div></section>`;
}

async function settings() {
  const { theme, dataFile, hasPin, backup, sync } = await api.settings();
  const dayName = (day) => localDate(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return html`
    <header class="top">${backToMore()}<h1>Impostazioni</h1></header>
    <section class="card narrow"><h2>Aspetto</h2>
      <div class="segmented" role="group" aria-label="Tema">${[['system', 'Sistema'], ['light', 'Chiaro'], ['dark', 'Scuro']].map(([value, label]) => html`
        <button data-theme="${value}" aria-pressed="${value === theme}">${label}</button>`)}</div></section>
    ${shareSection(sync)}
    ${PHONE ? '' : html`<section class="card narrow"><h2>Categorie</h2><p>Nomi, icone, colori e sottocategorie.</p><a href="#/categorie">Gestisci le categorie</a></section>
    <section class="card narrow"><h2>Importa da file</h2><p>Uno storico tenuto in Excel o l'estratto conto della banca.</p><a href="#/importa">Importa da Excel o CSV</a></section>`}
    <section class="card narrow"><h2>PIN all'apertura</h2>
      <p>${hasPin ? `Attivo: l'app lo chiede a ogni apertura${PHONE ? ' e quando torni dopo più di un minuto' : ''}.` : 'Non attivo.'}</p>
      <p class="muted">Ferma chi curiosa nell'app, ma non cifra il file dei dati. Quando lo scegli ricevi un codice di recupero, da conservare: se l'hai perso, cambia il PIN e ne avrai uno nuovo.</p>
      <div class="row"><button class="primary" data-open="pin" data-mode="set">${hasPin ? 'Cambia PIN' : 'Imposta PIN'}</button>
        ${hasPin ? html`<button class="quiet" data-open="pin" data-mode="remove">Togli PIN</button>` : ''}</div></section>
    ${PHONE ? html`<section class="card narrow"><h2>I tuoi dati</h2><p>${sync.connected ? 'Sono su questo iPhone e, cifrati, nel tuo Dropbox. Se elimini l\'app dalla schermata Home, li ritrovi collegandola di nuovo con il codice.' : 'Restano solo su questo iPhone. Se elimini l\'app dalla schermata Home, spariscono.'}</p></section>` : html`<section class="card narrow"><h2>Copie di sicurezza</h2>
      ${backup.dir ? html`<p>Una copia al giorno, quando chiudi l'app. Restano le ultime 30, in questa cartella:</p><code>${backup.dir}</code>
        <p>${backup.days.length ? `Ultima copia: ${dayName(backup.days[0])}.` : 'Nessuna copia, per ora.'}</p>`
        : html`<p>Scegli una cartella fuori da questo computer, per esempio un cloud personale o una chiavetta. L'app ci salverà una copia al giorno.</p>`}
      ${backup.error ? html`<p class="error" role="alert">Copia non riuscita: ${backup.error}</p>` : ''}
      <p class="muted">Le copie non sono cifrate: chi apre quella cartella può leggerle.</p>
      <div class="row"><button class="${backup.dir ? 'quiet' : 'primary'}" data-act="chooseBackupDir">${backup.dir ? 'Cambia cartella' : 'Scegli cartella'}</button>
        ${backup.dir ? html`<button class="primary" data-act="backupNow" data-done="Copia salvata">Fai una copia ora</button>` : ''}
        ${backup.days.length ? html`<button class="quiet" data-open="restore">Ripristina una copia</button>` : ''}</div></section>
    <section class="card narrow"><h2>I tuoi dati</h2><p>Restano su questo computer, in questo file:</p><code>${dataFile}</code></section>`}`;
}

/* ---------- Analisi ---------- */

const change = (cents) => (cents === null ? '—' : `${cents > 0 ? '+' : ''}${formatEuro(cents)}`);

function yearChart(months, year) {
  const { y, ticks } = scale([0, ...months.flatMap((m) => [m.income, m.expenses])]);
  const zero = y(0);
  const bar = (name, cents) => html`<i class="${name}" style="top:${Math.min(y(cents), zero)}%; height:${Math.abs(zero - y(cents))}%"></i>`;
  const all = Array.from({ length: 12 }, (_, i) => {
    const month = String(i + 1).padStart(2, '0');
    return months.find((m) => m.month === month) ?? { month };
  });
  return html`<p class="legend"><span><i class="income"></i>Entrate</span><span><i class="expense"></i>Spese</span></p>
    <div class="line-chart" role="img" aria-label="Entrate e spese di ogni mese del ${year}. Gli stessi numeri sono nella tabella Mese per mese.">${ticks}
      <div class="plot">${all.map((m, i) => html`<div class="pair ${i < 6 ? '' : 'left'}">${m.income === undefined ? '' : html`${bar('income', m.income)}${bar('expense', m.expenses)}
        <span class="tip"><b>${monthName(`${year}-${m.month}`)}</b><br>Entrate ${formatEuro(m.income)}<br>Spese ${formatEuro(m.expenses)}<br>Saldo ${formatEuro(m.balance)}</span>`}
        <small>${localDate(`${year}-${m.month}-01`, { month: 'short' })}</small></div>`)}</div></div>`;
}

async function analysisPage() {
  const { year } = state;
  const [movements, previous] = await Promise.all([api.year(year), api.year(year - 1)]);
  const thisYear = Number(today().slice(0, 4));
  const header = html`<header class="top">${backToMore()}<h1>Analisi</h1><div class="month-picker">
    <button class="square" data-year="${year - 1}" aria-label="Anno precedente">${icon('previous')}</button><strong aria-live="polite">${year}</strong>
    <button class="square" data-year="${year + 1}" aria-label="Anno successivo">${icon('next')}</button>
    ${year === thisYear ? '' : html`<button class="quiet" data-year="${thisYear}">Anno attuale</button>`}</div></header>`;
  if (!movements.length) return html`${header}${empty(`Nessun movimento nel ${year}.`)}`;
  const { months, sum, ranking, common, now, then } = yearSummary(movements, previous, today());
  const compared = common.length > 0;
  const period = compared && new Intl.ListFormat('it').format(common.map((m) => localDate(`${year}-${m}-01`, { month: 'long' })));
  const than = (key) => (compared ? html`<small>${change(now[key] - then[key])} rispetto al ${year - 1}</small>` : '');
  const saved = months.some((m) => m.savings);

  return html`${header}
    <section class="tiles" aria-label="Riepilogo del ${year}">
      <div class="tile hero"><h2>Saldo del ${year}</h2><p>${formatEuro(sum.balance)}</p><small>${sum.savings ? `Disponibile, tolti i risparmi: ${formatEuro(sum.available)}` : 'Entrate meno spese'}</small></div>
      <div class="tile"><h2>Entrate</h2><p>${formatEuro(sum.income)}</p>${than('income')}</div>
      <div class="tile"><h2>Spese</h2><p>${formatEuro(sum.expenses)}</p>${than('expenses')}</div>
      <div class="tile"><h2>Tasso di risparmio</h2><p>${percent(sum.balance, sum.income)}</p><small>Saldo diviso entrate</small></div>
    </section>
    ${compared ? html`<p class="muted">Confronto con il ${year - 1} sui mesi presenti in entrambi gli anni: ${period}${year === thisYear ? ', fino al giorno di oggi' : ''}.</p>` : ''}
    <section class="card"><h2>Entrate e spese</h2>${yearChart(months, year)}</section>
    <section class="card"><h2>Classifica delle spese</h2>
      ${ranking.length ? html`<div class="plan-scroll"><table class="plan numbers"><thead><tr><th scope="col">Categoria</th><th scope="col" class="wide"></th><th scope="col">Totale</th><th scope="col">Quota</th><th scope="col">Media al mese</th>
          ${compared ? html`<th scope="col">Rispetto al ${year - 1}</th>` : ''}</tr></thead>
        <tbody>${ranking.map((r) => { const c = categories.find((item) => item.id === r.categoryId); return html`<tr><th scope="row">${c.icon} ${c.name}</th>
          <td class="wide"><span class="bar" style="width:${(r.total / ranking[0].total) * 100}%"></span></td><td>${formatEuro(r.total)}</td><td>${percent(r.total, sum.expenses)}</td><td>${formatEuro(r.average)}</td>
          ${compared ? html`<td>${change(r.change)}</td>` : ''}</tr>`; })}</tbody></table></div>
        <p class="muted">${months.length === 1 ? 'Media su 1 mese con movimenti.' : `Media sui ${months.length} mesi con movimenti.`}</p>` : html`<p class="muted">Nessuna spesa nel ${year}.</p>`}</section>
    <section class="card"><h2>Mese per mese</h2><div class="plan-scroll"><table class="plan numbers"><thead><tr>${['Mese', 'Entrate', 'Spese', saved && 'Risparmi', 'Saldo'].filter(Boolean).map((name) => html`<th scope="col">${name}</th>`)}</tr></thead>
      <tbody>${[...months.map((m) => [monthName(`${year}-${m.month}`), m]), ['Totale', sum]].map(([name, m]) => html`<tr><th scope="row">${name}</th><td>${formatEuro(m.income)}</td><td>${formatEuro(m.expenses)}</td>
        ${saved ? html`<td>${formatEuro(m.savings)}</td>` : ''}<td>${formatEuro(m.balance)}</td></tr>`)}</tbody></table></div></section>`;
}

/* ---------- Scontrini ---------- */

const picture = (base64, text) => html`<img src="data:image/jpeg;base64,${base64}" alt="${text}">`;
const receiptCategories = (selected) => html`<option value="">Scegli…</option>${options(active(categories).filter((c) => c.kind === 'spesa'), selected)}`;

async function receiptsPage() {
  const header = html`<header class="top">${backToMore()}<h1>Scontrini</h1></header>`;
  if (scan) return html`${header}${await receiptForm()}`;
  if (PHONE) return html`${header}
    <section class="card"><h2>Aggiungi uno scontrino</h2><p>Scatta una foto diritta, da vicino e con buona luce. Leggo totale, data e negozio; tu controlli.</p>
      <label class="primary file-button">${icon('camera')} Scatta o scegli una foto<input type="file" accept="image/*" data-scan-file></label>
      <p class="muted">La lettura avviene sull'iPhone: la foto non viene inviata a nessuno. Se la conservi resta solo su questo iPhone, senza copie: sul computer arriva la spesa, non la foto.</p></section>`;
  const { dir, files, total, error } = await api.receipts();
  const photoButton = html`<label class="${dir ? 'quiet' : 'primary'} file-button">Scegli una foto<input type="file" accept="image/*,.heic,.heif" data-scan-file></label>`;
  return html`${header}
    <section class="card narrow"><h2>${dir ? 'Cartella delle foto' : 'Leggi uno scontrino'}</h2>
      ${dir ? html`<code>${dir}</code>` : html`<p>Scegli una foto già sul computer. Oppure collega una cartella del tuo cloud personale: le foto che ci salvi dal telefono compaiono qui.</p>`}
      ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
      <p class="muted">La lettura avviene su questo computer: la foto non viene inviata a nessuno. Le foto originali non vengono spostate né cancellate.</p>
      <div class="row">${photoButton}<button class="quiet" data-act="chooseReceiptsDir">${dir ? 'Cambia cartella' : 'Collega una cartella'}</button></div></section>
    ${dir && !error ? html`<section class="card narrow"><h2>${total ? `Da leggere: ${total}` : 'Nessuna foto da leggere'}</h2>
      ${files.length ? html`<ul class="movements">${files.map((f) => html`<li><span class="what"><b>${f.name}</b><small>${new Date(f.time).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' })}</small></span>
        <button class="quiet" data-act="skipReceipt" data-value="${JSON.stringify(f.key)}" data-done="Foto ignorata" aria-label="Ignora ${f.name}">Ignora</button>
        <button class="primary" data-scan="${f.name}" aria-label="Leggi ${f.name}">Leggi</button></li>`)}</ul>${total > files.length ? html`<p class="muted">Qui vedi le ${files.length} più recenti.</p>` : ''}`
        : html`<p class="muted">Quando salvi una foto nella cartella, riapri questa pagina.</p>`}</section>` : ''}`;
}

async function receiptForm() {
  const { movements, rules } = await api.importContext();
  const known = new Map([...rulesFromHistory(movements), ...rules.map((r) => [r.key, r.categoryId])]);
  const row = { date: scan.date ?? today(), cents: -(scan.cents ?? 0), signed: true, label: '', note: scan.shop, monthly: false };
  const proposed = scan.shop ? groupRows([row], categories, known)[0].choice : null;
  const category = categories.find((c) => c.id === (scan.categoryId ?? proposed) && c.kind === 'spesa');
  const found = scan.cents && findReceiptTwin(scan, movements);
  const absent = [!scan.cents && 'il totale', !scan.date && 'la data', !scan.shop && 'il negozio'].filter(Boolean);
  return html`<div class="columns">
    <form class="card" data-form="receipt" novalidate><h2>Controlla e salva</h2>
      ${absent.length ? html`<p class="notice">Non ho trovato ${new Intl.ListFormat('it').format(absent)}: guarda la foto e completa.</p>` : ''}
      ${found ? html`<div class="notice" id="twin"><b>${found.sure ? 'Già aggiunto.' : 'Forse già aggiunto.'}</b> ${await twinDetails(found)}</div>` : ''}
      <div class="row"><div class="field big"><label for="amount">Totale in euro</label>
          <input id="amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${scan.cents ? formatPlain(scan.cents) : ''}"></div></div>
      <div class="row">${dateField('Data', scan.date ?? today())}
        <div class="field grow"><label for="note">Negozio</label><input id="note" name="note" maxlength="200" autocomplete="off" value="${scan.shop}"></div></div>
      <div class="row"><div class="field"><label for="receipt-category">Categoria</label><select id="receipt-category" name="category">${receiptCategories(category?.id)}</select></div>
        <div id="subcategory-slot">${subcategoryField(category?.id)}</div>${accountField('spesa')}</div>
      <div id="parts"></div>
      <div class="row"><button type="button" class="quiet" data-add-part>Dividi tra più categorie</button><span class="muted" id="rest" role="status"></span></div>
      <label class="sheet-item"><input type="checkbox" name="keep" ${PHONE ? 'checked' : ''}> Conserva la foto ${PHONE ? 'su questo iPhone' : 'nell\'app'}</label>
      <p class="error" role="alert"></p>
      <div class="row save-row"><button class="primary">Salva spesa</button><button type="button" class="quiet" data-cancel-scan>Annulla</button></div></form>
    <section class="card receipt-photo"><h2>Foto</h2>${picture(scan.image, 'Scontrino letto')}</section></div>`;
}

/** Dove si trova la spesa già presente, con i pulsanti per aprirla o collegarle la foto. */
async function twinDetails({ twin, reason }) {
  const ids = twin.ids ?? [twin.id];
  const origin = twin.receiptId ? 'aggiunta da uno scontrino' : twin.importFile ? `importata dal file ${twin.importFile}` : 'scritta nell\'app';
  return html`${reason} Si trova nello Storico di ${monthName(twin.date.slice(0, 7)).toLowerCase()}, ${origin}${ids.length > 1 ? ' e divisa in più parti' : ''}:
    ${movementList(await Promise.all(ids.map((id) => api.movement(id))))}
    <div class="row"><button type="button" class="quiet" data-show="${ids.join()}" data-date="${twin.date}">Vedi nello Storico</button>
      ${twin.photo ? '' : html`<button type="button" class="quiet" data-link-receipt="${twin.id}">Collega la foto a questa spesa</button>`}</div>`;
}

/** Tiene ciò che è stato corretto nel modulo: tornando agli Scontrini si ritrova. */
function keepScan() {
  const fields = document.querySelector('[data-form=receipt]')?.elements;
  if (scan && fields) Object.assign(scan, { cents: parseAmount(fields.amount.value), date: fields.date.value || null, shop: fields.note.value, categoryId: Number(fields.category.value) || undefined });
}

const partRow = () => html`<div class="row part"><div class="field"><label>Importo<input name="partAmount" inputmode="decimal" autocomplete="off" placeholder="0,00"></label></div>
  <div class="field"><label>Categoria<select name="partCategory">${receiptCategories()}</select></label></div>
  <button type="button" class="square" data-remove-part aria-label="Togli questa parte" title="Togli">${icon('remove')}</button></div>`;

/** Mostra quanto resta alla prima categoria mentre si divide. */
function showRest() {
  const parts = [...page.querySelectorAll('.part [name=partAmount]')];
  const rest = (parseAmount(page.querySelector('#amount').value) ?? 0) - parts.reduce((sum, field) => sum + (parseAmount(field.value) ?? 0), 0);
  page.querySelector('#rest').textContent = parts.length ? `Alla prima categoria restano ${formatEuro(rest)}` : '';
}

let scanning = false;
async function startScan(name, bytes) {
  if (scanning) return;
  scanning = true;
  notify('Leggo la foto…');
  try {
    const { id, words, found, image } = await api.readReceipt(name, bytes);
    scan = { id, image, ...(found ?? readReceipt(words, today())) }; // L'iPhone cerca i dati mentre legge.
    notify(scan.cents ? 'Foto letta: controlla i dati' : 'Foto letta, ma manca il totale');
  } finally {
    scanning = false;
  }
  if (currentRoute()[0] === 'scontrini' && !document.querySelector('#menu').hidden) await render({ focus: '#amount' });
  page.scrollTop = 0;
}

async function saveReceipt(v) {
  const parts = [...page.querySelectorAll('.part')].map((part) => ({
    cents: need(parseAmount(part.querySelector('[name=partAmount]').value), 'Scrivi un importo valido per ogni parte.'),
    categoryId: need(Number(part.querySelector('[name=partCategory]').value) || null, 'Scegli una categoria per ogni parte.'),
  }));
  const categoryId = need(Number(v.category) || null, 'Scegli una categoria.');
  if (!v.date) throw new Error('Scegli una data valida.');
  const shared = { date: v.date, note: v.note, accountId: Number(v.account) || null };
  const movements = splitReceipt(amountOf(v), categoryId, parts).map((m, i) => ({ ...shared, ...m, subcategoryId: i ? null : Number(v.subcategory) || null }));
  await api.saveReceipt({ id: scan.id, keep: Boolean(v.keep), movements });
  scan = null;
  state.month = v.date.slice(0, 7);
}

/* ---------- Importa da file ---------- */

const plural = (n, one, many) => `${n.toLocaleString('it-IT')} ${n === 1 ? one : many}`;
const MONEY_SIGN = [['negative', 'Con il meno sono spese'], ['positive', 'Senza il meno sono spese'], ['category', 'Lo decide la categoria']];
const COLUMN_ROLES = [['date', 'Data'], ['amount', 'Importo'], ['income', 'Entrate'], ['expense', 'Uscite'], ['direction', 'Entrata o uscita'], ['category', 'Categoria'], ['description', 'Descrizione']];

/** Dal file e dalle scelte fatte finora ricava fogli, abbinamenti e righe pronte. */
function prepareImport({ movements, rules }) {
  const sheets = readFile(draft.file, draft.wanted);
  const rows = sheets.filter((s) => s.include).flatMap((s) => s.rows.map((row, n) => ({ ...row, id: `${n}|${s.name}` })));
  const known = new Map([...rulesFromHistory(movements), ...rules.map((r) => [r.key, r.categoryId])]);
  const groups = groupRows(rows, categories, known).map((g) => ({ ...g, choice: draft.choices.get(g.key) ?? g.choice }));
  const byKey = new Map(groups.map((g) => [g.key, g.choice]));
  const kindOf = (choice) => (String(choice).startsWith('nuova-') ? choice.slice(6) : categories.find((c) => c.id === choice)?.kind);
  for (const row of rows) {
    const choice = byKey.get(ruleKey(row));
    Object.assign(row, { choice, categoryId: choice, kind: kindOf(choice) });
  }
  const duplicates = findDuplicates(rows.filter((row) => row.kind), movements);
  for (const row of rows) {
    row.reason = duplicates.get(row);
    row.picked = row.choice !== 'ignora' && (draft.picked.get(row.id) ?? !row.reason);
  }
  return { sheets, groups, rows: rows.toSorted((a, b) => a.date.localeCompare(b.date)), missing: groups.filter((g) => !g.choice) };
}

function sheetItem(s) {
  const wanted = draft.wanted[s.name] ?? {};
  const [first, last] = [s.rows.reduce((d, r) => (r.date < d ? r.date : d), '9'), s.rows.reduce((d, r) => (r.date > d ? r.date : d), '0')].map((d) => d.slice(0, 7));
  const format = s.kind === 'list' ? 'Elenco' : s.rows[0]?.monthly ? 'Tabella con i totali di ogni mese' : 'Tabella giorno per giorno';
  const what = s.rows.length ? `${format} · ${plural(s.rows.length, 'movimento', 'movimenti')} · ${first === last ? shortMonth(first) : `da ${shortMonth(first)} a ${shortMonth(last)}`}`
    : s.problem === 'year' ? 'Manca l\'anno: scrivilo qui accanto' : s.problem === 'month' ? 'Non capisco il mese: scrivilo nel nome del foglio, per esempio "Ottobre 2026", e scegli di nuovo il file'
      : s.kind === 'list' || s.skipped ? 'Non riesco a leggere le righe: controlla le colonne' : 'Nessun movimento trovato';
  const lines = s.skippedRows?.slice(0, 8).join(', ');
  return html`<li><label class="sheet-item"><input type="checkbox" data-import="include" data-sheet="${s.name}" ${s.include ? 'checked' : ''} ${s.rows.length ? '' : 'disabled'}>
      <span class="what"><b>${s.name}</b><small>${what}${s.reason ? `. ${s.reason}` : ''}</small>
        ${s.excluded.length ? html`<small>Righe di totali escluse: ${s.excluded.slice(0, 6).join(', ')}${s.excluded.length > 6 ? '…' : ''}</small>` : ''}
        ${s.skipped && s.rows.length ? html`<small class="error">${plural(s.skipped, 'riga non letta', 'righe non lette')}${lines ? ` (${lines}${s.skipped > 8 ? '…' : ''})` : ''}</small>` : ''}</span></label>
    ${s.problem === 'year' || wanted.year ? html`<div class="field"><label for="year-${s.name}">Anno</label>
      <input id="year-${s.name}" class="short" inputmode="numeric" maxlength="4" data-import="year" data-sheet="${s.name}" value="${wanted.year}"></div>` : ''}
    ${s.kind === 'list' ? html`<details data-key="colonne-${s.name}" ${draft.open.has(`colonne-${s.name}`) ? 'open' : ''}><summary>Colonne</summary><div class="row">
      ${COLUMN_ROLES.map(([role, label]) => html`<div class="field"><label for="${role}-${s.name}">${label}</label><select id="${role}-${s.name}" data-import="column" data-sheet="${s.name}" data-role="${role}">
        ${pairs([['', 'Nessuna'], ...s.names.map((name, c) => [String(c), name])], s.columns[role])}</select></div>`)}
      ${s.sign ? html`<div class="field"><label for="sign-${s.name}">Segno degli importi</label><select id="sign-${s.name}" data-import="sign" data-sheet="${s.name}">${pairs(MONEY_SIGN, s.sign)}</select></div>` : ''}
    </div></details>` : ''}</li>`;
}

const importChoices = (selected) => html`<option value="">Scegli…</option>
  ${[['spesa', 'Spese'], ['entrata', 'Entrate'], ['risparmio', 'Risparmi']].map(([kind, label]) => html`<optgroup label="${label}">${options(active(categories).filter((c) => c.kind === kind), selected)}</optgroup>`)}
  <optgroup label="Altro">${pairs([['nuova-spesa', 'Crea come nuova spesa'], ['nuova-entrata', 'Crea come nuova entrata'], ['ignora', 'Non importare']], selected)}</optgroup>`;

const groupItem = (g) => html`<li><span class="what"><b>${capital(g.name)}</b><small>${plural(g.count, 'movimento', 'movimenti')} · ${formatEuro(g.cents)}${g.example && g.example !== g.name ? ` · ${g.example.slice(0, 70)}` : ''}</small></span>
  <select data-import="choice" data-key="${g.key}" aria-label="Categoria per ${g.name}" class="${g.choice ? '' : 'missing'}">${importChoices(g.choice)}</select></li>`;

function importPreview(rows) {
  const months = Map.groupBy(rows, (row) => row.date.slice(0, 7));
  const sum = (list, kind) => list.filter((r) => r.kind === kind).reduce((total, r) => total + storedCents(r, r.kind), 0);
  const name = (row) => row.label || row.note || 'Senza descrizione';
  return html`<div class="plan-scroll"><table class="plan numbers"><thead><tr>${['Mese', 'Entrate nel file', 'Spese nel file', 'Risparmi nel file', 'Già presenti', 'Da importare'].map((h) => html`<th scope="col">${h}</th>`)}</tr></thead>
    <tbody>${[...months].map(([month, list]) => html`<tr><th scope="row">${capital(shortMonth(month))}</th><td>${formatEuro(sum(list, 'entrata'))}</td><td>${formatEuro(sum(list, 'spesa'))}</td>
      <td>${formatEuro(sum(list, 'risparmio'))}</td><td>${list.filter((r) => r.reason).length}</td><td>${list.filter((r) => r.picked).length}</td></tr>`)}</tbody></table></div>
    ${[...months].map(([month, list]) => html`<details data-key="mese-${month}" ${draft.open.has(`mese-${month}`) ? 'open' : ''}><summary>Movimenti di ${monthName(month).toLowerCase()}</summary>
      ${draft.open.has(`mese-${month}`) ? html`<ul class="movements">${list.map((row) => html`<li><label class="sheet-item">
        <input type="checkbox" data-import="picked" data-row="${row.id}" ${row.picked ? 'checked' : ''} ${row.choice === 'ignora' ? 'disabled' : ''}>
        <span class="what"><b>${name(row)}</b><small>${[localDate(row.date, { day: 'numeric', month: 'short' }), categories.find((c) => c.id === row.choice)?.name ?? (row.choice === 'ignora' ? 'Non importare' : row.kind ? 'Nuova categoria' : 'Categoria da scegliere'), row.reason].filter(Boolean).join(' · ')}</small></span>
        ${row.kind ? amount({ kind: row.kind, cents: storedCents(row, row.kind) }) : html`<span class="amount">${formatEuro(row.cents)}</span>`}</label></li>`)}</ul>` : ''}</details>`)}`;
}

const fileButton = (label, tone) => html`<label class="${tone} file-button">${label}<input type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt" data-import="file"></label>`;

async function importPage() {
  const context = await api.importContext();
  const header = html`<header class="top">${backToSettings()}<h1>Importa da file</h1>${draft ? html`<div>${fileButton('Cambia file', 'quiet')}<button class="quiet" data-cancel-import>Annulla</button></div>` : ''}</header>`;
  if (!draft) {
    return html`${header}<section class="card narrow"><h2>Scegli un file</h2>
        <p>Va bene uno storico tenuto in Excel, come elenco o come tabella con giorni o mesi, oppure l'estratto conto scaricato dalla banca (.xlsx o .csv). Il file non viene modificato.</p>
        <p class="muted">Prima di salvare vedrai che cosa ho capito e potrai correggerlo.</p>${fileButton('Scegli il file', 'primary')}</section>
      ${context.imports.length ? html`<section class="card narrow"><h2>Importazioni fatte</h2><ul class="movements">${context.imports.map((i) => html`<li>
        <span class="what"><b>${i.file}</b><small>${localDate(i.date, { day: 'numeric', month: 'long', year: 'numeric' })} · ${plural(i.count, 'movimento', 'movimenti')}</small></span>
        <button class="quiet" data-open="undoImport" data-id="${i.id}" data-count="${i.count}">Annulla importazione</button></li>`)}</ul></section>` : ''}`;
  }
  const { sheets, groups, rows, missing } = prepareImport(context);
  const sure = groups.filter((g) => g.sure && !draft.choices.has(g.key));
  const check = groups.filter((g) => !sure.includes(g)).sort((a, b) => Number(Boolean(a.choice)) - Number(Boolean(b.choice)));
  const picked = rows.filter((r) => r.picked);
  const blocked = missing.length > 0 || !picked.length;
  return html`${header}
    <section class="card"><h2>1. Che cosa ho trovato in ${draft.file.name}</h2><ul class="movements sheets">${sheets.map(sheetItem)}</ul>
      ${active(accounts).length ? html`<div class="field narrow-field"><label for="import-account">Conto dei movimenti</label><select id="import-account" data-import="account"><option value="">Senza conto</option>${options(active(accounts), draft.account)}</select></div>` : ''}</section>
    ${groups.length ? html`<section class="card"><h2>2. Categorie</h2>
      ${check.length ? html`<p>Controlla gli abbinamenti proposti${missing.length ? html`: <b class="error">${plural(missing.length, 'è da scegliere', 'sono da scegliere')}</b>` : ''}. L'app li ricorderà per il prossimo file.</p>
        ${missing.length > 1 ? html`<div class="field narrow-field"><label for="import-rest">Metti tutte quelle da scegliere in</label><select id="import-rest" data-import="rest">${importChoices()}</select></div>` : ''}
        <ul class="movements">${check.map(groupItem)}</ul>` : html`<p>Tutte riconosciute.</p>`}
      ${sure.length ? html`<details data-key="sicure" ${draft.open.has('sicure') ? 'open' : ''}><summary>${plural(sure.length, 'già abbinata', 'già abbinate')}</summary><ul class="movements">${sure.map(groupItem)}</ul></details>` : ''}</section>
    <section class="card"><h2>3. Controlla i totali con il tuo file</h2>${importPreview(rows)}
      <div class="row save-row"><button class="primary" data-run-import ${blocked ? 'disabled' : ''}>${missing.length ? `Prima scegli le categorie mancanti (${missing.length})` : picked.length ? `Importa ${plural(picked.length, 'movimento', 'movimenti')}` : 'Niente da importare'}</button>
        ${rows.length > picked.length ? html`<span class="muted">${plural(rows.length - picked.length, 'riga esclusa', 'righe escluse')}: già presenti o da non importare.</span>` : ''}</div></section>` : ''}`;
}

const startImport = async (file) => {
  const read = await api.readSpreadsheet(file.name, new Uint8Array(await file.arrayBuffer()));
  draft = { file: read, wanted: {}, choices: new Map(), picked: new Map(), open: new Set(), account: '' };
};
const correctSheet = ({ dataset: { sheet } }, change) => {
  draft.wanted[sheet] = { ...draft.wanted[sheet], ...change };
  draft.picked.clear(); // Le righe possono essere cambiate: vecchie spunte finirebbero su righe diverse.
};
const choiceOf = (value) => (/^\d+$/.test(value) ? Number(value) : value || null);

const IMPORT = {
  file: (field) => field.files[0] && startImport(field.files[0]),
  include: (field) => correctSheet(field, { include: field.checked }),
  year: (field) => { if (/^20\d\d$/.test(field.value)) correctSheet(field, { year: Number(field.value) }); else throw new Error('Scrivi un anno di quattro cifre, per esempio 2026.'); },
  sign: (field) => correctSheet(field, { sign: field.value }),
  column: (field) => {
    const { sheet, role } = field.dataset;
    correctSheet(field, { columns: { ...draft.wanted[sheet]?.columns, [role]: field.value === '' ? null : Number(field.value) } });
  },
  account: (field) => { draft.account = field.value; },
  choice: (field) => { draft.choices.set(field.dataset.key, choiceOf(field.value)); },
  async rest(field) {
    for (const g of prepareImport(await api.importContext()).missing) draft.choices.set(g.key, choiceOf(field.value));
  },
  picked: (field) => { draft.picked.set(field.dataset.row, field.checked); },
};

async function runImport() {
  const { groups, rows } = prepareImport(await api.importContext());
  const fresh = groups.filter((g) => String(g.choice).startsWith('nuova-') && rows.some((r) => r.picked && ruleKey(r) === g.key));
  const reference = (key, choice) => (typeof choice === 'number' ? choice : { created: fresh.findIndex((g) => g.key === key) });
  const picked = rows.filter((r) => r.picked);
  await api.importMovements({
    file: draft.file.name, date: today(), accountId: Number(draft.account) || null,
    created: fresh.map((g) => ({ name: capital(g.name), kind: g.choice.slice(6) })),
    rows: picked.map((r) => ({ date: r.date, cents: storedCents(r, r.kind), note: r.note, category: reference(ruleKey(r), r.choice) })),
    rules: groups.filter((g) => !g.key.endsWith(':') && (typeof g.choice === 'number' || g.choice === 'ignora' || fresh.includes(g)))
      .map((g) => ({ key: g.key, category: g.choice === 'ignora' ? null : reference(g.key, g.choice) })),
  });
  draft = null;
  state.month = picked.at(-1).date.slice(0, 7);
  notify(`Importati ${plural(picked.length, 'movimento', 'movimenti')}`);
}

/* ---------- Finestre di dialogo ---------- */

const pinInput = (name, label) => html`<div class="field"><label for="${name}">${label}</label>
  <input id="${name}" name="${name}" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></div>`;

const formDialog = (name, title, fields, { id, submit = 'Salva', danger = false } = {}) => openDialog(html`<h2>${title}</h2>
  <form data-form="${name}" data-id="${id}" novalidate>${fields}<p class="error" role="alert"></p>
    <div class="row"><button class="${danger ? 'danger' : 'primary'}">${submit}</button><button type="button" class="quiet" data-close>Annulla</button></div></form>`);

const moneyField = (name, label, cents, focus = false, sign = '') => html`<div class="field"><label for="${name}">${label}</label>
  <input id="${name}" name="${name}" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${cents ? formatPlain(cents) : ''}" ${focus ? 'autofocus' : ''}>${sign}</div>`;
const dateField = (label, value) => html`<div class="field"><label for="date">${label}</label><input id="date" name="date" type="date" value="${value}"></div>`;

/** Nuovo conto o categoria per le voci scelte. La categoria si può cambiare solo tra voci dello stesso tipo. */
function targetFields(items) {
  const [kind, ...others] = new Set(items.map((item) => item.kind));
  const field = (name, label, choices) => html`<div class="field grow"><label for="${name}">${label}</label><select id="${name}" name="${name}"><option value="same">Lascia com'è</option>${choices}</select></div>`;
  return html`<div class="row">
      ${active(accounts).length && items.some((item) => item.kind !== 'risparmio') ? field('toAccount', 'Conto', html`${options(active(accounts))}<option value="">Senza conto</option>`) : ''}
      ${others.length ? '' : field('toCategory', 'Categoria', options(active(categories).filter((c) => c.kind === kind)))}</div>
    ${others.length ? html`<p class="muted">Per cambiare anche la categoria scegli solo spese o solo entrate.</p>` : ''}`;
}
function readTarget(v) {
  if (v.month && v.date) throw new Error('Scegli un mese oppure un giorno preciso, non entrambi.');
  const target = {
    accountId: [undefined, 'same'].includes(v.toAccount) ? undefined : Number(v.toAccount) || null,
    categoryId: Number(v.toCategory) || undefined, // "same" diventa NaN
    month: v.month || undefined, date: v.date || undefined,
  };
  if (Object.values(target).every((value) => value === undefined)) throw new Error('Scegli che cosa cambiare.');
  return target;
}

const placeDialog = (action, title, submitText) => formDialog(action, `${title} ${plural(picked.size, 'movimento', 'movimenti')} in…`, html`
  <p class="muted">Cambia solo ciò che serve: il resto rimane uguale.</p>${targetFields(chosen())}
  <div class="row"><div class="field"><label for="month">Altro mese, stesso giorno</label><input id="month" name="month" type="month"></div>${dateField('Oppure giorno preciso', '')}</div>`, { submit: submitText });

/** Come si chiamano, negli avvisi della sincronizzazione, le modifiche dell'archivio. */
const CHANGES = {
  add: 'Movimento nuovo', update: 'Movimento modificato', remove: 'Movimento eliminato', group: 'Azione su più voci',
  saveAccount: 'Conto', archiveAccount: 'Conto archiviato o riattivato', removeAccount: 'Conto eliminato', addTransfer: 'Trasferimento', removeTransfer: 'Trasferimento eliminato',
  saveRecurring: 'Voce ricorrente', registerRecurring: 'Scadenza registrata', skipRecurring: 'Scadenza saltata', removeRecurring: 'Voce ricorrente eliminata',
  saveCategory: 'Categoria', archiveCategory: 'Categoria archiviata o riattivata', saveSubcategory: 'Sottocategoria', archiveSubcategory: 'Sottocategoria archiviata o riattivata',
  saveBudget: 'Budget', saveGoal: 'Obiettivo', archiveGoal: 'Obiettivo archiviato o riattivato',
  importMovements: 'Importazione da file', undoImport: 'Importazione annullata', addReceipt: 'Spesa da scontrino', linkReceipt: 'Foto collegata',
};

const UNDO_HINT = 'Per 10 secondi puoi ancora annullare.';

const removeDialog = (title, text, action, done, label = 'Elimina') => openDialog(html`<h2>${title}</h2><p>${text}</p>
  <p class="muted">${UNDO_HINT}</p>
  <div class="row"><button class="danger" data-group="${action}" data-done="${done}">${label}</button><button class="quiet" data-close autofocus>Annulla</button></div>`);

const DIALOGS = {
  copyMovements: () => placeDialog('copyMovements', 'Copia', 'Copia'),
  moveMovements: () => placeDialog('moveMovements', 'Sposta', 'Sposta'),
  removeMovements: () => removeDialog(`Eliminare ${plural(picked.size, 'movimento', 'movimenti')}?`, 'Cambiano anche i totali del mese e i saldi dei conti collegati.', 'removeMovements', 'Movimenti eliminati'),
  removeSavings: () => removeDialog(`Eliminare ${plural(picked.size, 'accantonamento', 'accantonamenti')}?`, 'Scende il totale degli obiettivi collegati. Cambiano anche i risparmi dei mesi passati.', 'removeMovements', 'Risparmi eliminati'),
  moveSavings: () => formDialog('moveSavings', `Sposta ${plural(picked.size, 'accantonamento', 'accantonamenti')}`, html`
    <div class="field"><label for="toGoal">Verso l'obiettivo</label><select id="toGoal" name="toGoal">${options(active(goals))}<option value="">Nessun obiettivo</option></select></div>`, { submit: 'Sposta' }),
  clearGoals: () => removeDialog(`Azzerare i risparmi di ${plural(picked.size, 'obiettivo', 'obiettivi')}?`,
    html`<b>${chosen().map((g) => g.name).join(', ')}</b>: elimino gli accantonamenti già fatti, per ${formatEuro(chosen().reduce((sum, g) => sum + g.saved, 0))}. L'obiettivo resta e riparte da zero.`, 'clearGoals', 'Obiettivi azzerati', 'Azzera'),
  removeGoals() {
    const items = chosen();
    const saved = items.reduce((sum, g) => sum + g.saved, 0);
    formDialog('removeGoals', `Eliminare ${plural(items.length, 'obiettivo', 'obiettivi')}?`, html`
      <p><b>${items.map((g) => g.name).join(', ')}</b></p>
      <label><input type="checkbox" name="savings"> Elimina anche i risparmi accantonati${saved ? ` (${formatEuro(saved)})` : ''}</label>
      <p class="muted">Se non lo scegli, i risparmi restano nello Storico senza obiettivo. ${UNDO_HINT}</p>`, { submit: 'Elimina', danger: true });
  },
  registerGroup() {
    const items = chosen();
    formDialog('registerRecurring', `Registra ${plural(items.length, 'voce', 'voci')}`, html`
      <p>Ogni voce diventa un movimento con il suo importo e la data della sua scadenza, anche se è futura.</p>
      ${items.some((r) => !r.accountId) ? html`<div class="row">${accountField('spesa')}</div><p class="muted">Il conto vale solo per le voci che non ne hanno uno.</p>` : ''}`, { submit: 'Registra' });
  },
  changeRecurring: () => formDialog('changeRecurring', `Cambia ${plural(picked.size, 'voce', 'voci')}`, targetFields(chosen())),
  removeRecurringGroup: () => removeDialog(`Eliminare ${plural(picked.size, 'voce ricorrente', 'voci ricorrenti')}?`, 'I movimenti già registrati restano.', 'removeRecurring', 'Voci eliminate'),
  removeAccounts: () => removeDialog(`Eliminare ${plural(picked.size, 'conto', 'conti')}?`,
    html`<b>${chosen().map((a) => a.name).join(', ')}</b>: i movimenti restano nello Storico, ma senza conto. I trasferimenti di questi conti, anche ricorrenti, vengono eliminati.`, 'removeAccounts', 'Conti eliminati'),
  mergeAccounts() {
    const items = chosen();
    formDialog('mergeAccounts', `Unisci ${items.length} conti`, html`
      <div class="field"><label for="keep">Quale conto resta?</label><select id="keep" name="keep">${options(items)}</select></div>
      <p>Prende movimenti, voci ricorrenti e saldi degli altri, che vengono eliminati. I trasferimenti tra questi conti spariscono.</p>
      <p>Saldo di oggi dopo l'unione: <b>${formatEuro(items.reduce((sum, a) => sum + a.balance, 0))}</b></p>`, { submit: 'Unisci' });
  },
  splitAccount() {
    const [a] = chosen();
    formDialog('splitAccount', `Separa ${a.name}`, html`
      <p class="muted">Nasce un secondo conto. Il totale dei due resta ${formatEuro(a.balance)}.</p>
      <div class="row"><div class="field grow"><label for="name">Nome del nuovo conto</label><input id="name" name="name" maxlength="40" autocomplete="off" autofocus></div>
        <div class="field"><label for="type">Tipo</label><select id="type" name="type">${options(Object.entries(ACCOUNT_TYPES).map(([key, [, label]]) => ({ id: key, name: label })), a.type)}</select></div></div>
      ${moneyField('amount', 'Quanti soldi ha oggi il nuovo conto', 0, false, signButton)}
      <fieldset><legend>Categorie da spostare (facoltative)</legend><div class="checks">${categories.filter((c) => c.kind !== 'risparmio').map((c) => html`<label><input type="checkbox" name="category-${c.id}"> ${c.icon} ${c.name}</label>`)}</div></fieldset>
      <p class="muted">Movimenti e voci ricorrenti di quelle categorie passano al nuovo conto. I trasferimenti restano su ${a.name}.</p>`, { submit: 'Separa' });
  },
  resetAccounts: () => formDialog('resetAccounts', 'Riparti da un saldo nuovo', html`
    <p>Scrivi quanto c'è adesso. I movimenti restano nello Storico, ma nel saldo contano solo quelli nuovi, da oggi in poi.</p>
    ${chosen().map((a, i) => moneyField(`balance-${a.id}`, `${a.name}: ora segna ${formatEuro(a.balance)}`, 0, i === 0, signButton))}`, { submit: 'Resetta' }),
  async photo(id) {
    openDialog(html`<h2>Foto dello scontrino</h2><div class="receipt-photo">${picture(await api.photo(id), 'Scontrino')}</div><div class="row"><button class="quiet" data-close>Chiudi</button></div>`);
  },
  undoImport(id, { count }) {
    openDialog(html`<h2>Annullare questa importazione?</h2><p>Tolgo dall'app ${count === '1' ? 'il movimento che aveva aggiunto' : `i ${count} movimenti che aveva aggiunto`}, anche se nel frattempo li hai modificati. Il resto non cambia.</p>
      <div class="row"><button class="danger" data-act="undoImport" data-id="${id}" data-done="Importazione annullata">Annulla importazione</button><button class="quiet" data-close autofocus>Torna indietro</button></div>`);
  },
  async recurring(id) {
    const r = (await api.recurring()).find((item) => item.id === id);
    const open = active(accounts, r?.toAccountId);
    const group = (kind, label) => html`<optgroup label="${label}">${options(active(categories, r?.categoryId).filter((c) => c.kind === kind), r?.categoryId)}</optgroup>`;
    formDialog('recurring', r ? 'Modifica voce ricorrente' : 'Nuova voce ricorrente', html`
      <div class="row"><div class="field grow"><label for="name">Nome</label><input id="name" name="name" maxlength="40" autocomplete="off" placeholder="Affitto" value="${r?.name}" autofocus></div>
        ${moneyField('amount', 'Importo', r?.cents)}</div>
      <div class="row"><div class="field grow"><label for="recurring-category">Categoria</label><select id="recurring-category" name="category"><option value="">Scegli</option>${group('spesa', 'Spese')}${group('entrata', 'Entrate')}
          ${open.length > 1 ? html`<optgroup label="Tra i tuoi conti"><option value="trasferimento" ${r?.toAccountId ? 'selected' : ''}>Trasferimento</option></optgroup>` : ''}</select></div>
        <div id="subcategory-slot">${subcategoryField(r?.categoryId, r?.subcategoryId)}</div>${accountField('spesa', r)}
        <div class="field" id="to-field" ${r?.toAccountId ? '' : 'hidden'}><label for="to">Verso il conto</label><select id="to" name="to">${options(open, r?.toAccountId)}</select></div></div>
      <div class="row"><div class="field"><label for="every">Frequenza</label><select id="every" name="every">${pairs(EVERY, r ? `${r.unit}-${r.every}` : 'month-1')}</select></div>
        <div class="field" id="when-field" ${r?.unit === 'week' ? 'hidden' : ''}><label for="when">Quando</label><select id="when" name="when">${pairs([['', 'Giorno scelto'], ...WHEN], r?.day)}</select></div>
        ${dateField('Prossima scadenza', r?.nextDate ?? today())}</div>
      <div class="row"><div class="field"><label for="weekend">Se cade nel fine settimana</label><select id="weekend" name="weekend">${pairs(WEEKEND, r?.weekend)}</select></div>
        <div class="field"><label for="end">Ultima scadenza (facoltativa)</label><input id="end" name="end" type="date" value="${r?.endDate}"></div></div>
      ${r ? html`<div><button type="button" class="quiet" data-open="removeRecurring" data-id="${r.id}">Elimina voce</button></div>` : ''}`, { id });
  },
  async register(id) {
    const r = (await api.recurring()).find((item) => item.id === id);
    if (!r) return render();
    formDialog('register', `Registra: ${r.name}`, html`
      <div class="row">${moneyField('amount', 'Importo', r.cents, true)}${dateField('Data', r.dueDate < today() ? r.dueDate : today())}
        ${r.accountId ? '' : accountField('spesa')}</div>
      <p class="muted">L'importo cambia solo per questa volta.</p>
      <div><button type="button" class="quiet" data-act="skipRecurring" data-id="${r.id}" data-done="Scadenza saltata">Salta questa volta</button></div>`, { id, submit: 'Registra' });
  },
  removeRecurring(id) {
    openDialog(html`<h2>Eliminare questa voce ricorrente?</h2><p class="muted">I movimenti già registrati restano. ${UNDO_HINT}</p>
      <div class="row"><button class="danger" data-act="removeRecurring" data-id="${id}" data-done="Voce eliminata">Elimina</button><button class="quiet" data-close autofocus>Annulla</button></div>`);
  },
  async budget(id) {
    const c = categories.find((item) => item.id === id);
    const history = await api.history();
    const recent = recentMonths(history, today());
    const spent = history.filter((m) => m.categoryId === id && recent.includes(m.date.slice(0, 7))).reduce((sum, m) => sum + m.cents, 0);
    formDialog('budget', `Budget di ${c.name}`, html`${moneyField('amount', 'Tetto al mese', c.budget, true)}
      ${recent.length ? html`<p class="muted">Negli ultimi mesi conclusi (${recent.map(shortMonth).join(', ')}) hai speso in media ${formatEuro(spent / recent.length)} al mese.</p>` : ''}
      ${c.budget ? html`<p class="muted">Lascia vuoto per togliere il budget.</p>` : ''}`, { id });
  },
  goal(id) {
    const g = goals.find((item) => item.id === id);
    formDialog('goal', g ? 'Modifica obiettivo' : 'Nuovo obiettivo', html`
      <div class="field"><label for="name">Nome</label><input id="name" name="name" maxlength="40" autocomplete="off" placeholder="Vacanza" value="${g?.name}" autofocus></div>
      <div class="row">${moneyField('amount', 'Importo da raggiungere', g?.target)}${dateField('Entro il', g?.dueDate)}</div>`, { id });
  },
  saving(id) {
    const g = goals.find((item) => item.id === id);
    formDialog('saving', `Accantona per ${g.name}`, html`<div class="row">${moneyField('amount', 'Importo', 0, true, signButton)}${dateField('Data', today())}</div>
      <p class="muted">Per togliere soldi dall'obiettivo ${PHONE ? 'premi ±' : 'scrivi l\'importo con il meno'}.</p>`, { id, submit: 'Accantona' });
  },
  account(id) {
    const a = accounts.find((item) => item.id === id);
    formDialog('account', a ? 'Modifica conto' : 'Nuovo conto', html`
      <div class="row"><div class="field grow"><label for="name">Nome</label><input id="name" name="name" maxlength="40" autocomplete="off" value="${a?.name}" autofocus></div>
        <div class="field"><label for="type">Tipo</label><select id="type" name="type">${options(Object.entries(ACCOUNT_TYPES).map(([key, [, label]]) => ({ id: key, name: label })), a?.type)}</select></div></div>
      <div class="row"><div class="field"><label for="opening">Saldo iniziale</label><input id="opening" name="opening" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${a?.openingCents ? formatPlain(a.openingCents) : ''}">${signButton}</div>
        <div class="field"><label for="date">All'inizio del giorno</label><input id="date" name="date" type="date" value="${a?.openingDate ?? today()}"></div></div>
      <p class="muted">Contano solo i movimenti da quel giorno in poi, quel giorno compreso. Per una carta di credito con spese ancora da addebitare ${PHONE ? 'premi ±: il saldo è negativo' : 'scrivi l\'importo con il meno'}.</p>`, { id });
  },
  transfer() {
    const open = accounts.filter((a) => !a.archived);
    formDialog('transfer', 'Trasferimento tra conti', html`
      <p class="muted">Per prelievi, ricariche e addebito della carta di credito. Non conta come spesa.</p>
      <div class="row"><div class="field grow"><label for="from">Da</label><select id="from" name="from">${options(open, open[0].id)}</select></div>
        <div class="field grow"><label for="to">A</label><select id="to" name="to">${options(open, open[1].id)}</select></div></div>
      <div class="row"><div class="field"><label for="amount">Importo</label><input id="amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0,00" autofocus></div>
        <div class="field"><label for="date">Data</label><input id="date" name="date" type="date" value="${today()}"></div></div>
      <div class="field"><label for="note">Nota (facoltativa)</label><input id="note" name="note" maxlength="200" autocomplete="off"></div>`);
  },
  removeAccount(id) {
    const a = accounts.find((item) => item.id === id);
    const count = (n, one, many) => n > 0 && html`<li>${n === 1 ? one : `${n} ${many}`}</li>`;
    const effects = [
      count(a.movements, '1 movimento resta nello storico, ma senza conto', 'movimenti restano nello storico, ma senza conto'),
      count(a.transfers, '1 trasferimento viene eliminato: cambia anche il saldo dell\'altro conto', 'trasferimenti vengono eliminati: cambia anche il saldo degli altri conti'),
      count(a.recurringTransfers, '1 trasferimento ricorrente viene eliminato', 'trasferimenti ricorrenti vengono eliminati'),
    ].filter(Boolean);
    openDialog(html`<h2>Eliminare il conto ${a.name}?</h2>
      ${effects.length ? html`<ul>${effects}</ul>` : ''}
      <p class="muted">${UNDO_HINT}${effects.length && !a.archived ? ' Se il conto è vero ma non lo usi più, archivialo: non perdi nulla.' : ''}</p>
      <div class="row"><button class="danger" data-act="removeAccount" data-id="${id}" data-done="Conto eliminato">Elimina</button><button class="quiet" data-close autofocus>Annulla</button></div>`);
  },
  removeTransfer(id) {
    openDialog(html`<h2>Eliminare questo trasferimento?</h2><p class="muted">I saldi dei due conti torneranno come prima. ${UNDO_HINT}</p>
      <div class="row"><button class="danger" data-act="removeTransfer" data-id="${id}" data-done="Trasferimento eliminato">Elimina</button><button class="quiet" data-close autofocus>Annulla</button></div>`);
  },
  category(id) {
    const c = categories.find((item) => item.id === id);
    formDialog('category', c ? 'Modifica categoria' : 'Nuova categoria', html`
      ${c ? '' : html`<div class="field"><label for="kind">Tipo</label><select id="kind" name="kind"><option value="spesa">Spesa</option><option value="entrata">Entrata</option></select></div>`}
      <div class="row"><div class="field grow"><label for="name">Nome</label><input id="name" name="name" maxlength="40" autocomplete="off" value="${c?.name}" autofocus></div>
        <div class="field short"><label for="icon">Icona</label><input id="icon" name="icon" maxlength="16" autocomplete="off" value="${c?.icon ?? '🏷️'}"></div>
        <div class="field short"><label for="color">Colore</label><input id="color" name="color" type="color" value="${c?.color ?? '#257de0'}"></div></div>
      <p class="muted">Per scegliere un'icona, ${PHONE ? 'tocca il campo e apri le emoji dalla tastiera' : `clicca nel campo e premi ${navigator.platform.startsWith('Mac') ? 'Control + Comando + Spazio' : 'Windows + punto'}`}.</p>`, { id });
  },
  subcategory(id, { parent }) {
    const c = categories.find((item) => item.id === Number(parent));
    const s = c.subs.find((item) => item.id === id);
    formDialog('subcategory', s ? 'Modifica sottocategoria' : `Nuova sottocategoria di ${c.name}`, html`
      <input type="hidden" name="category" value="${c.id}">
      <div class="field"><label for="name">Nome</label><input id="name" name="name" maxlength="40" autocomplete="off" value="${s?.name}" autofocus></div>
      ${s ? html`<button type="button" class="quiet" data-act="archiveSubcategory" data-id="${s.id}" data-value="${!s.archived}">${s.archived ? 'Riattiva' : 'Archivia'}</button>` : ''}`, { id });
  },
  async pin(_id, { mode }) {
    const { hasPin, needsPin } = await api.settings();
    const removing = mode === 'remove';
    formDialog(removing ? 'removePin' : 'pin', removing ? 'Togli il PIN' : hasPin ? 'Scegli un PIN nuovo' : 'Imposta un PIN', html`
      ${mode === 'recovered' ? html`<p>Codice giusto, sei dentro. Finché non scegli un PIN nuovo resta attivo quello dimenticato.</p>` : ''}
      ${needsPin ? pinInput('current', 'PIN attuale') : ''}
      ${removing ? '' : html`${pinInput('next', 'Nuovo PIN, da 4 a 8 cifre')}${pinInput('repeat', 'Ripeti il nuovo PIN')}`}`, { submit: removing ? 'Togli PIN' : 'Continua' });
    dialog.querySelector('input')?.focus();
  },
  /** Il codice si vede solo qui: il PIN diventa attivo quando se ne riscrive la fine. */
  recoveryCode(code) {
    formDialog('confirmPin', 'Salva subito questo codice', html`
      <p class="warning"><b>Ti serve per rientrare se dimentichi il PIN. Non lo vedrai mai più.</b> Scrivilo su carta o mettilo nel tuo gestore di password, adesso, prima di continuare. Non tenerlo solo su questo dispositivo.</p>
      <div class="row"><code class="recovery">${code}</code><button type="button" class="quiet" data-copy="${code}">Copia</button></div>
      <p>Un codice precedente, se c'era, non vale più.</p>
      <div class="field"><label for="ending">Per attivare il PIN, riscrivi gli ultimi 4 caratteri del codice che hai salvato</label>
        <input id="ending" name="ending" class="short" maxlength="4" autocomplete="off" spellcheck="false"></div>
      <p class="muted">Se chiudi questa finestra prima, il PIN non cambia.</p>`, { submit: 'L\'ho salvato, attiva il PIN' });
  },
  async share() {
    const { sync } = await api.settings();
    formDialog('shareLogin', sync.connected ? 'Rientra in Dropbox' : 'Collega Dropbox', html`
      <p>1. Apri Dropbox, entra nel tuo account <b>personale</b>, consenti e copia il codice che compare.</p>
      <div>${PHONE ? html`<a class="primary" target="_blank" rel="noopener" href="${await api.share('link')}">Apri Dropbox</a>` : html`<button type="button" class="primary" data-dropbox>Apri Dropbox nel browser</button>`}</div>
      <div class="field"><label for="code">2. Incolla qui il codice di Dropbox</label><input id="code" name="code" autocomplete="off" autocapitalize="off" spellcheck="false"></div>`, { submit: 'Continua' });
  },
  /** Primo dispositivo: il codice nasce qui, e il collegamento parte quando se ne riscrive la fine. */
  shareNew(code) {
    formDialog('shareConfirm', 'Salva il codice di collegamento', html`
      ${PHONE ? html`<p class="notice">Su Dropbox non ci sono ancora dati condivisi: partiranno quelli di questo iPhone. Se i tuoi dati sono sul computer, annulla e collega prima quello.</p>` : ''}
      <p class="warning"><b>Apre i tuoi dati condivisi: serve per collegare gli altri dispositivi e per ritrovare i dati se li perdi tutti.</b> Scrivilo su carta o mettilo nel tuo gestore di password. Non salvarlo in Dropbox e non darlo a nessuno.</p>
      <div class="row"><code class="recovery">${code}</code><button type="button" class="quiet" data-copy="${code}">Copia</button></div>
      <div class="field"><label for="ending">Per iniziare, riscrivi gli ultimi 4 caratteri del codice che hai salvato</label>
        <input id="ending" name="ending" class="short" maxlength="4" autocomplete="off" spellcheck="false"></div>`, { submit: 'L\'ho salvato, collega' });
  },
  shareUnlock: () => formDialog('shareUnlock', 'Apri i dati condivisi', html`
    <p>Su Dropbox ci sono già i dati di un altro dispositivo. Scrivi il codice di collegamento: lo trovi su quello, in Impostazioni, con <b>Mostra il codice</b>.</p>
    <div class="field"><label for="code">Codice di collegamento</label><input id="code" name="code" class="code" maxlength="32" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"></div>
    <p class="muted">Se il codice è perso e nessun dispositivo è più collegato, elimina il file <b>ambrogio.dati</b> dal tuo Dropbox, nella cartella App, e ricomincia.</p>`, { submit: 'Continua' }),
  /** Dati da entrambe le parti: decide l'utente, senza una scelta già fatta. */
  shareKeep({ shared, here }) {
    const text = ({ movements, last }) => `${plural(movements, 'movimento', 'movimenti')}${last ? `, l'ultimo del ${localDate(last, { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}`;
    formDialog('shareJoin', 'Quali dati vuoi tenere?', html`
      <p>Ci sono dati sia qui sia su Dropbox. Non si possono unire: quelli che non scegli vengono <b>sostituiti, su tutti i dispositivi collegati</b>.</p>
      <label class="sheet-item"><input type="radio" name="keep" value="theirs"><span class="what"><b>Quelli condivisi</b><small>${text(shared)}</small></span></label>
      <label class="sheet-item"><input type="radio" name="keep" value="mine"><span class="what"><b>Quelli di questo ${PHONE ? 'iPhone' : 'computer'}</b><small>${text(here)}</small></span></label>
      ${PHONE ? '' : html`<p class="muted">Se scegli quelli condivisi, prima salvo una copia dei dati di questo computer accanto al loro file.</p>`}`, { submit: 'Collega' });
  },
  async shareCode() {
    const code = await api.share('code');
    openDialog(html`<h2>Codice di collegamento</h2><p>Scrivilo sull'altro dispositivo quando lo colleghi. Chi ha il codice e il tuo Dropbox può leggere i tuoi dati.</p>
      <div class="row"><code class="recovery">${code}</code><button class="quiet" data-copy="${code}">Copia</button></div>
      <div class="row"><button class="primary" data-close autofocus>Chiudi</button></div>`);
  },
  shareStop: () => formDialog('shareStop', 'Scollegare questo dispositivo?', html`
    <p>I dati restano qui, ma le modifiche non passeranno più agli altri dispositivi.</p>
    <label class="sheet-item"><input type="checkbox" name="erase"><span class="what">Elimina anche i dati condivisi da Dropbox<small>Prima scollega gli altri dispositivi: uno ancora collegato li invierebbe di nuovo.</small></span></label>`, { submit: 'Scollega', danger: true }),
  async shareNotes() {
    const { sync } = await api.settings();
    openDialog(html`<h2>Modifiche da controllare</h2><p class="muted">Le hai fatte qui mentre sull'altro dispositivo gli stessi dati cambiavano.</p>
      <ul class="movements">${sync.notes.map(({ name, args, kept, reason }) => {
        const about = args.find((arg) => arg && typeof arg === 'object' && !Array.isArray(arg)) ?? {};
        const detail = [about.name || about.note, about.cents && formatEuro(about.cents)].filter(Boolean).join(', ');
        return html`<li><span class="what"><b>${CHANGES[name] ?? 'Modifica'}${detail ? `: ${detail}` : ''}</b><small>${kept ? 'Salvata, ma cambiata' : 'Non applicata'}. ${reason}</small></span></li>`;
      })}</ul>
      <div class="row"><button class="primary" data-seen>Ho visto</button><button class="quiet" data-close>Chiudi</button></div>`);
  },
  async restore() {
    const { backup, sync } = await api.settings();
    formDialog('restore', 'Ripristina una copia', html`
      <div class="field"><label for="day">Copia del giorno</label><select id="day" name="day">${options(backup.days.map((day) => ({ id: day, name: localDate(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) })))}</select></div>
      <p>I dati attuali saranno sostituiti con quelli della copia: ciò che hai aggiunto dopo quel giorno sparirà dall'app${sync.connected ? html`, <b>anche sugli altri dispositivi collegati</b>` : ''}.</p>
      <p class="muted">Prima di sostituirli, l'app salva i dati attuali nel file <b>finanze-prima-del-ripristino.db</b>, accanto a quello dei dati.</p>`, { submit: 'Sostituisci i dati' });
  },
};

/** Moduli semplici: invia, mostra l'eventuale errore nel modulo, altrimenti chiude e aggiorna la pagina. Se `send` restituisce un testo, vale come messaggio. */
const submit = (send, message) => async (formElement) => {
  const error = formElement.querySelector('.error');
  const button = formElement.querySelector('.primary, .danger');
  button.disabled = true;
  error.textContent = '';
  let result;
  try {
    if (accountMissing(formElement)) throw new Error('Scegli il conto.');
    result = await send(Object.fromEntries(new FormData(formElement)), Number(formElement.dataset.id) || undefined);
  } catch (problem) {
    error.textContent = errorText(problem);
    button.disabled = false;
    return;
  }
  if (dialog.open) dialog.close();
  notify(result ?? message);
  await render();
};
const need = (value, text) => { if (value === null) throw new Error(text); return value; };

/** Tiene d'accordo i campi della voce ricorrente: scegliere "ultimo del mese" sposta la data, cambiare la data annulla la scelta. */
function syncRecurring({ category, every: frequency, when, date }, changed) {
  const weekly = frequency.value.startsWith('week');
  dialog.querySelector('#to-field').hidden = category.value !== 'trasferimento';
  dialog.querySelector('#when-field').hidden = weekly;
  if (weekly) when.value = '';
  // Si parte dalla data scritta a mano: provare "primo" e poi "ultimo" non deve saltare un mese.
  if (changed === 'date') date.dataset.typed = date.value;
  if (!when.value) return;
  const month = (date.dataset.typed || date.defaultValue).slice(0, 7);
  const wanted = dayInMonth(month, Number(when.value));
  if (changed === 'when') date.value = wanted < today() ? dayInMonth(shiftMonth(month, 1), Number(when.value)) : wanted;
  else if (changed === 'date' && date.value !== wanted) when.value = '';
}

const amountOf = (v) => need(parseAmount(v.amount), 'Scrivi un importo valido, per esempio 50,00.');

/** Modulo di un'azione di gruppo: `read` ricava i dati dai campi. */
const groupForm = (action, message, read) => submit((v) => runGroup(action, message, read(v)));

/** Moduli della schermata di blocco: se `check` riesce si entra nell'app. */
const enter = (check, then) => async (formElement) => {
  try {
    await check(Object.fromEntries(new FormData(formElement)));
  } catch (problem) {
    formElement.querySelector('.error').textContent = errorText(problem);
    formElement.querySelector('input').select();
    return;
  }
  document.querySelector('#menu').hidden = false;
  await render();
  await then?.();
  syncSoon(0);
};

const storeReceipt = submit(saveReceipt, 'Spesa salvata');

/** Modulo a più passi: se `send` riesce apre da sé la finestra successiva. */
const step = (send) => async (formElement) => {
  const button = formElement.querySelector('.row:last-child > :is(.primary, .danger)');
  const error = formElement.querySelector('.error');
  button.disabled = true;
  error.textContent = '';
  try {
    await send(Object.fromEntries(new FormData(formElement)));
  } catch (problem) {
    error.textContent = errorText(problem);
  } finally {
    button.disabled = false;
  }
};
async function linked(text = 'Dispositivo collegato') {
  dialog.close();
  notify(text);
  await render();
}

const FORMS = {
  shareLogin: step(async ({ code }) => {
    const next = await api.share('login', code);
    if (next === 'nuovo') DIALOGS.shareNew(await api.share('begin'));
    else if (next === 'codice') DIALOGS.shareUnlock();
    else { await linked('Accesso a Dropbox riuscito'); await syncNow(); }
  }),
  shareConfirm: step(async ({ ending }) => { await api.share('confirm', ending); await linked(); }),
  shareUnlock: step(async ({ code }) => {
    const choice = await api.share('unlock', code);
    if (choice) DIALOGS.shareKeep(choice); else await linked();
  }),
  shareJoin: step(async ({ keep }) => { await api.share('join', keep); await linked(); }),
  shareStop: step(async ({ erase }) => { await api.share('stop', { erase: Boolean(erase) }); await linked('Dispositivo scollegato'); }),
  moveSavings: groupForm('moveSavings', 'Risparmi spostati', (v) => ({ goalId: Number(v.toGoal) || null })),
  removeGoals: groupForm('removeGoals', 'Obiettivi eliminati', (v) => ({ savings: Boolean(v.savings) })),
  copyMovements: groupForm('copyMovements', 'Movimenti copiati', readTarget),
  moveMovements: groupForm('moveMovements', 'Movimenti spostati', readTarget),
  registerRecurring: groupForm('registerRecurring', 'Voci registrate', (v) => ({ accountId: Number(v.account) || null })),
  changeRecurring: groupForm('changeRecurring', 'Voci cambiate', readTarget),
  mergeAccounts: groupForm('mergeAccounts', 'Conti uniti', (v) => ({ keep: Number(v.keep) })),
  splitAccount: groupForm('splitAccount', 'Conti separati', (v) => ({
    name: v.name, type: v.type, cents: need(parseBalance(v.amount || '0'), 'Scrivi un importo valido, per esempio 50,00.'),
    categoryIds: Object.keys(v).filter((key) => key.startsWith('category-')).map((key) => Number(key.slice(9))),
  })),
  resetAccounts: groupForm('resetAccounts', 'Conti ripartiti', (v) => ({
    balances: Object.fromEntries(Object.entries(v).map(([key, text]) => [key.slice(8), need(parseBalance(text), 'Scrivi il saldo di ogni conto, per esempio 1.250,00.')])),
  })),
  /** Con i dati corretti si controlla di nuovo: se la spesa c'è già, prima si chiede. */
  async receipt(formElement) {
    const { amount, date, note, category } = formElement.elements;
    const cents = parseAmount(amount.value);
    const complete = cents && date.value && category.value && !accountMissing(formElement);
    const found = complete && findReceiptTwin({ cents, date: date.value, shop: note.value }, (await api.importContext()).movements);
    if (!found) return storeReceipt(formElement);
    openDialog(html`<h2>${found.sure ? 'Questo scontrino è già stato aggiunto' : 'Forse questo scontrino è già stato aggiunto'}</h2><div>${await twinDetails(found)}</div>
      <p><b>Vuoi aggiungerlo di nuovo?</b></p>
      <div class="row"><button class="primary" data-save-again>Aggiungi di nuovo</button><button class="quiet" data-close autofocus>Non aggiungere</button></div>`);
  },
  recurring: submit((v, id) => api.saveRecurring({
    id, name: v.name, cents: amountOf(v), categoryId: Number(v.category), subcategoryId: Number(v.subcategory) || null,
    accountId: Number(v.account) || null, toAccountId: v.category === 'trasferimento' ? Number(v.to) : null,
    unit: v.every.split('-')[0], every: Number(v.every.split('-')[1]), day: Number(v.when) || null,
    nextDate: v.date, endDate: v.end || null, weekend: v.weekend,
  }), 'Voce salvata'),
  register: submit((v, id) => api.registerRecurring({ id, date: v.date, cents: amountOf(v), accountId: Number(v.account) || null }), 'Movimento registrato'),
  budget: submit((v, id) => api.saveBudget({ id, cents: v.amount.trim() ? amountOf(v) : null }), 'Budget aggiornato'),
  goal: submit((v, id) => api.saveGoal({ id, name: v.name, target: amountOf(v), dueDate: v.date }), 'Obiettivo salvato'),
  saving: submit((v, id) => api.add({
    date: v.date, cents: amountOf(v), goalId: id, categoryId: categories.find((c) => c.kind === 'risparmio' && !c.archived).id,
  }), 'Risparmio accantonato'),
  movement: save,
  account: submit((v, id) => api.saveAccount({
    id, name: v.name, type: v.type, openingDate: v.date, openingCents: need(parseBalance(v.opening || '0'), 'Scrivi un saldo valido, per esempio 1.250,00.'),
  }), 'Conto salvato'),
  transfer: submit((v) => api.addTransfer({
    date: v.date, fromId: Number(v.from), toId: Number(v.to), note: v.note, cents: amountOf(v),
  }), 'Trasferimento salvato'),
  category: submit((v, id) => api.saveCategory({ ...v, id }), 'Categoria salvata'),
  subcategory: submit((v, id) => api.saveSubcategory({ id, name: v.name, categoryId: Number(v.category) }), 'Sottocategoria salvata'),
  async pin(formElement) {
    const { current, next, repeat } = Object.fromEntries(new FormData(formElement));
    try {
      if (!next) throw new Error('Scrivi il nuovo PIN.');
      if (next !== repeat) throw new Error('I due PIN non coincidono.');
      DIALOGS.recoveryCode(await api.preparePin({ current, next }));
    } catch (problem) {
      formElement.querySelector('.error').textContent = errorText(problem);
    }
  },
  confirmPin: submit((v) => api.confirmPin(v.ending), 'PIN attivo'),
  removePin: submit((v) => api.removePin(v.current), 'PIN tolto'),
  restore: submit((v) => api.restore(v.day), 'Dati ripristinati'),
  unlock: enter((v) => api.unlock(v.pin)),
  recover: enter((v) => api.recover(v.code), () => DIALOGS.pin(undefined, { mode: 'recovered' })),
};

/* ---------- Navigazione e azioni ---------- */

const currentRoute = () => location.hash.slice(2).split('/');

let renderCount = 0;
async function render({ focus } = {}) {
  const turn = ++renderCount;
  const [route, id] = currentRoute();
  const entry = MENU.find((item) => item.route === route) ?? MENU[0];
  document.querySelector('#menu').innerHTML = html`<p class="brand"><span aria-hidden="true">€</span> Ambrogio</p>
    ${MENU.filter((item) => (PHONE ? PHONE_TABS.includes(item.route) : item.label && !item.parent)).map((item) => html`<a href="#/${item.route}" ${item === entry || item.route === (PHONE && !PHONE_TABS.includes(entry.route) ? 'altro' : entry.parent) ? 'aria-current=page' : ''}>
      ${icon(item.icon)}${item.label}</a>`)}`;
  let content;
  try {
    [categories, accounts, goals] = await Promise.all([api.categories(), api.accounts(today()), api.goals()]);
    content = await entry.render(id);
    await offerUndo();
  } catch (error) {
    content = html`<div class="empty"><p class="error" role="alert">Non riesco a leggere i dati: ${errorText(error)}</p></div>`;
  }
  if (turn !== renderCount) return; // Nel frattempo è stata chiesta un'altra pagina.
  const before = page.querySelector('.sheet');
  const [left, top] = [before?.scrollLeft, before?.scrollTop];
  page.innerHTML = content;
  if (focus && !(PHONE && focus === '#amount')) page.querySelector(focus)?.focus(); // Su iPhone la tastiera coprirebbe l'elenco.
  const sheet = page.querySelector('.sheet');
  const now = sheet?.querySelector('.today');
  if (before && sheet?.ariaLabel === before.ariaLabel) sheet.scrollTo(left, top); // Stesso mese: resta dov'era.
  else if (now) sheet.scrollLeft = now.offsetLeft - sheet.clientWidth / 2;
}

/** Come render, ma conserva ciò che è già scritto nel modulo di un movimento. */
async function renderKeeping(options) {
  const before = document.querySelector('#movement');
  const values = before && new FormData(before);
  await render(options);
  const fields = document.querySelector('#movement')?.elements;
  if (!values || !fields) return;
  const choice = document.querySelector(`#movement [name=category][value="${values.get('category')}"]`);
  if (choice) {
    choice.checked = true;
    document.querySelector('#subcategory-slot').innerHTML = subcategoryField(choice.value);
  }
  for (const name of ['amount', 'date', 'note', 'account', 'subcategory', 'goal']) if (fields[name] && values.has(name)) fields[name].value = values.get(name);
}

function openDialog(content, className = '') {
  dialog.className = className;
  dialog.style.cssText = '';
  dialog.innerHTML = content;
  if (!dialog.open) dialog.showModal();
}

async function confirmRemove(id) {
  const movement = await api.movement(id);
  if (!movement) return render();
  openDialog(html`<h2>Eliminare questo movimento?</h2>${movementList([movement])}
    <p class="muted">${UNDO_HINT}</p>
    <div class="row"><button class="danger" data-confirm-remove="${id}">Elimina</button><button class="quiet" data-close autofocus>Annulla</button></div>`);
}

/** Fumetto accanto a una casella della griglia: movimenti già presenti e aggiunta rapida. */
async function openBubble(cell) {
  const { day, category } = cell.dataset;
  const { id, name, kind, icon: symbol } = categories.find((c) => c.id === Number(category));
  const movements = (await api.month(day.slice(0, 7))).filter((m) => m.date === day && m.categoryId === id);
  const [subcategories, account] = [subcategoryField(id), kind === 'risparmio' ? goalField(kind) : accountField(kind)];
  openDialog(html`<h2>${symbol} ${name}</h2>
    <p class="muted">${capital(localDate(day, { weekday: 'long', day: 'numeric', month: 'long' }))}</p>
    ${movements.length ? movementList(movements, { actions: true }) : ''}
    <form data-form="movement" novalidate>
      <input type="hidden" name="date" value="${day}"><input type="hidden" name="category" value="${id}">
      <div class="row">
        <div class="field"><label for="amount">Importo</label><input id="amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0,00" autofocus>${signButton}</div>
        <div class="field"><label for="note">Nota (facoltativa)</label><input id="note" name="note" maxlength="200" autocomplete="off"></div>
      </div>
      ${subcategories || account ? html`<div class="row">${subcategories}${account}</div>` : ''}
      <p class="error" role="alert" id="form-error"></p>
      <div class="row"><button class="primary">Aggiungi</button><button type="button" class="quiet" data-close>Annulla</button></div>
    </form>`, PHONE ? '' : 'bubble');
  cell.closest('td').classList.add('active');
  if (PHONE) return; // Sullo schermo piccolo è una finestra normale.

  const box = cell.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = dialog;
  const center = box.left + box.width / 2;
  const left = Math.max(12, Math.min(center - width / 2, innerWidth - width - 12));
  const above = innerHeight - box.bottom < height + 22 && box.top > innerHeight - box.bottom;
  const gap = Math.max(12, Math.min(above ? innerHeight - box.top + 10 : box.bottom + 10, innerHeight - height - 12));
  dialog.classList.toggle('above', above);
  dialog.style.cssText = `left:${left}px; ${above ? 'bottom' : 'top'}:${gap}px; --arrow:${center - left}px`;
}

/** Sceglie o toglie le voci del pulsante o della casella: una riga, oppure tutti i movimenti di una casella della griglia. */
function togglePick(target) {
  const ids = target.dataset.pick.split(',').map(Number);
  const on = !ids.every((id) => picked.has(id));
  for (const id of ids) picked[on ? 'add' : 'delete'](id);
  if (target.matches('button')) target.setAttribute('aria-pressed', on);
  refreshSelection();
}

async function handleClick(event) {
  const target = event.target.closest('button, a, [data-pick]');
  if (!target) return;
  const { month, year, kind, view, theme, day, remove, confirmRemove: confirmed, open, act, id, value, home: homeView } = target.dataset;
  if (target.closest('dialog') && target.matches('a:not([target]), [data-close]')) dialog.close();

  if ('sign' in target.dataset) {
    const field = target.previousElementSibling;
    field.value = field.value.startsWith('-') ? field.value.slice(1) : `-${field.value}`;
    field.focus();
  } else if (target.dataset.pick) togglePick(target);
  else if (target.dataset.select) {
    const scope = target.dataset.select;
    picked = picking(scope) ? null : new Set();
    pickScope = scope;
    await render({ focus: `[data-select=${scope}]` });
  }
  else if ('pickAll' in target.dataset) {
    picked = new Set(picked.size === listed.length ? [] : listed.map((item) => item.id));
    await render({ focus: '[data-pick-all]' });
  } else if ('export' in target.dataset) exportChosen();
  else if ('lock' in target.dataset) await showLock(target.dataset.lock);
  else if ('dropbox' in target.dataset) await api.openDropbox();
  else if ('seen' in target.dataset) { await api.share('seen'); dialog.close(); await render(); }
  else if ('sync' in target.dataset) {
    target.disabled = true;
    await syncNow();
    notify((await api.settings()).sync.problem ? 'Scambio non riuscito' : 'Tutto aggiornato');
    if (currentRoute()[0] === 'impostazioni') await render();
  }
  else if (target.dataset.copy) {
    await navigator.clipboard.writeText(target.dataset.copy);
    target.textContent = 'Copiato';
  } else if (target.dataset.show) {
    keepScan();
    if (dialog.open) dialog.close();
    shown = target.dataset.show.split(',').map(Number);
    Object.assign(state, { month: target.dataset.date.slice(0, 7), view: 'elenco', search: '', category: '', accountFilter: '' });
    location.hash = '#/storico';
  } else if (target.dataset.linkReceipt) {
    target.disabled = true;
    try { await api.linkReceipt({ id: scan.id, movementId: Number(target.dataset.linkReceipt) }); } finally { target.disabled = false; }
    scan = null;
    if (dialog.open) dialog.close();
    notify('Foto collegata alla spesa');
    await render();
  } else if ('saveAgain' in target.dataset) {
    dialog.close();
    await storeReceipt(page.querySelector('[data-form=receipt]'));
  } else if (target.dataset.group) {
    target.disabled = true; // Un doppio clic non deve ripetere l'azione.
    let message;
    try { message = await runGroup(target.dataset.group, target.dataset.done, value && JSON.parse(value)); } finally { target.disabled = false; }
    if (dialog.open) dialog.close();
    notify(message);
    await render();
  } else if ('undo' in target.dataset) {
    undoSlot.innerHTML = ''; // Un doppio clic non deve annullare due volte.
    await api.undo();
    notify('Operazione annullata');
    await renderKeeping();
  } else if (month) { state.month = month; await render({ focus: `[aria-label="${target.getAttribute('aria-label')}"]` }); }
  else if (year) { state.year = Number(year); await render({ focus: `[aria-label="${target.getAttribute('aria-label')}"]` }); }
  else if (view) { state.view = view; await render({ focus: `[data-view="${view}"]` }); }
  else if (homeView) { state.home = homeView; await render({ focus: `[data-home="${homeView}"]` }); }
  else if (theme) { await api.setTheme(theme); await render({ focus: `[data-theme="${theme}"]` }); }
  else if (open) await DIALOGS[open](id && Number(id), target.dataset);
  else if (act) {
    await api[act](...[id && Number(id), value && JSON.parse(value)].filter((v) => v !== undefined));
    if (dialog.open) dialog.close();
    if (target.dataset.done) notify(target.dataset.done);
    await render();
  }
  else if (day) await openBubble(target);
  else if (remove) await confirmRemove(Number(remove));
  else if (confirmed) {
    await api.remove(Number(confirmed));
    dialog.close();
    notify('Movimento eliminato');
    if (currentRoute()[0] === 'aggiungi' && currentRoute()[1]) location.hash = '#/storico'; // Eliminato dalla sua pagina.
    else await render();
  } else if (kind) {
    state.kind = kind;
    await renderKeeping({ focus: `[data-kind="${kind}"]` });
  } else if (target.dataset.scan) {
    target.disabled = true;
    try { await startScan(target.dataset.scan); } finally { target.disabled = false; }
  } else if ('cancelScan' in target.dataset) { scan = null; await render(); }
  else if ('addPart' in target.dataset) {
    page.querySelector('#parts').insertAdjacentHTML('beforeend', partRow());
    page.querySelector('.part:last-child input').focus();
    showRest();
  } else if ('removePart' in target.dataset) { target.closest('.part').remove(); showRest(); }
  else if ('cancelImport' in target.dataset) { draft = null; await render(); }
  else if ('runImport' in target.dataset) {
    target.disabled = true; // Evita di importare due volte con un doppio clic.
    try { await runImport(); } finally { await render(); }
    page.scrollTop = 0;
  } else if ('back' in target.dataset) window.history.back();
}

async function save(formElement) {
  const values = new FormData(formElement);
  const error = document.querySelector('#form-error');
  const fail = (text, selector) => { error.textContent = text; formElement.querySelector(selector)?.focus(); };
  const cents = parseAmount(values.get('amount'));
  if (cents === null) return fail('Scrivi un importo valido, per esempio 12,50.', '#amount');
  if (!values.get('category')) return fail('Scegli una categoria.', '[name=category]');
  if (!values.get('date')) return fail('Scegli una data valida.', '#date');
  if (accountMissing(formElement)) return fail('Scegli il conto.', '#account');

  const movement = { cents, categoryId: Number(values.get('category')), date: values.get('date'), note: values.get('note'),
    subcategoryId: Number(values.get('subcategory')) || null, accountId: Number(values.get('account')) || null,
    goalId: Number(values.get('goal')) || null };
  const button = formElement.querySelector('button.primary');
  button.disabled = true; // Evita di salvare due volte con un doppio clic.
  try {
    if (formElement.dataset.id) await api.update(Number(formElement.dataset.id), movement);
    else await api.add(movement);
  } catch (problem) {
    button.disabled = false;
    return fail(`Non salvato: ${errorText(problem)}`);
  }
  state.month = movement.date.slice(0, 7);
  notify(`Salvato: ${formatEuro(cents)}`);
  if (formElement.dataset.id) location.hash = '#/storico';
  else if (dialog.open) {
    dialog.close();
    await render({ focus: `button[data-day="${movement.date}"][data-category="${movement.categoryId}"]` });
  }
  else {
    state.date = movement.date;
    await render({ focus: '#amount' });
    if (PHONE) page.scrollTop = 0;
  }
}

const report = (error) => notify(`Errore: ${errorText(error)}`);
document.addEventListener('change', async ({ target }) => {
  if ('scanFile' in target.dataset && target.files[0]) {
    const [file] = target.files;
    target.value = ''; // Così si può riprovare con la stessa foto.
    await file.arrayBuffer().then((data) => startScan(file.name, new Uint8Array(data))).catch(report);
  }
  if (!target.dataset.import) return;
  const { import: action, sheet, role, key, row } = target.dataset;
  try {
    await IMPORT[action](target);
    const focus = Object.entries({ sheet, role, key, row }).filter(([, value]) => value !== undefined).map(([name, value]) => `[data-${name}="${CSS.escape(value)}"]`).join('');
    await render({ focus: `[data-import=${action}]${focus}` });
  } catch (error) {
    report(error);
  }
});
// I mesi si riempiono solo quando si aprono: uno storico può avere migliaia di righe.
document.addEventListener('toggle', ({ target }) => {
  const { key } = target.dataset;
  if (!draft || !key || draft.open.has(key) === target.open) return;
  draft.open[target.open ? 'add' : 'delete'](key);
  if (key.startsWith('mese-') && target.open) render().catch(report);
}, true);
document.addEventListener('click', (event) => handleClick(event).catch(report));
// Su iPhone basta un tocco: il doppio tocco ingrandisce la pagina.
document.addEventListener(PHONE ? 'click' : 'dblclick', (event) => {
  const cell = event.target.closest('td[data-day]');
  if (cell) openBubble(cell).catch(report);
});
dialog.addEventListener('click', ({ detail, clientX: x, clientY: y }) => {
  // Clic fuori dal fumetto. Il secondo clic di un doppio clic (detail 2) non deve richiuderlo.
  const box = dialog.getBoundingClientRect();
  const outside = x < box.left || x > box.right || y < box.top || y > box.bottom;
  if (dialog.className.includes('bubble') && detail === 1 && outside) dialog.close();
});
// Un clic sullo sfondo non deve togliere il cursore dal campo importo.
dialog.addEventListener('mousedown', (event) => { if (event.target === dialog) event.preventDefault(); });
dialog.addEventListener('close', () => page.querySelector('.active')?.classList.remove('active'));
document.addEventListener('submit', (event) => { event.preventDefault(); FORMS[event.target.dataset.form](event.target).catch(report); });
document.addEventListener('input', async (event) => {
  if (event.target.name === 'category') document.querySelector('#subcategory-slot').innerHTML = subcategoryField(event.target.value);
  if (event.target.form?.dataset.form === 'receipt') showRest();
  if (event.target.form?.dataset.form === 'recurring') syncRecurring(event.target.form.elements, event.target.name);
  if (!['search', 'category', 'accountFilter'].includes(event.target.id)) return;
  state[event.target.id] = event.target.value;
  const movements = await api.month(state.month);
  const list = document.querySelector('#results');
  if (!list) return;
  setListed(filtered(movements));
  list.innerHTML = results(movements);
  refreshSelection();
});
// Caselle di denaro: 1234567 diventa 1.234.567,00 quando si esce; mentre si scrive restano solo le cifre.
for (const [type, show] of [['focusin', formatTyping], ['focusout', formatPlain]]) {
  document.addEventListener(type, ({ target }) => {
    if (!target.matches?.('input[inputmode=decimal]')) return;
    const cents = parseBalance(target.value);
    if (cents !== null) target.value = show(cents);
  });
}
window.addEventListener('hashchange', async () => {
  if (document.querySelector('#menu').hidden) return; // App bloccata.
  picked = null;
  if (currentRoute()[0] !== 'storico') shown = [];
  state.date = today(); // La data scelta vale solo per inserimenti consecutivi.
  await render({ focus: currentRoute()[0] === 'aggiungi' ? '#amount' : undefined });
  page.scrollTop = 0;
  page.querySelector('.shown')?.scrollIntoView({ block: 'center' });
});

/** Schermata di blocco: chiede il PIN oppure, se è stato dimenticato, il codice di recupero. */
async function showLock(forgotten) {
  document.querySelector('#menu').hidden = true;
  page.innerHTML = html`<form class="card lock" data-form="${forgotten ? 'recover' : 'unlock'}" novalidate><span class="logo" aria-hidden="true">€</span><h1>${forgotten ? 'PIN dimenticato' : 'Ambrogio'}</h1>
    ${forgotten ? html`<p>Scrivi il codice di recupero che hai salvato quando hai scelto il PIN. Poi potrai sceglierne uno nuovo.</p>
      <div class="field"><label for="code">Codice di recupero</label><input id="code" name="code" class="code" maxlength="24" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX"></div>`
      : pinInput('pin', 'Inserisci il PIN')}
    <p class="error" role="alert"></p><button class="primary">${forgotten ? 'Continua' : 'Entra'}</button>
    <button type="button" class="quiet" data-lock="${forgotten ? '' : 'forgotten'}">${forgotten ? 'Torna al PIN' : 'PIN dimenticato?'}</button>
    ${forgotten && PHONE ? html`<details><summary>Hai perso anche il codice?</summary><p>Senza PIN e senza codice non si entra. Puoi solo eliminare Ambrogio dalla schermata Home e aggiungerlo di nuovo: riparte vuoto. Se era collegato al computer, ritrovi i dati con il codice di collegamento; altrimenti sono persi.</p></details>`
      : forgotten ? html`<details><summary>Hai perso anche il codice?</summary><p>I tuoi dati non sono persi. Chiudi Ambrogio, apri ${navigator.platform.startsWith('Mac') ? 'Terminale' : 'PowerShell'} e incolla questo comando: riapre l'app senza PIN.</p><code>${await api.resetCommand()}</code></details>` : ''}</form>`;
  page.querySelector('input').focus();
}

// Un iPhone non chiude le app, le lascia ferme: si nascondono gli importi e, dopo un minuto, si chiede di nuovo il PIN.
if (PHONE) {
  let left;
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) {
      left = Date.now();
      document.body.classList.add('away');
      syncNow().catch(report); // L'iPhone tra poco ferma l'app: si prova a inviare subito.
      return;
    }
    if (Date.now() - left > 60_000) {
      await api.lock();
      if (await api.isLocked() && !document.querySelector('#menu').hidden) {
        if (dialog.open) dialog.close();
        undoSlot.innerHTML = '';
        await showLock();
      }
    }
    document.body.classList.remove('away');
    syncSoon(0);
  });
} else window.addEventListener('focus', () => { if (!undoSlot.innerHTML) syncSoon(0); });

if (await api.isLocked()) await showLock();
else {
  await render();
  syncSoon(0);
}
