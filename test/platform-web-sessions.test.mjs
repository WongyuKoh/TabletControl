import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { hash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { createControl } from '../server/control.mjs'
import { openWeb } from '../server/web-control.mjs'
import { createWebSessions } from '../server/web-sessions.mjs'

const origin = 'http://localhost:3000'
const platform = 'win32'

async function tempDir(t) {
  const path = await mkdtemp(join(tmpdir(), 'tablet-profile-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('Windows 웹 프로필은 POSIX UID·mode 대신 디렉터리 쓰기를 확인하고 Chrome 옵션을 유지한다', async (t) => {
  const root = await tempDir(t)
  if (process.platform !== 'win32') await chmod(root, 0o755)
  if (process.getuid) t.mock.method(process, 'getuid', () => assert.fail('Windows에 getuid가 없어야 합니다.'))
  const context = { cookies: async () => [], close: t.mock.fn(async () => {}) }
  const launch = t.mock.method(chromium, 'launchPersistentContext', async () => context)
  const sessions = createWebSessions(root, { platform })
  const options = { channel: 'chrome', chromiumSandbox: true, headless: true }
  assert.equal((await sessions.open(origin, options)).context, context)
  const profile = hash('sha256', origin)
  assert.deepEqual(launch.mock.calls[0].arguments, [
    join(root, profile),
    {
      ...options,
      handleSIGTERM: false,
      handleSIGINT: false,
    },
  ])
  assert.deepEqual(await readdir(root), [profile])
  assert.deepEqual(await readdir(join(root, profile)), [])
  await sessions.shutdown()
  assert.equal(context.close.mock.callCount(), 1)
})

test('Windows Chrome의 lockfile과 POSIX 잠금 표식이 남아 있으면 로그인 데이터를 지우지 않는다', async (t) => {
  const root = await tempDir(t)
  const directory = join(root, hash('sha256', origin))
  const preferences = join(directory, 'Preferences')
  await mkdir(directory)
  await writeFile(preferences, '로그인 데이터')
  const sessions = createWebSessions(root, { platform })
  for (const name of ['lockfile', 'SingletonLock']) {
    const lock = join(directory, name)
    await writeFile(lock, '')
    await assert.rejects(sessions.clear(origin), { status: 409 })
    assert.equal(await readFile(preferences, 'utf8'), '로그인 데이터')
    await unlink(lock)
  }
  await sessions.clear(origin)
  assert.deepEqual(await readdir(root), [])
  await writeFile(directory, '폴더가 아닌 파일')
  await assert.rejects(sessions.clear(origin), {
    status: 500,
    message: '웹 로그인 저장 폴더 권한을 확인하세요.',
  })
  assert.equal(await readFile(directory, 'utf8'), '폴더가 아닌 파일')
})

test('Windows 창의 공개 오류는 전달하고 내부 진단은 감춘다', async () => {
  for (const message of ['Windows에서 창을 찾지 못했습니다.', '선택한 창이 닫혔습니다.']) {
    const control = createControl({
      platform,
      listWindows() {
        throw Error(message)
      },
    })
    await assert.rejects(control.windows(), { status: 409, message })
  }
  const control = createControl({
    platform,
    listWindows() {
      throw Error('Windows 창 오류\r내부 진단')
    },
  })
  await assert.rejects(control.windows(), { status: 409, message: /^Windows 창을 확인할 수 없습니다/ })
  await assert.rejects(
    openWeb({ url: 'file:///private', device: 'web' }, [], undefined, undefined, platform),
    {
      message: /^Windows에서 실행 중인 localhost/,
    },
  )
})

const chrome =
  process.platform === 'win32'
    ? process.env.TABLET_TEST_WINDOWS_CHROME === '1'
    : existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')

test(
  'Chrome 웹 조작에서 Windows 클립보드 텍스트를 지정된 입력란에 붙여넣는다',
  {
    skip: !chrome,
    timeout: 25000,
  },
  async (t) => {
    const text = ' 한글 👋 '
    const read = t.mock.method(childProcess, 'execFile', (_file, args, _options, callback) => {
      assert.deepEqual(args.slice(-2), ['read', 'read'])
      const stdin = new EventEmitter()
      stdin.end = () => callback(null, JSON.stringify({ change: '17', text }))
      return { stdin }
    })
    let pasted
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/paste') {
        pasted = url.searchParams.get('text')
        return res.writeHead(204).end()
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
      <textarea id="field" oninput="fetch('/paste?text=' + encodeURIComponent(this.value))"></textarea>
      <script>document.getElementById('field').focus()</script>`)
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    const sessions = createWebSessions(await tempDir(t), { platform })
    t.after(() => sessions.shutdown())
    const url = 'http://127.0.0.1:' + server.address().port
    const web = await openWeb({ url, device: 'web' }, [], undefined, sessions, platform)
    try {
      await web.input({ type: 'shortcut', key: 'paste' })
      await t.waitFor(() => assert.equal(pasted, text), { timeout: 4000 })
      assert.equal(read.mock.callCount(), 1)
    } finally {
      await web.close()
    }
  },
)
