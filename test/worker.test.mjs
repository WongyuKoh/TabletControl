import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const script = fileURLToPath(new URL('../scripts/build-worker.mjs', import.meta.url))
const origin = 'https://tablet.test'

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'tablet-worker-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const dist = join(cwd, 'dist')
  const write = (path, content) => writeFile(join(dist, path), content)
  await cp(new URL('../public/', import.meta.url), dist, { recursive: true })
  await mkdir(join(dist, 'assets/nested'), { recursive: true })
  await mkdir(join(dist, 'api'))
  await write('index.html', '<p>v1</p>')
  await write('assets/app.js', 'v1')
  await write('assets/app.js.map', '{}')
  await write('assets/nested/펜 그림.svg', '<svg/>')
  await write('api/window.png', 'private')
  return {
    write,
    build() {
      execFileSync(process.execPath, [script], { cwd })
      return readFile(join(dist, 'sw.js'), 'utf8')
    },
  }
}

function loadWorker(source, storage = new Map()) {
  const handlers = {}
  const self = {
    location: new URL(origin),
    addEventListener(name, handler) { handlers[name] = handler },
    skipWaiting() {},
    clients: { claim() {} },
  }
  const caches = {
    keys: async () => [...storage.keys()],
    delete: async name => storage.delete(name),
    open: async name => ({
      addAll: async requests => storage.set(name, new Set(requests.map(request => request.url))),
    }),
    match: async (path, { cacheName }) => {
      if (storage.get(cacheName)?.has(new URL(path, origin).href)) return 'cached ' + path
    },
  }
  let online = false
  runInNewContext(source, {
    self, caches, URL,
    Request: class extends Request {
      constructor(path, options) { super(new URL(path, origin), options) }
    },
    fetch: async () => {
      if (!online) throw new TypeError('offline')
      return 'network'
    },
  })

  return {
    storage,
    goOnline() { online = true },
    run(name, request) {
      let result
      const capture = promise => { result = promise }
      handlers[name]({ request, waitUntil: capture, respondWith: capture })
      return result
    },
    fetch(path, options) { return this.run('fetch', new Request(new URL(path, origin), options)) },
  }
}

test('설치한 셸과 중첩 자산을 오프라인에서 열고 온라인에서는 최신 HTML을 요청한다', async t => {
  const { build } = await fixture(t)
  const worker = loadWorker(await build())
  await worker.run('install')
  await worker.run('activate')
  assert.equal(await worker.fetch('/'), 'cached /index.html')
  assert.equal(await worker.fetch('/index.html'), 'cached /index.html')
  assert.equal(await worker.fetch('/assets/app.js'), 'cached /assets/app.js')
  const pen = encodeURI('/assets/nested/펜 그림.svg')
  assert.equal(await worker.fetch(pen), 'cached ' + pen)
  assert.equal(await worker.fetch('/manifest.webmanifest'), 'cached /manifest.webmanifest')
  worker.goOnline()
  assert.equal(await worker.fetch('/'), 'network')
})

test('API와 동적 요청, 외부 요청은 설치 캐시와 fetch 처리에서 제외한다', async t => {
  const { build } = await fixture(t)
  const worker = loadWorker(await build())
  await worker.run('install')
  const [entries] = worker.storage.values()
  for (const path of [
    '/api/window.png', '/api', '/capture', '/sw.js', '/assets/app.js.map',
    '/?token=private', '/assets/app.js?v=2', 'https://other.test/assets/app.js',
  ]) {
    assert.equal(entries.has(new URL(path, origin).href), false, path)
    assert.equal(worker.fetch(path), undefined, path)
  }
  assert.equal(worker.fetch('/assets/app.js', { method: 'POST' }), undefined)
  assert.equal(worker.fetch('/assets/app.js', { headers: { Range: 'bytes=0-1' } }), undefined)
})

test('같은 빌드는 동일한 워커를 만들고 자산이 바뀌면 이전 앱 캐시만 정리한다', async t => {
  const { build, write } = await fixture(t)
  const source = await build()
  await write('api/window.png', 'different')
  assert.equal(await build(), source)
  const storage = new Map([['other-app', new Set()]])
  await loadWorker(source, storage).run('install')
  const previous = [...storage.keys()].at(-1)
  await write('assets/app.js', 'v2')
  const updated = loadWorker(await build(), storage)
  await updated.run('install')
  assert.equal(storage.size, 3)
  await updated.run('activate')
  assert.equal(storage.size, 2)
  assert.ok(storage.has('other-app'))
  assert.ok(!storage.has(previous))
  assert.equal(await updated.fetch('/'), 'cached /index.html')
})
