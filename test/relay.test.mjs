import { tinyJpeg as jpeg } from './tiny-jpeg.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRelay } from '../server/relay.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const tablet = { host: '192.168.1.3' }

async function start(t, paste = t.mock.fn(), listPasteTargets, dist = import.meta.dirname) {
  t.mock.method(os, 'networkInterfaces', () => ({
    lan: ['192.168.1.3', '10.0.0.2', '172.16.0.1', '172.31.0.1', '172.32.0.1',
      '127.0.0.1', '203.0.113.2', '169.254.0.1'].map(address => ({ address, family: 'IPv4' })),
    other: [
      { address: '192.168.1.3', family: 'IPv4' },
      { address: '10.0.0.3', family: 'IPv4', internal: true },
      { address: '::1', family: 'IPv6' },
    ],
  }))
  const server = createRelay({ dist, paste, listPasteTargets })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const { port } = server.address()

  function call(route, { token, type, headers, body, delay } = {}) {
    const [method, path] = route.split(' ')
    return new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, method, path, headers }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          const bytes = Buffer.concat(chunks)
          resolve({ status: res.statusCode, headers: res.headers, bytes, json: () => JSON.parse(bytes) })
        })
      })
      req.on('error', reject)
      if (token) req.setHeader('Authorization', 'Bearer ' + token)
      if (type) req.setHeader('Content-Type', type)
      if (delay) {
        req.flushHeaders()
        delay.then(() => req.end(body))
      } else {
        req.end(body)
      }
    })
  }

  const host = (await call('GET /api/session')).json()
  async function configure(enabled, autoPaste = false) {
    const response = await call('POST /api/session', {
      token: host.token, type: 'application/json; charset=utf-8', body: JSON.stringify({ enabled, autoPaste }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  return { port, server, call, host, configure, paste }
}

function checkError(response, status) {
  assert.equal(response.status, status)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.match(response.json().message, /[가-힣]/)
}

function tabletKey(session) {
  const key = new URLSearchParams(new URL(session.urls[0]).hash.slice(1)).get('key')
  assert.match(key, /^[\w-]{32,}$/)
  assert.notEqual(key, session.token)
  return key
}

test('루프백 연결과 로컬 Host를 모두 확인하고 사설 IPv4만 안내한다', async t => {
  const { port, server, call, host } = await start(t)
  assert.match(host.token, /^[\w-]{32,}$/)
  const urls = ['192.168.1.3', '10.0.0.2', '172.16.0.1', '172.31.0.1'].map(ip => `http://${ip}:${port}`)
  assert.deepEqual(host, { role: 'host', token: host.token, urls, enabled: false, autoPaste: false })
  const local = await call('GET /api/session', { headers: { host: 'localhost:' + port } })
  assert.deepEqual(local.json(), host)
  assert.equal(local.headers['cache-control'], 'no-store')
  for (const name of [tablet.host, 'localhost.example', '127.0.0.1.example']) {
    const guest = await call('GET /api/session', { headers: { host: name } })
    assert.deepEqual(guest.json(), { role: 'guest' })
  }
  server.prependOnceListener('request', req => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: '192.168.1.4' })
  })
  const remote = await call('GET /api/session', { headers: { host: 'localhost', 'x-forwarded-for': '127.0.0.1' } })
  assert.deepEqual(remote.json(), { role: 'guest' })
})

test('다른 사이트에서 온 요청과 잘못된 세션 설정을 거절한다', async t => {
  const { port, call, host } = await start(t)
  const { token } = host
  for (const headers of [{ origin: 'null' }, { origin: 'http://attacker.example' }, { 'sec-fetch-site': 'same-site' }]) {
    checkError(await call('GET /api/session', { headers }), 403)
    checkError(await call('POST /api/session', { token, headers }), 403)
  }
  const headers = { origin: 'http://127.0.0.1:' + port, 'sec-fetch-site': 'same-origin' }
  assert.deepEqual((await call('GET /api/status', { token, headers })).json(), { sharing: false, autoPaste: false })
  checkError(await call('GET /api/status'), 401)
  checkError(await call('GET /api/status', { token: 'bad' }), 401)
  checkError(await call('GET /api/missing', { token }), 404)
  checkError(await call('POST /api/session', { token, type: 'text/plain', body: '{}' }), 415)
  for (const body of ['{', 'null', '{}', '{"enabled":"true","autoPaste":false}', '{"enabled":true}']) {
    checkError(await call('POST /api/session', { token, type: 'application/json', body }), 400)
  }
  assert.deepEqual((await call('GET /api/session')).json(), host)
})

test('공유 중 설정 변경은 키를 유지하고 중단 후에는 키와 화면을 폐기한다', async t => {
  const { call, host, configure } = await start(t)
  const session = await configure(true)
  const token = tabletKey(session)
  assert.equal(session.enabled, true)
  assert.deepEqual(session.urls, host.urls.map(url => url + '/#key=' + token))
  assert.equal(tabletKey(await configure(true, true)), token)
  const guest = { token, headers: tablet }
  assert.deepEqual((await call('GET /api/status', guest)).json(), { sharing: true, autoPaste: true })
  for (const route of ['POST /api/session', 'PUT /api/frame', 'DELETE /api/frame']) {
    checkError(await call(route, guest), 403)
  }
  const put = await call('PUT /api/frame', { token: host.token, type: 'image/png', body: png })
  assert.equal(put.status, 204)
  assert.deepEqual(await configure(false), host)
  for (const route of ['GET /api/status', 'GET /api/frame', 'POST /api/attach']) {
    checkError(await call(route, guest), 401)
  }
  assert.notEqual(tabletKey(await configure(true)), token)
  checkError(await call('GET /api/frame', guest), 401)
  assert.equal((await call('GET /api/frame', host)).status, 204)
})

test('마지막 JPEG 또는 PNG만 제공하고 ETag로 재전송을 줄인다', async t => {
  const { call, host, configure } = await start(t)
  const guest = { token: tabletKey(await configure(true)), headers: tablet }
  assert.equal((await call('GET /api/frame', guest)).status, 204)
  let etag
  for (const [type, body] of [['image/jpeg', jpeg], ['image/png', png]]) {
    assert.equal((await call('PUT /api/frame', { token: host.token, type, body })).status, 204)
    const frame = await call('GET /api/frame', guest)
    assert.equal(frame.status, 200)
    assert.deepEqual(frame.bytes, body)
    assert.equal(frame.headers['content-type'], type)
    assert.equal(frame.headers['cache-control'], 'no-store')
    assert.notEqual(frame.headers.etag, etag)
    etag = frame.headers.etag
    const cached = await call('GET /api/frame', { token: host.token, headers: { 'if-none-match': etag } })
    assert.equal(cached.status, 304)
    assert.equal(cached.bytes.length, 0)
  }
  assert.equal((await call('DELETE /api/frame', host)).status, 204)
  assert.equal((await call('GET /api/frame', guest)).status, 204)
})

test('첨부에 PNG와 자동 붙여넣기 설정을 넘기고 중복 요청을 제한한다', async t => {
  const result = { status: 'pasted', message: '붙여넣었습니다.' }
  const paste = t.mock.fn(async () => result)
  const { call, host, configure } = await start(t, paste)
  const token = tabletKey(await configure(true, true))
  const upload = { type: 'image/png', body: png }
  const response = await call('POST /api/attach', { ...upload, token, headers: tablet })
  assert.deepEqual(response.json(), result)
  checkError(await call('POST /api/attach', { ...upload, token: host.token }), 429)
  assert.equal(paste.mock.callCount(), 1)
  assert.deepEqual(paste.mock.calls[0].arguments, [png, { autoPaste: true }])
})

test('공유 전에도 호스트가 복사할 수 있다', async t => {
  const result = { status: 'copied', message: '복사했습니다.' }
  const paste = t.mock.fn(async () => result)
  const { call, host } = await start(t, paste)
  const response = await call('POST /api/attach', { token: host.token, type: 'image/png', body: png })
  assert.deepEqual(response.json(), result)
  assert.deepEqual(paste.mock.calls[0].arguments, [png, { autoPaste: false }])
})

test('붙여넣기 실패 시 내부 오류 내용을 노출하지 않는다', async t => {
  const { call, host } = await start(t, async () => { throw new Error('private error') })
  const response = await call('POST /api/attach', { token: host.token, type: 'image/png', body: png })
  checkError(response, 500)
  assert.doesNotMatch(response.json().message, /private error/)
})

test('잘못된 형식, 손상된 이미지와 크기 제한을 넘은 본문을 거절한다', async t => {
  const { call, host: { token }, paste } = await start(t)
  const attach = 'POST /api/attach'
  const put = 'PUT /api/frame'
  const type = 'image/png'
  checkError(await call(attach, { token, type: 'image/jpeg', body: jpeg }), 415)
  checkError(await call(attach, { token, type, body: jpeg }), 400)
  checkError(await call(attach, { token, type, body: png.subarray(0, -1) }), 400)
  const badCrc = Buffer.from(png)
  badCrc[32] ^= 1
  checkError(await call(attach, { token, type, body: badCrc }), 400)
  checkError(await call(put, { token, type: 'image/jpeg', body: png }), 400)
  const badMarker = Buffer.from(jpeg)
  badMarker.writeUInt16BE(65535, 4)
  checkError(await call(put, { token, type: 'image/jpeg', body: badMarker }), 400)
  checkError(await call(put, { token, type, body: '' }), 400)
  const headers = { 'content-length': 20 * 1024 * 1024 + 1 }
  checkError(await call(attach, { token, type, headers }), 413)
  const chunked = { 'transfer-encoding': 'chunked' }
  checkError(await call(put, { token, type, headers: chunked, body: Buffer.alloc(15 * 1024 * 1024 + 1) }), 413)
  assert.equal(paste.mock.callCount(), 0)
})

test('공유 중단 전에 시작된 화면과 첨부도 업로드 완료 시 다시 확인한다', async t => {
  const { server, call, host, configure, paste } = await start(t)
  const token = tabletKey(await configure(true))
  const { promise: delay, resolve } = Promise.withResolvers()
  const upload = { type: 'image/png', body: png, delay }
  const receiving = once(server, 'request')
  const frame = call('PUT /api/frame', { ...upload, token: host.token })
  await receiving
  const attaching = once(server, 'request')
  const attach = call('POST /api/attach', { ...upload, token, headers: tablet })
  await attaching
  checkError(await call('POST /api/attach', { token, type: 'image/png', body: png }), 429)
  await configure(false)
  await configure(true)
  resolve()
  checkError(await frame, 409)
  checkError(await attach, 401)
  assert.equal((await call('GET /api/frame', host)).status, 204)
  assert.equal(paste.mock.callCount(), 0)
})

test('화면 업로드가 겹쳐도 나중에 보낸 화면을 유지한다', async t => {
  const { server, call, host, configure } = await start(t)
  const guest = { token: tabletKey(await configure(true)) }
  for (const newerFirst of [false, true]) {
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    const receiving = once(server, 'request')
    const older = call('PUT /api/frame', { token: host.token, type: 'image/jpeg', body: jpeg, delay: first.promise })
    await receiving
    const overlapping = once(server, 'request')
    const newer = call('PUT /api/frame', { token: host.token, type: 'image/png', body: png, delay: second.promise })
    await overlapping
    if (newerFirst) {
      second.resolve()
      assert.equal((await newer).status, 204)
      first.resolve()
      checkError(await older, 409)
    } else {
      first.resolve()
      assert.equal((await older).status, 204)
      second.resolve()
      assert.equal((await newer).status, 204)
    }
    assert.deepEqual((await call('GET /api/frame', guest)).bytes, png)
  }
})

test('정적 파일은 지정한 디렉터리 안에서만 제공한다', async t => {
  const { call } = await start(t)
  const file = await call('GET /relay.test.mjs?v=1', { headers: { range: 'bytes=0-1' } })
  assert.equal(file.status, 200)
  assert.match(file.headers['content-type'], /^text\/javascript/)
  assert.equal(file.headers['accept-ranges'], undefined)
  assert.equal(file.headers['content-range'], undefined)
  assert.equal(file.headers['cache-control'], 'no-store')
  assert.equal(file.headers['cross-origin-resource-policy'], 'same-origin')
  assert.equal(file.headers['x-content-type-options'], 'nosniff')
  assert.ok(file.bytes.length > 0)
  assert.equal((await call('HEAD /relay.test.mjs')).bytes.length, 0)
  checkError(await call('GET /missing.js'), 404)
  for (const path of ['../server/relay.mjs', '%2e%2e%2fserver/relay.mjs', '..%5cserver/relay.mjs', '.hidden.js']) {
    checkError(await call('GET /' + path), 404)
  }
  checkError(await call('GET /%zz.js'), 400)
})

test('정적 MP4는 전체와 단일 바이트 범위를 제공한다', async t => {
  const dist = await mkdtemp(join(os.tmpdir(), 'tablet-guide-'))
  t.after(() => rm(dist, { recursive: true, force: true }))
  const guide = join(dist, 'guide')
  const video = Buffer.from([0, 10, 20, 30, 40, 255])
  await mkdir(guide)
  await writeFile(join(guide, 'tour.mp4'), video)
  const { call } = await start(t, undefined, undefined, dist)
  const path = '/guide/tour.mp4'

  for (const headers of [
    {},
    { range: 'items=0-1' },
    { range: 'bytes=-' },
    { range: 'bytes=4-2' },
    { range: 'bytes=0-1,4-5' },
    { range: 'bytes=0-1', 'if-range': '"old-etag"' },
  ]) {
    const full = await call(`GET ${path}`, { headers })
    assert.equal(full.status, 200, headers.range)
    assert.equal(full.headers['content-type'], 'video/mp4')
    assert.equal(full.headers['content-length'], String(video.length))
    assert.equal(full.headers['accept-ranges'], 'bytes')
    assert.equal(full.headers['content-range'], undefined)
    assert.deepEqual(full.bytes, video)
  }

  const head = await call(`HEAD ${path}`, { headers: { range: 'bytes=0-1' } })
  assert.equal(head.status, 200)
  assert.equal(head.headers['content-length'], String(video.length))
  assert.equal(head.headers['content-range'], undefined)
  assert.equal(head.bytes.length, 0)

  for (const [range, start, end] of [
    ['bytes=0-1', 0, 1],
    ['Bytes= 2-', 2, 5],
    ['bytes=-2', 4, 5],
    ['bytes=5-90071992547409930', 5, 5],
    ['bytes=-90071992547409930', 0, 5],
  ]) {
    const part = await call(`GET ${path}`, { headers: { range } })
    assert.equal(part.status, 206, range)
    assert.equal(part.headers['content-type'], 'video/mp4')
    assert.equal(part.headers['accept-ranges'], 'bytes')
    assert.equal(part.headers['content-range'], `bytes ${start}-${end}/${video.length}`)
    assert.equal(part.headers['content-length'], String(end - start + 1))
    assert.equal(part.headers['cache-control'], 'no-store')
    assert.match(part.headers['content-security-policy'], /media-src 'self'/)
    assert.deepEqual(part.bytes, video.subarray(start, end + 1))
  }

  for (const range of ['bytes=6-8', 'bytes=90071992547409930-', 'bytes=-0']) {
    const invalid = await call(`GET ${path}`, { headers: { range } })
    assert.equal(invalid.status, 416, range)
    assert.equal(invalid.headers['content-range'], `bytes */${video.length}`)
    assert.equal(invalid.headers['content-length'], '0')
    assert.equal(invalid.bytes.length, 0)
  }
  checkError(await call('GET /guide/%2e%2e/guide/tour.mp4', { headers: { range: 'bytes=0-1' } }), 404)
})

test('붙여넣을 앱은 Mac에서만 선택하고, 대상이 바뀐 뒤 이전 첨부는 거부한다', async (t) => {
  const target = { id: 'com.example.canvas', name: '다른 도구' }
  const list = t.mock.fn(async () => [target, { id: 'com.example.hidden', name: '두 번째 앱' }])
  const paste = t.mock.fn(async () => ({ status: 'pasted', message: '이미지 수신' }))
  const { call, host, configure } = await start(t, paste, list)
  const token = tabletKey(await configure(true, true))
  const settings = { enabled: true, autoPaste: true, pasteTarget: target.id }
  const select = (key, params = settings) =>
    call('POST /api/session', { token: key, type: 'application/json', body: JSON.stringify(params) })
  checkError(await call('GET /api/paste-targets', { token }), 403)
  assert.equal(list.mock.callCount(), 0)
  checkError(await select(host.token), 400)
  const apps = await call('GET /api/paste-targets', { token: host.token })
  assert.deepEqual(apps.json()[0], target)
  checkError(await select(token), 403)
  for (const bad of [null, {}, 'unknown', 'app;', 'a/b', 'com.example.other']) {
    checkError(await select(host.token, { ...settings, pasteTarget: bad }), 400)
  }
  assert.equal(tabletKey((await select(host.token)).json()), token)
  assert.deepEqual((await call('GET /api/status', { token })).json(), {
    sharing: true,
    autoPaste: true,
    pasteTarget: target,
  })
  const attach = (id) =>
    call('POST /api/attach', { token, headers: { 'X-Attachment-Target': id }, body: png, type: 'image/png' })
  checkError(await attach('com.t3tools.t3code'), 409)
  checkError(await attach('com.example.hidden'), 409)
  assert.equal(paste.mock.callCount(), 0)
  assert.equal((await attach(target.id)).status, 200)
  assert.deepEqual(paste.mock.calls[0].arguments, [png, { autoPaste: true, target }])
  assert.equal((await configure(false)).pasteTarget, undefined)
})
