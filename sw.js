/* Відкрита Острозька Біблія — service worker.
 *
 * Що кешується:
 *  • шрифти (локальні файли, Google Fonts, шрифти з GitHub) — спершу кеш: вони не змінюються;
 *  • тексти книг (.txt з GitHub) — спершу кеш, а в тлі оновлення: сторінка
 *    відкривається миттєво, а виправлення тексту підтягуються при наступному
 *    відкритті (відкрита книга оновлюється сама, щойно прийде свіжа версія);
 *  • сама сторінка — спершу мережа (щоб оновлення сайту доходили одразу),
 *    а без інтернету відкривається збережена копія.
 *
 * Змінюючи цей файл, збільшуйте VERSION — старі кеші буде видалено.
 */
const VERSION = 'v1';
const CACHE_SHELL = 'ob-shell-' + VERSION;
const CACHE_FONTS = 'ob-fonts-' + VERSION;
const CACHE_TEXTS = 'ob-texts-' + VERSION;
const CURRENT_CACHES = [CACHE_SHELL, CACHE_FONTS, CACHE_TEXTS];

const SHELL_TIMEOUT_MS = 3000;
const FONT_FILE = /\.(?:otf|ttf|woff2?)$/i;
const TEXT_FILE = /\.txt$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_SHELL)
      .then((cache) => cache.add('./'))
      .catch(() => { /* офлайн під час встановлення — не страшно */ })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('ob-') && !CURRENT_CACHES.includes(key))
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(event, CACHE_SHELL));
    return;
  }

  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith('/sw.js')) return;
    if (FONT_FILE.test(url.pathname)) {
      event.respondWith(cacheFirst(event, CACHE_FONTS));
    }
    return;
  }

  if (url.hostname === 'fonts.gstatic.com') {
    event.respondWith(cacheFirst(event, CACHE_FONTS));
    return;
  }

  if (url.hostname === 'fonts.googleapis.com') {
    event.respondWith(staleWhileRevalidate(event, CACHE_FONTS, false));
    return;
  }

  if (url.hostname === 'raw.githubusercontent.com') {
    if (FONT_FILE.test(url.pathname)) {
      event.respondWith(cacheFirst(event, CACHE_FONTS));
    } else if (TEXT_FILE.test(url.pathname)) {
      event.respondWith(staleWhileRevalidate(event, CACHE_TEXTS, true));
    }
  }
});

function isCacheable(response) {
  return response && (response.ok || response.type === 'opaque');
}

async function cacheFirst(event, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(event.request, { ignoreVary: true });
  if (cached) return cached;

  const response = await fetch(event.request);
  if (isCacheable(response)) {
    event.waitUntil(cache.put(event.request, response.clone()));
  }
  return response;
}

async function staleWhileRevalidate(event, cacheName, notifyOnChange) {
  const request = event.request;
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreVary: true });
  // Копія для порівняння робиться одразу: тіло відповіді, яку отримає сторінка, вже не можна буде клонувати
  const cachedCopy = cached ? cached.clone() : null;

  const refresh = fetch(request)
    .then(async (response) => {
      if (!isCacheable(response)) return response;

      let changed = false;
      if (notifyOnChange && cachedCopy && response.ok) {
        try {
          const [oldText, newText] = await Promise.all([cachedCopy.text(), response.clone().text()]);
          changed = oldText !== newText;
        } catch (err) {
          changed = false;
        }
      }

      await cache.put(request, response.clone());
      if (changed) await notifyClients(request.url);
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }

  const fresh = await refresh;
  return fresh || Response.error();
}

async function networkFirst(event, cacheName) {
  const request = event.request;
  const cache = await caches.open(cacheName);

  const network = fetch(request).then((response) => {
    if (response && response.ok) {
      event.waitUntil(cache.put(request, response.clone()));
    }
    return response;
  });

  const fallback = async () =>
    (await cache.match(request, { ignoreSearch: true })) ||
    (await cache.match('./')) ||
    Response.error();

  const cached = await cache.match(request, { ignoreSearch: true });
  if (!cached) {
    return network.catch(fallback);
  }

  // Повільна мережа: через кілька секунд показуємо збережену копію,
  // а свіжа версія все одно підтягнеться в тлі.
  const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), SHELL_TIMEOUT_MS));
  event.waitUntil(network.catch(() => null));
  return Promise.race([network.catch(fallback), timeout]);
}

async function notifyClients(url) {
  const clients = await self.clients.matchAll({ type: 'window' });
  clients.forEach((client) => client.postMessage({ type: 'text-updated', url }));
}
