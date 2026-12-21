import { hash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

// Only the app shell and Vite's compiled assets belong in the offline cache.
const shell = new Set([
  'index.html',
  'manifest.webmanifest',
  'icon.svg',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
])
const files = (await readdir('dist', { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile())
  .map(entry => relative('dist', join(entry.parentPath, entry.name)).split(sep).join('/'))
  .filter(path => shell.has(path) || (path.startsWith('assets/') && !path.endsWith('.map')))
  .sort()

if (!files.includes('index.html')) throw new Error('dist/index.html이 없습니다. 먼저 vite build를 실행하세요.')

const assets = []
for (const path of files) {
  const url = '/' + path.split('/').map(encodeURIComponent).join('/')
  assets.push([url, hash('sha256', await readFile(join('dist', path)))])
}
const version = hash('sha256', JSON.stringify(assets))
const urls = assets.map(([url]) => url)

const worker = `const prefix = 'tablet-control-shell-'
const cacheName = prefix + '${version}'
const files = new Set(${JSON.stringify(urls, null, 2)})

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    const requests = Array.from(files, path => new Request(path, {
      cache: 'no-store', redirect: 'error', credentials: 'omit',
    }))
    await cache.addAll(requests)
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names
      .filter(name => name.startsWith(prefix) && name !== cacheName)
      .map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.headers.has('range')) return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.search) return

  if (url.pathname === '/' || url.pathname === '/index.html') {
    // Fetch the latest HTML online. Only the build-time shell can be served offline.
    event.respondWith(fetch(request, { cache: 'no-store' })
      .catch(() => caches.match('/index.html', { cacheName })))
  } else if (files.has(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName })
      .then(response => response || fetch(request)))
  }
})
`

await writeFile('dist/sw.js', worker)
