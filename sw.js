// Tiene una copia dell'app sul telefono, così si apre senza rete. Elenco e versione li scrive scripts/iphone.js.
import { FILES, VERSION } from './files.js';

self.addEventListener('install', (event) => event.waitUntil((async () => {
  const cache = await caches.open(VERSION);
  await cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })));
  await self.skipWaiting();
})()));

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('ambrogio-') && name !== VERSION) await caches.delete(name);
  await self.clients.claim();
})()));

// Solo i file dell'app: ciò che va a Dropbox non passa mai da qui.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(caches.match(event.request, { ignoreSearch: true }).then((saved) => saved ?? fetch(event.request)));
});
