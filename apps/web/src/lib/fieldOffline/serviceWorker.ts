/**
 * Field slice F7a: the Field app's service worker, as text (app/field-sw.js/route.ts serves it). It does two things:
 *
 * - keeps the app's own files: the offline page and its scripts, styles and fonts, one set per build;
 * - shows that page when a Field address can't be reached.
 *
 * It never keeps a signed-in page or an API answer: people's data lives in the per-person store (lib/fieldOffline/db).
 * It is registered for `<base>/field` and also checks every address itself, because a worker's scope is a plain prefix
 * and this domain also serves 1.0 and the rest of 2.0. A new version waits until the person taps Update; it never
 * touches the queue.
 */
export const serviceWorkerSource = ({ base, build }: { base: string; build: string }) => `// Forge Field, build ${build.replace(/[^\w.-]/g, '')}
const BASE = ${JSON.stringify(base)}
const BUILD = ${JSON.stringify(build)}
const PREFIX = 'forge-field-shell:' + BASE + ':'
const CACHE = PREFIX + BUILD
const SHELL = BASE + '/field-offline'
const ASSETS = BASE + '/_next/static/'
const PATIENCE = 12000

const inField = path => path === BASE + '/field' || path.startsWith(BASE + '/field/')

const collect = text => [...new Set((text.match(/static\\/(?:chunks|css|media)\\/[\\w\\-.\\/%()\\[\\]~@]+?\\.(?:js|css|woff2)/g) || []).map(path => BASE + '/_next/' + path))]

const keep = async (cache, url) => {
  if (await cache.match(url)) return
  const response = await fetch(url, { credentials: 'omit' })

  // A file named in the page but not published is not needed to open it.
  if (response.status === 404) return
  if (!response.ok) throw new Error('Unable to keep ' + url)
  const css = url.endsWith('.css') ? await response.clone().text() : ''

  await cache.put(url, response)
  await Promise.all([...css.matchAll(/url\\(["']?([^"')]+\\.woff2)/g)].map(match => new URL(match[1], new URL(url, self.location.origin)).pathname).filter(path => path.startsWith(ASSETS)).map(path => keep(cache, path)))
}

const install = async () => {
  const cache = await caches.open(CACHE)

  // Asked for without cookies, so it is the same page for everyone and holds nobody's data.
  const page = await fetch(SHELL, { credentials: 'omit', cache: 'no-store', redirect: 'error' })

  if (!page.ok) throw new Error('The offline page is not available')
  const html = await page.clone().text()

  await Promise.all(collect(html).map(url => keep(cache, url)))
  await cache.put(SHELL, page)
}

self.addEventListener('install', event => event.waitUntil(install()))

self.addEventListener('activate', event =>
  event.waitUntil(
    caches
      .keys()
      .then(names => Promise.all(names.filter(name => name.startsWith(PREFIX) && name !== CACHE).map(name => caches.delete(name))))
      .then(() => self.clients.claim())
  )
)

self.addEventListener('message', event => {
  const data = event.data || {}

  if (data.type === 'SKIP_WAITING') self.skipWaiting()

  // Files the open page has loaded by itself (languages, for example), which the offline page may need too.
  if (data.type === 'KEEP' && Array.isArray(data.paths)) {
    event.waitUntil(caches.open(CACHE).then(cache => Promise.all(data.paths.filter(path => typeof path === 'string' && path.startsWith(ASSETS)).slice(0, 200).map(path => keep(cache, path).catch(() => {})))))
  }
})

// Signing out elsewhere (1.0, or an expired session) is only seen here as a redirect: the saved copies go then too.
const forgetIfSignedOut = async () => {
  const me = await fetch(BASE + '/field/offline/me', { cache: 'no-store' })

  if (me.status !== 401 && me.status !== 403) return
  const db = await new Promise(resolve => {
    const request = indexedDB.open('forge-field-offline')

    request.onupgradeneeded = () => request.transaction.abort()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
  })

  if (!db) return
  try {
    const change = db.transaction(['meta', 'cache'], 'readwrite')

    // Only what can be read back from the server. Unsent work stays, for the person who wrote it.
    change.objectStore('meta').delete('active')
    change.objectStore('cache').clear()
    await new Promise(resolve => { change.oncomplete = change.onerror = change.onabort = resolve })
  } finally {
    db.close()
  }
}

const shell = async () => {
  const page = await caches.open(CACHE).then(cache => cache.match(SHELL))

  return page || new Response('No connection. Connect to the internet and open Forge Field again.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}

const navigate = async event => {
  let timer
  const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), PATIENCE) })
  const response = await Promise.race([fetch(event.request).catch(() => null), late])

  clearTimeout(timer)
  if (!response || [502, 503, 504].includes(response.status)) return shell()
  if (response.type === 'opaqueredirect') event.waitUntil(forgetIfSignedOut().catch(() => {}))

  return response
}

self.addEventListener('fetch', event => {
  const { request } = event

  if (request.method !== 'GET') return
  const url = new URL(request.url)

  if (url.origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    if (inField(url.pathname)) event.respondWith(navigate(event))

    return
  }

  if (url.pathname.startsWith(ASSETS)) event.respondWith(caches.open(CACHE).then(cache => cache.match(url.pathname)).then(kept => kept || fetch(request)))
})
`
