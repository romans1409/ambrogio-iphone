// Icone disegnate qui, su una griglia di 16: i font di Windows non esistono su Mac.
const ICONS = {
  home: 'M2.5 7.2 8 2.5l5.5 4.7v6.3H10V9.7H6v3.8H2.5z',
  add: 'M8 2.5v11M2.5 8h11',
  history: 'M2.4 6A5.9 5.9 0 1 1 2.1 8M2.2 2.6V6h3.4M8 4.8V8.3h2.6',
  camera: 'M2.7 4.5h2.2L6 2.7h4l1.1 1.8h2.2a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1H2.7a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1zM10.6 8.7a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0z',
  budget: 'M6.8 3.2a5.6 5.6 0 1 0 6 6h-6zM9.4 1.8v4.8h4.8a4.8 4.8 0 0 0-4.8-4.8z',
  repeat: 'M2.3 8.5V7a3 3 0 0 1 3-3h7.5M10.7 1.8 13 4l-2.3 2.2M13.7 7.5V9a3 3 0 0 1-3 3H3.2M5.3 9.8 3 12l2.3 2.2',
  flag: 'M3 14.2V2.5h10.3L10.8 6l2.5 3.5H3',
  card: 'M2.7 3.7h10.6a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1H2.7a1 1 0 0 1-1-1V4.7a1 1 0 0 1 1-1zM1.7 6.7h12.6M10 9.8h2',
  chart: 'M2 2.5v11h12M5 11V8.5M8 11V4.5M11 11V6.8',
  settings: 'M2 4.5h6.5M12.3 4.5H14M2 11.5h1.7M7.5 11.5H14M12.3 4.5a1.9 1.9 0 1 1-3.8 0 1.9 1.9 0 0 1 3.8 0zM7.5 11.5a1.9 1.9 0 1 1-3.8 0 1.9 1.9 0 0 1 3.8 0z',
  tag: 'M2.5 2.5h5.3l5.8 5.8-5.3 5.3-5.8-5.8zM6.4 5.5a.9.9 0 1 1-1.8 0 .9.9 0 0 1 1.8 0z',
  more: 'M4.6 8A1.2 1.2 0 1 1 2.2 8a1.2 1.2 0 0 1 2.4 0zM9.2 8a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0zM13.8 8a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0z',
  previous: 'M10 3 5 8l5 5',
  next: 'M6 3l5 5-5 5',
  back: 'M13.3 8H3M7.2 3.8 3 8l4.2 4.2',
  undo: 'M5.6 2.8 2.5 5.9 5.6 9M2.5 5.9h7a3.8 3.8 0 0 1 0 7.6H5.8',
  edit: 'M11.2 2.3a1.77 1.77 0 0 1 2.5 2.5L5.4 13.1l-3.3.8.8-3.3z',
  remove: 'M2 4h12M6 4a2 2 0 0 1 4 0M3.4 4l.8 9.5h7.6l.8-9.5M6.7 6.7V11M9.3 6.7V11',
  archive: 'M2 2.8h12v3H2zM3 5.8v7.4h10V5.8M6.3 8.5h3.4',
  transfer: 'M2.5 5.2h11M11 2.7l2.5 2.5L11 7.7M13.5 10.8h-11M5 8.3l-2.5 2.5L5 13.3',
};

/** Tracciato di un'icona. Un nome sbagliato si vede subito, invece di lasciare un vuoto. */
export function iconPath(name) {
  if (!ICONS[name]) throw new Error(`Icona sconosciuta: ${name}`);
  return ICONS[name];
}
