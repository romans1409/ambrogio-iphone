// Le foto degli scontrini, come file nello spazio privato dell'app. Restano su questo iPhone: la sincronizzazione porta solo il loro nome.
const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('scontrini', { create: true });

export async function writePhoto(name, bytes) {
  const file = await (await folder()).getFileHandle(name, { create: true });
  const access = await file.createSyncAccessHandle();
  try {
    if (access.write(bytes) !== bytes.length) throw new Error('Non c\'è abbastanza spazio per la foto.');
    access.flush();
  } finally {
    access.close();
  }
}

export async function readPhoto(name) {
  try {
    return await (await (await (await folder()).getFileHandle(name)).getFile()).arrayBuffer();
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    throw new Error('La foto non è su questo iPhone: resta sul dispositivo dove l\'hai aggiunta.');
  }
}

export const removePhoto = async (name) => (await folder()).removeEntry(name);

/** Toglie le foto rimaste senza movimenti. Solo all'apertura: prima, l'eliminazione si può ancora annullare. */
export async function cleanPhotos(used) {
  const dir = await folder();
  const names = [];
  for await (const name of dir.keys()) names.push(name);
  for (const name of names) if (!used.includes(name)) await dir.removeEntry(name);
}
