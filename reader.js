// Legge gli scontrini direttamente sull'iPhone con Tesseract: la foto non esce dal telefono.
import { amountsIn, readReceipt, toRows } from './ui/receipt.js';

/** Toglie ombre e differenze di luce: ogni punto si confronta con la media di ciò che ha intorno. Cambia `image`. */
export function flatten({ width, height, data }) {
  const around = Math.round(width / 50);
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1));
  const gray = new Uint8Array(width * height);
  for (let y = 0, i = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1, i += 1) {
      gray[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11;
      row += gray[i];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  for (let y = 0, i = 0; y < height; y += 1) {
    const top = Math.max(0, y - around) * stride;
    const bottom = Math.min(height, y + around);
    const rows = bottom - Math.max(0, y - around);
    for (let x = 0; x < width; x += 1, i += 1) {
      const left = Math.max(0, x - around);
      const right = Math.min(width, x + around);
      const mean = (sums[bottom * stride + right] - sums[top + right] - sums[bottom * stride + left] + sums[top + left]) / (rows * (right - left));
      const value = (gray[i] / mean - 0.55) / 0.4 * 255;
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = Math.max(0, Math.min(255, value));
    }
  }
}

/** Parole [testo, x, y, larghezza, altezza] con le righe rimesse in orizzontale: descrizione e prezzo stanno lontani, basta poco per scambiarli. */
export function straighten(boxes) {
  const words = boxes.filter((box) => box.text.trim()).map(({ text, rect, flags }) => ({ text: text.trim(), first: Boolean(flags & 1), x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top }));
  const slopes = [];
  words.forEach((word, i) => {
    const before = words[i - 1];
    const run = before && word.x + word.width / 2 - before.x - before.width / 2;
    if (before && !word.first && run > word.height) slopes.push((word.y + word.height / 2 - before.y - before.height / 2) / run);
  });
  const slope = slopes.sort((a, b) => a - b)[slopes.length >> 1] ?? 0;
  return words.map((w) => [w.text, w.x, w.y - slope * (w.x + w.width / 2), w.width, w.height]);
}

// Senza una di queste parole accanto, il totale sarebbe solo l'importo più alto fra quelli letti.
const LABEL = /tota|pagat|pagare|pagament|importo|bancomat|carta/i;
const ENOUGH_MS = 6000;

/**
 * { cents, date, shop } di una foto; `draw(scala)` ne restituisce i punti e `engine` li legge.
 * Un totale sbagliato è peggio di uno mancante: si propone solo se è l'importo più ripetuto, o se due letture diverse danno lo stesso.
 */
export async function readPhoto(engine, draw, today) {
  const readings = [];
  const start = Date.now();
  for (const scale of [1, 1.4, 0.75]) {
    const image = draw(scale);
    flatten(image);
    await engine.loadImage(image);
    const words = straighten(await engine.getTextBoxes('word'));
    const rows = toRows(words);
    const found = readReceipt(words, today);
    if (!rows.some((row) => LABEL.test(row) && amountsIn(row).includes(found.cents))) found.cents = null;
    const counts = Map.groupBy(rows.flatMap(amountsIn), (cents) => cents);
    const times = counts.get(found.cents)?.length ?? 0;
    // A pari merito con un altro importo, uno dei due può essere una cifra letta male.
    const twice = times > 1 && [...counts].every(([cents, same]) => cents === found.cents || same.length < times);
    readings.push(found);
    if (twice || readings.filter((r) => r.cents && r.cents === found.cents).length > 1) return complete(found, readings);
    if (Date.now() - start > ENOUGH_MS) break;
  }
  return complete({ ...readings[0], cents: null }, readings);
}

/** Data e negozio, se mancano, si prendono da un'altra lettura. */
const complete = (found, readings) => ({
  cents: found.cents, date: found.date ?? readings.find((r) => r.date)?.date ?? null, shop: found.shop || (readings.find((r) => r.shop)?.shop ?? ''),
});
