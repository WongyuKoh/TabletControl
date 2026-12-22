import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRelay } from '../server/relay.mjs'
import { openWeb } from '../server/web-control.mjs'
import { createWebSessions, localSite } from '../server/web-sessions.mjs'

test('로그인 저장 범위는 경로와 보기 종류를 제외한 로컬 웹 출처로 제한한다', () => {
  assert.equal(localSite('http://LOCALHOST:3000/account?a=1#b'), 'http://localhost:3000')
  assert.equal(localSite('https://[::1]:443/'), 'https://[::1]')
  assert.equal(localSite('https://127.0.0.1:3000'), 'https://127.0.0.1:3000')
  for (const url of [null, '', 'https://localhost.example', 'https://user@localhost', 'file:///tmp/']) {
    assert.equal(localSite(url), undefined)
  }
})

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

test('관리자만 웹 조작이 끝난 후 해당 주소의 저장 정보를 지울 수 있다', async (t) => {
  const clearWebSession = t.mock.fn()
  const controllers = { clearWebSession, openWeb: async () => ({ close() {} }) }
  const base = await listen(t, createRelay({ guestPort: 1, lan: false, controllers }))
  const { token } = await (await fetch(base + '/api/session')).json()
  const request = (path, method, key, data) =>
    fetch(base + '/api/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const url = 'http://localhost:3000'
  const clear = async (key) => (await request('web-session', 'DELETE', key, { url })).status
  assert.equal(await clear('unknown'), 401)
  const { pairKey } = await (
    await request('session', 'POST', token, { enabled: true, autoPaste: false })
  ).json()
  assert.equal(await clear(pairKey), 403)
  const { id } = await (await request('control', 'POST', token, { url, device: 'web', kind: 'web' })).json()
  assert.equal(await clear(token), 409)
  assert.equal((await request('control', 'PUT', token, { id })).status, 204)
  assert.equal(await clear(token), 409)
  assert.equal(clearWebSession.mock.callCount(), 0)
  assert.equal((await request('control', 'DELETE', token, { id })).status, 204)
  assert.equal(await clear(token), 204)
  assert.deepEqual(
    clearWebSession.mock.calls.map((call) => call.arguments),
    [[url]],
  )
})

const chrome = existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
test(
  '재연결, 포트 분리, 로그아웃과 주소별 삭제를 실제 Chrome에서 확인한다',
  { skip: !chrome, timeout: 45000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'tablet-login-'))
    const sessions = createWebSessions(root)
    t.after(async () => {
      await sessions.shutdown()
      await rm(root, { recursive: true, force: true })
    })
    await assert.rejects(sessions.clear('https://example.com'), { status: 400 })

    let report
    const serve = (req, res) => {
      if (req.url.startsWith('/state?')) {
        report = {
          cookies: (req.headers.cookie || '').split('; ').filter(Boolean).sort(),
          data: req.url.slice(7),
        }
        return res.writeHead(204).end()
      }
      if (req.url === '/login')
        res.setHeader('Set-Cookie', ['sid=one; HttpOnly; Path=/', 'keep=two; HttpOnly; Path=/; Max-Age=3600'])
      if (req.url === '/logout')
        res.setHeader('Set-Cookie', ['sid=; Path=/; Max-Age=0', 'keep=; Path=/; Max-Age=0'])
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<script>
      const db = indexedDB.open('local', 1)
      db.onupgradeneeded = () => db.result.createObjectStore('auth')
      db.onsuccess = () => {
        const tx = db.result.transaction('auth','readwrite')
        const store = tx.objectStore('auth')
        if (location.pathname === '/login') {
          localStorage.setItem('user', 'test')
          store.put('active','state')
        } else if (location.pathname === '/logout') {
          localStorage.clear()
          store.clear()
        }
        const state = store.get('state')
        tx.oncomplete = () => fetch('/state?' + [localStorage.getItem('user'), state.result].join(','))
      }
    </script>`)
    }
    const ip = await listen(t, createServer(serve))
    const a = ip.replace('127.0.0.1', 'localhost')
    const b = (await listen(t, createServer(serve))).replace('127.0.0.1', 'localhost')
    const loggedIn = { cookies: ['keep=two', 'sid=one'], data: 'test,active' }
    const empty = { cookies: [], data: ',' }
    async function visit(url, expected, device = 'web') {
      report = undefined
      const web = await openWeb({ url, device }, [], undefined, sessions)
      await t.waitFor(() => assert.ok(report), { timeout: 4000 })
      assert.deepEqual(report, expected)
      return web
    }
    const first = await visit(a + '/login', loggedIn)
    const [profile] = await readdir(root)
    assert.equal((await stat(join(root, profile))).mode & 0o077, 0)
    await assert.rejects(sessions.clear(a), { status: 409 })
    await assert.rejects(createWebSessions(root).clear(a), { status: 409 })
    const closing = first.close()
    await (await visit(a + '/account', loggedIn, 'tablet')).close()
    await closing
    await (await visit(ip + '/account', empty)).close()
    await (await visit(b + '/account', empty)).close()
    await (await visit(b + '/login', loggedIn)).close()
    await sessions.clear(a + '/another?query')
    await (await visit(a + '/account', empty)).close()
    await (await visit(b + '/account', loggedIn, 'phone')).close()
    await (await visit(b + '/logout', empty)).close()
    await (await visit(b + '/account', empty)).close()
  },
)
