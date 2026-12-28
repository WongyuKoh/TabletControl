import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeConnectTarget } from '../site/connect-target.mjs'

const key = 'Az_-' + 'j'.repeat(39)

test('전체 연결 링크는 같은 오리진의 루트로 이동하면서 프래그먼트만 보존한다', () => {
  for (const origin of [
    'http://192.168.0.10:4174',
    'http://localhost:4174',
    'http://[::1]:4174',
    'https://my-mac.example.ts.net',
  ]) {
    const href = `${origin}/#key=${key}`
    assert.deepEqual(normalizeConnectTarget(href), { ok: true, origin, href, hasKey: true })
  }

  assert.deepEqual(normalizeConnectTarget(`  HTTPS://MY-MAC.EXAMPLE.TS.NET:443#key=${key}\n`), {
    ok: true,
    origin: 'https://my-mac.example.ts.net',
    href: `https://my-mac.example.ts.net/#key=${key}`,
    hasKey: true,
  })
})

test('로컬 주소는 포트를 추측하지 않고 HTTP로 보정한다', () => {
  for (const address of [
    'localhost:4174',
    '127.0.0.1:4174',
    '[::1]',
    '10.2.3.4',
    '172.16.1.2:4174',
    '172.31.1.2',
    '192.168.0.10:4174',
  ]) {
    const origin = `http://${address}`
    assert.deepEqual(normalizeConnectTarget(address), { ok: true, origin, href: `${origin}/`, hasKey: false })
  }
})

test('도메인과 정상 공개 IP는 HTTPS를 사용한다', () => {
  for (const [address, origin] of [
    ['my-mac.example.ts.net:4242', 'https://my-mac.example.ts.net:4242'],
    ['https://münchen.example.org', 'https://xn--mnchen-3ya.example.org'],
    ['1.1.1.1:443', 'https://1.1.1.1'],
    ['https://[2606:4700:4700::1111]', 'https://[2606:4700:4700::1111]'],
  ]) {
    assert.deepEqual(normalizeConnectTarget(address), { ok: true, origin, href: `${origin}/`, hasKey: false })
  }
})

test('연결 키가 없어도 호스트 관리 주소와 태블릿 주소를 열 수 있다', () => {
  for (const origin of ['http://localhost:4173', 'http://192.168.0.10:4174']) {
    assert.deepEqual(normalizeConnectTarget(origin), { ok: true, origin, href: `${origin}/`, hasKey: false })
  }
  assert.deepEqual(normalizeConnectTarget('   '), { ok: false, reason: 'empty' })
})

test('HTTP 허용 범위 밖의 명시적 주소는 HTTPS로 바꾸지 않고 거부한다', () => {
  for (const address of [
    'http://my-mac.example.ts.net',
    'http://1.1.1.1',
    'http://172.15.0.1',
    'http://172.32.0.1',
    'http://169.254.1.2',
    'http://100.64.1.2',
    'http://127.0.0.2',
    'http://[fe80::1]',
    'http://localhost.evil.example',
    'http://localhost.',
  ]) {
    assert.deepEqual(normalizeConnectTarget(address), { ok: false, reason: 'http-host' }, address)
  }
})

test('HTTPS는 공개 주소 형식이 아닌 이름이나 로컬 주소를 거부한다', () => {
  for (const address of [
    'https://printer',
    'https://device.local',
    'https://localhost',
    'https://192.168.1.2',
    'https://[::1]',
    'https://100.64.1.2',
    'https://bad_host.example.org',
    'https://-bad.example.org',
    'https://a..example.org',
  ]) {
    assert.equal(normalizeConnectTarget(address).ok, false, address)
  }
})

test('다른 스킴, 사용자 정보, 모호한 호스트 표기와 잘못된 포트를 거부한다', () => {
  for (const address of [
    'javascript:alert(1)',
    'data:text/html,test',
    'file:///etc/hosts',
    'blob:https://example.org/123',
    'ftp://example.org',
    '//example.org',
    'https:/example.org',
    'http:///localhost:4174',
    'https://user:password@example.org/',
    'http://@localhost/',
    'http://localhost@example.org',
    'http://127.1',
    'http://0x7f000001',
    'https://0x01010101',
    'http://0177.0.0.1',
    'http://127.0.0.1.',
    'http://１２７.０.０.１',
    'http://local\thost',
    'https://example.org\\@localhost',
    'http://localhost:65536',
    'http://localhost:0',
    'https://example.org:',
  ]) {
    assert.equal(normalizeConnectTarget(address).ok, false, address)
  }
})

test('루트 이외의 경로, 모든 쿼리, 정확한 키 이외의 프래그먼트를 거부한다', () => {
  for (const tail of [
    '/api/status',
    '//',
    '/.',
    '/x/../',
    '/%2e',
    '/?',
    '/?key=' + key,
    '/#',
    '/#editor',
    '/#Key=' + key,
    '/#key=' + key.slice(1),
    '/#key=' + key + 'a',
    '/#key=' + key + '&next=/home',
    '/#key=' + key.slice(1) + '+',
    '/#key=%41' + key.slice(1),
    '/#key=' + key.slice(0, 2) + '\n' + key.slice(2),
  ]) {
    const address = 'https://example.org' + tail
    assert.deepEqual(normalizeConnectTarget(address), { ok: false, reason: 'format' }, address)
  }
})
