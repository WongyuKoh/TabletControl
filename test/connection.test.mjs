import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHandler } from '../server/relay.mjs'
import { previewSpec } from '../server/preview.mjs'

test('USB와 HTTPS 프록시를 통한 루프백 요청도 태블릿 계정만 사용한다', async (t) => {
  const tablet = createServer().listen(0, '127.0.0.1')
  await once(tablet, 'listening')
  const guestPort = tablet.address().port,
    origin = 'https://tablet.example'
  const handler = createHandler({ guestPort, origin, lan: false })
  tablet.on('request', handler)
  const mac = createServer(handler).listen(0, '127.0.0.1')
  await once(mac, 'listening')
  t.after(() => {
    mac.close()
    tablet.close()
  })
  const admin = 'http://127.0.0.1:' + mac.address().port + '/api/'
  const guest = 'http://127.0.0.1:' + guestPort + '/api/'
  const { token } = await (await fetch(admin + 'session')).json()
  const headers = { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const body = JSON.stringify({ enabled: true, autoPaste: false })
  const config = await (await fetch(admin + 'session', { headers, body, method: 'POST' })).json()
  assert.equal(config.origin, origin)
  assert.deepEqual(config.urls, [])
  assert.deepEqual(await (await fetch(guest + 'session', { headers: { origin } })).json(), { role: 'guest' })
  assert.equal((await fetch(guest + 'session', { headers, body, method: 'POST' })).status, 401)
  const paired = { origin, authorization: 'Bearer ' + config.pairKey }
  assert.equal((await fetch(guest + 'status', { headers: paired })).status, 200)
  assert.equal((await fetch(guest + 'preview', { headers: paired, method: 'POST' })).status, 403)
  assert.equal(
    (await fetch(guest + 'frame', { headers: { ...paired, origin: 'https://other.example' } })).status,
    403,
  )
})
test('웹 미리보기는 로컬 웹 주소와 정해진 기기 크기로 제한한다', () => {
  const spec = (url) => previewSpec({ url, device: 'phone' }, [4173, 4174])
  assert.deepEqual(spec('http://localhost:3000').options.viewport, { width: 390, height: 844 })
  for (const url of [
    'file:///Users',
    'https://user:pass@localhost',
    'http://127.0.0.1:4174',
    'https://other.example',
    'http://localhost:4173',
  ]) {
    assert.throws(() => spec(url))
  }
})
