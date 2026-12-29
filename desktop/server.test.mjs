import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createAppUpdate, macUpdateScript } from '../server/app-update.mjs'

const contents = resolve('release/TabletControl.app/Contents')
const local = '127.0.0.1'

test('내장 Node가 앱 밖에서 패키지 설정을 찾지 않도록 번들에 모듈 형식을 담는다', () => {
  const manifest = JSON.parse(readFileSync(resolve(contents, 'Resources/package.json'), 'utf8'))
  assert.equal(manifest.type, 'module')
})

// 실제 앱과 서버를 시작하지 않고 숨긴 웹뷰로 검사한다.
async function compileOffline(t, source) {
  const dir = await mkdtemp(resolve(tmpdir(), 'tablet-desktop-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const harness = resolve(dir, 'Offline.swift')
  const binary = resolve(dir, 'offline')
  const exec = promisify(execFile)
  await writeFile(harness, source)
  await exec('/usr/bin/swiftc', [
    '-parse-as-library',
    '-D',
    'OFFLINE_TEST',
    'desktop/main.swift',
    harness,
    '-o',
    binary,
  ])
  return async (...args) => (await exec(binary, args, { timeout: 15000 })).stdout.trim()
}

const pickerTest = String.raw`
import AppKit
import WebKit
import UniformTypeIdentifiers

@main
@MainActor
final class Picker: NSObject, WKNavigationDelegate, WKUIDelegate {
    static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addUserScript(EditorFilePicker.captureAccept)
        let web = WKWebView(frame: .zero, configuration: config)
        let delegate = Picker()
        web.navigationDelegate = delegate
        web.uiDelegate = delegate
        web.loadHTMLString("<input type=file hidden \(CommandLine.arguments[1])>", baseURL: nil)
        withExtendedLifetime((web, delegate)) { NSApp.run() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript("document.querySelector('input').click()")
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        let panel = await EditorFilePicker.panel(for: webView, parameters: parameters, frame: frame)
        print(panel.allowsMultipleSelection, panel.allowedContentTypes.map(\.identifier).joined(separator: ","))
        exit(0)
    }
}
`

test('Mac 편집기에서 이미지 가져오기와 웹 첨부 각각의 파일 형식과 다중 선택 설정을 따른다', async (t) => {
  const picker = await compileOffline(t, pickerTest)
  assert.equal(
    await picker('accept="image/png,image/jpeg,image/webp,image/avif"'),
    'false public.png,public.jpeg,org.webmproject.webp,public.avif',
  )
  assert.equal(
    await picker('multiple accept="application/pdf, .TXT"'),
    'true com.adobe.pdf,public.plain-text',
  )
  assert.equal(await picker('multiple'), 'true')
  assert.equal(await picker('accept="application/x-tabletcontrol-unknown"'), 'false')
  assert.equal(await picker('accept="image/*"'), 'false public.image')
})

const markerTest = String.raw`
import AppKit
import WebKit

@main
@MainActor
final class Marker: NSObject, WKNavigationDelegate {
    static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addUserScript(EditorFilePicker.desktopPlatform)
        let web = WKWebView(frame: .zero, configuration: config)
        let delegate = Marker()
        web.navigationDelegate = delegate
        web.loadHTMLString("<p>marker</p>", baseURL: nil)
        withExtendedLifetime((web, delegate)) { NSApp.run() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript("window.tabletControlPlatform") { value, _ in
            print(value as? String ?? "missing")
            exit(0)
        }
    }
}
`

test('Mac 관리 화면에 데스크톱 앱 표식을 주입해 일반 브라우저와 구분한다', async (t) => {
  const run = await compileOffline(t, markerTest)
  assert.equal(await run(), 'darwin')
})

const invitationTest = String.raw`
import AppKit
import WebKit

@main
struct Offline {
    @MainActor static func main() async throws {
        let suffix = "/#key=" + String(repeating: "a", count: 43)
        for base in ["http://localhost:4176", "http://[::1]", "http://10.0.0.1", "http://172.31.2.1:4174",
                     "http://192.168.1.2", "https://mac.example.ts.net", "https://example.com:8443"] {
            precondition(Invitation(base + suffix)?.root.absoluteString == base + "/")
        }
        for base in ["file://localhost", "https://", "http://example.com", "http://172.32.0.1", "http://%6cocalhost",
                     "http://10.0.0.256", "http://127.1", "https://a@b", "https://a:65536", "https://a:0",
                     "https://a:", "https://a/..", "https://a/path", "https://a?", "https://a/?key=x"] {
            precondition(Invitation(base + suffix) == nil)
        }
        let base = CommandLine.arguments[1]
        for tail in ["", String(suffix.dropLast()), suffix + "b", suffix + "&x", suffix + "#", suffix + "\n"] {
            precondition(Invitation(base + tail) == nil)
        }
        let invitation = Invitation(base + suffix)!
        guard try await invitation.verify() else { print("rejected"); return }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let app = AppDelegate()
        let participant = ParticipantWindow(app: app, invitation: invitation)
        guard try await participant.load() else { print("failed"); return }
        let web = participant.window.contentView as! WKWebView
        precondition(!web.configuration.websiteDataStore.isPersistent)
        let isolated = try await web.callAsyncJavaScript("""
            return received && !location.hash && !window.webkit?.messageHandlers?.joinInvitation &&
                window.open('/popup') === null && await blocked && (await fetch('/allowed')).ok
            """, arguments: [:], in: nil, contentWorld: .page)
        precondition(isolated as? Bool == true)
        participant.window.close()
        withExtendedLifetime(app) { print("joined") }
    }
}
`

test('Mac 참여 창이 키와 리디렉션을 검증하고 관리자 기능과 외부 요청을 차단한다', async (t) => {
  const run = await compileOffline(t, invitationTest)
  const key = 'a'.repeat(43)
  let mode
  const requests = []
  const server = httpServer((req, res) => {
    const auth = req.headers.authorization
    requests.push([req.url, auth === undefined ? 'none' : auth === 'Bearer ' + key ? 'invite' : 'other'])
    if (mode === req.url) return res.writeHead(302, { Location: '/redirected' }).end()
    if (req.url === '/allowed') return res.writeHead(204).end()
    if (req.url === '/') {
      if (mode === 'missing') return res.writeHead(404).end()
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<script>
        const received = location.hash === '#key=${key}'
        history.replaceState(null, '', '/')
        const blocked = fetch('http://localhost:${server.address().port}/external', { mode: 'no-cors' })
          .then(() => false, () => true)
      </script>`)
    }
    const json = (data) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    if (req.url === '/api/session') return json({ role: mode === 'host' ? 'host' : 'guest' })
    if (req.url === '/api/status') {
      if (mode === 'expired') return res.writeHead(401).end()
      if (mode === 'malformed') return json({ participant: true })
      return json({ sharing: true, participant: mode === 'main' ? undefined : { id: 'one', name: '참여자' } })
    }
    res.writeHead(404).end()
  })
  await once(server.listen(0, local), 'listening')
  t.after(() => server.close())
  const base = 'http://' + local + ':' + server.address().port
  const session = ['/api/session', 'none']
  const status = ['/api/status', 'invite']
  const page = ['/', 'none']
  async function check(scenario, result, ...expected) {
    mode = scenario
    requests.length = 0
    assert.equal(await run(base), result, scenario)
    assert.deepEqual(requests, expected, scenario)
  }
  for (const scenario of ['host', '/api/session']) await check(scenario, 'rejected', session)
  for (const scenario of ['expired', 'main', 'malformed', '/api/status'])
    await check(scenario, 'rejected', session, status)
  for (const scenario of ['/', 'missing']) await check(scenario, 'failed', session, status, page)
  await check('guest', 'joined', session, status, page, ['/allowed', 'none'])
})

async function availablePorts() {
  const servers = [createServer(), createServer()]
  try {
    await Promise.all(servers.map((server) => once(server.listen(0, local), 'listening')))
    return servers.map((server) => server.address().port)
  } finally {
    for (const server of servers) server.close()
  }
}

async function temporaryWebSession(t) {
  const dir = await mkdtemp(resolve(tmpdir(), 'tablet-web-session-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function startBundle(t, sessionDir) {
  sessionDir ??= await temporaryWebSession(t)
  const [host, guest] = await availablePorts()
  const child = spawn(
    resolve(contents, 'Helpers/node'),
    ['--import', './watch-parent.mjs', 'server/start.mjs'],
    {
      cwd: resolve(contents, 'Resources'),
      env: {
        PORT: String(host),
        TABLET_PORT: String(guest),
        TABLET_BIND: local,
        TABLET_DESKTOP: '1',
        TABLET_WEB_SESSION_DIR: sessionDir,
        TABLET_PAIRING_DIR: resolve(sessionDir, 'Pairings'),
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  })
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  // WKWebView를 여는 시점과 같은 신호를 기다린다.
  const messages = lines[Symbol.asyncIterator]()
  const first = await messages.next()
  assert.equal(first.value, 'TabletControl Mac  http://localhost:' + host)
  return { child, exited, messages, host, guest }
}

test('Mac 번들의 버전과 설치 QR, 태블릿 업데이트, 브라우저 설치 주소의 APK가 빌드 결과와 일치한다', async (t) => {
  const { child, exited, host, guest } = await startBundle(t)
  const admin = 'http://' + local + ':' + host + '/api/'
  const { token, enabled, updates } = await (await fetch(admin + 'session')).json()
  assert.equal(enabled, false)
  const folder = resolve(contents, 'Resources/release')
  assert.deepEqual(updates.ipad, JSON.parse(readFileSync(resolve(folder, 'TabletControl.ipad.json'), 'utf8')))
  const issued = await fetch(admin + 'updates/link', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
  })
  if (existsSync('release/TabletControl.android.json')) {
    const manifest = JSON.parse(readFileSync('release/TabletControl.android.json', 'utf8'))
    assert.deepEqual(updates.android, manifest)
    const { path } = await issued.json()
    const result = await fetch('http://' + local + ':' + guest + path)
    assert.equal(result.status, 200)
    const received = Buffer.from(await result.arrayBuffer())
    assert.equal(hash('sha256', received), manifest.sha256)
    assert.ok(received.equals(readFileSync('release/TabletControl.apk')))

    const connect = await fetch(admin + 'session', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, autoPaste: false }),
    })
    const { pairKey } = await connect.json()
    const origin = 'http://' + local + ':' + guest
    const headers = { Authorization: 'Bearer ' + pairKey }
    const direct = await fetch(origin + '/api/updates/android.apk', { headers })
    assert.ok(received.equals(Buffer.from(await direct.arrayBuffer())))
    const link = await fetch(origin + '/api/updates/tablet-link', { method: 'POST', headers })
    assert.equal(link.status, 200)
    const browser = await fetch(origin + (await link.json()).path)
    assert.ok(received.equals(Buffer.from(await browser.arrayBuffer())))
  } else {
    assert.equal(updates.android, undefined)
    assert.equal(issued.status, 404)
  }
  child.stdin.end()
  await exited
})

test('번들 서버가 관리·태블릿 포트를 분리하고 앱 파이프가 닫히면 종료한다', { timeout: 15000 }, async (t) => {
  const { child, exited, messages, host, guest } = await startBundle(t)
  const displays = [
    { id: 1, name: '주 화면', x: 0, y: 0, width: 1440, height: 900, main: true },
    { id: 2, name: '외장', x: 1440, y: 0, width: 1920, height: 1080, main: false },
  ]
  const report = (id, request) => child.stdin.write(JSON.stringify({ id, displays, request }) + '\n')
  report(1)
  const url = (port) => 'http://' + local + ':' + port
  const session = async (port) => (await fetch(url(port) + '/api/session')).json()
  assert.match(await (await fetch(url(host))).text(), /TabletControl/)
  const admin = await session(host)
  assert.equal(admin.role, 'host')
  assert.equal(admin.desktop, true)
  assert.equal(admin.guestPort, guest)
  assert.equal(admin.enabled, false)
  const tablet = await session(guest)
  assert.equal(tablet.role, 'guest')
  assert.equal(tablet.token, undefined)
  const post = (port, path, token, data) =>
    fetch(url(port) + '/api/' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const connected = await (
    await post(host, 'session', admin.token, { enabled: true, autoPaste: false })
  ).json()
  assert.equal(connected.screenId, 1)
  assert.equal(connected.output, undefined)
  const moving = post(guest, 'display', connected.pairKey, { id: 2 })
  const prefix = 'TabletControl Move '
  let message = await messages.next()
  if (message.value.startsWith('태블릿 전용 포트 ')) message = await messages.next()
  assert.ok(message.value.startsWith(prefix))
  const move = JSON.parse(message.value.slice(prefix.length))
  assert.equal(move.id, 2)
  report(2, move.request)
  assert.equal((await moving).status, 204)
  const moved = await session(host)
  assert.equal(moved.screenId, 2)
  assert.equal(moved.pairKey, connected.pairKey)
  child.stdin.end()
  await exited
  await verifyReleased(host, guest)
})

test('Mac 앱을 완전히 종료해도 등록한 태블릿만 자동으로 다시 연결된다', { timeout: 15000 }, async (t) => {
  const folder = await temporaryWebSession(t)
  const api = (port, path, key, method = 'GET', data) =>
    fetch('http://' + local + ':' + port + '/api/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + (key ?? ''), 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  async function close(bundle) {
    bundle.child.stdin.end()
    await bundle.exited
  }
  const first = await startBundle(t, folder)
  const { token } = await (await api(first.host, 'session')).json()
  const { pairKey } = await (
    await api(first.host, 'session', token, 'POST', { enabled: true, autoPaste: true })
  ).json()
  const { key, serverId } = await (await api(first.guest, 'pairing', pairKey, 'POST')).json()
  await close(first)

  const second = await startBundle(t, folder)
  const admin = await (await api(second.host, 'session')).json()
  assert.equal(admin.enabled, true)
  assert.equal(admin.autoPaste, false)
  assert.equal((await api(second.guest, 'status', pairKey)).status, 401)
  assert.deepEqual(await (await api(second.guest, 'pairing')).json(), { serverId })
  assert.equal((await (await api(second.guest, 'status', key)).json()).remembered, true)
  const disabled = await api(second.host, 'session', admin.token, 'POST', {
    enabled: false,
    autoPaste: false,
  })
  assert.equal(disabled.status, 200)
  await close(second)

  const third = await startBundle(t, folder)
  assert.equal((await (await api(third.host, 'session')).json()).enabled, false)
  assert.equal((await api(third.guest, 'status', key)).status, 401)
  await close(third)
})

async function verifyReleased(...ports) {
  for (const port of ports) {
    const probe = createServer().listen(port, local)
    await once(probe, 'listening')
    probe.close()
  }
}

async function openWebBundle(t, sessionDir, url, device) {
  const bundle = await startBundle(t, sessionDir)
  const api = 'http://' + local + ':' + bundle.host + '/api/'
  const { token } = await (await fetch(api + 'session')).json()
  async function send(path, data, method = 'POST') {
    const res = await fetch(api + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    assert.ok(res.ok, path + ' ' + res.status)
    return res
  }
  await send('session', { enabled: true, autoPaste: false })
  const { id } = await (await send('control', { kind: 'web', url, device })).json()
  await send('control', { id }, 'PUT')
  return bundle
}

const chrome = existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
for (const stop of ['SIGTERM', 'EOF']) {
  test(
    '웹 조작 중에도 Mac 앱 종료 시 두 포트를 해제하고 재시작 후 다른 기기에서도 로그인을 유지한다 · ' + stop,
    { skip: !chrome, timeout: 40000 },
    async (t) => {
      const sessionDir = await temporaryWebSession(t)
      const cookies = []
      let report
      const page = httpServer((req, res) => {
        if (req.url === '/login') {
          res.setHeader('Set-Cookie', [
            'session=test; HttpOnly; Max-Age=3600; Path=/',
            'temporary=test; HttpOnly; Path=/',
          ])
          return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<script>
            localStorage.setItem('user', 'test-user')
          </script>`)
        }
        if (req.url === '/account') {
          cookies.push(req.headers.cookie)
          return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<script>
            fetch('/state?user=' + localStorage.getItem('user') + '&cookie=' + document.cookie)
          </script>`)
        }
        if (req.url.startsWith('/state?')) report ??= req.url
        res.writeHead(204).end()
      }).listen(0, local)
      await once(page, 'listening')
      t.after(() => page.close())
      const url = 'http://' + local + ':' + page.address().port
      async function shutdown({ child, exited, host, guest }) {
        if (stop === 'EOF') child.stdin.end()
        else child.kill('SIGTERM')
        const [code] = await exited
        assert.equal(code, 0)
        await verifyReleased(host, guest)
      }

      const first = await openWebBundle(t, sessionDir, url + '/login', 'web')
      await shutdown(first)
      const second = await openWebBundle(t, sessionDir, url + '/account', 'phone')
      await t.waitFor(() => assert.ok(report, '페이지의 로그인 상태 보고가 없습니다.'), { timeout: 3500 })
      await shutdown(second)
      assert.equal(cookies[0], 'session=test')
      assert.equal(report, '/state?user=test-user&cookie=')
    },
  )
}

const appUpdateReleaseApi = 'https://api.github.com/repos/WongyuKoh/TabletControl/releases/latest'

async function waitFor(predicate, timeout = 8000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail('조건을 기다리는 시간이 초과되었습니다.')
}

test('Mac 업데이트 도우미는 앱을 바꾸지 못하면 기존 앱을 열고 실패한다', async (t) => {
  if (process.platform !== 'darwin') return t.skip('macOS에서만 실행합니다.')
  const base = mkdtempSync(join(tmpdir(), 'tablet-update-helper-'))
  const parentDir = join(base, 'apps')
  const destination = join(parentDir, 'TabletControl.app')
  const next = join(parentDir, '.next.app')
  const backup = join(parentDir, '.backup.app')
  const workDir = join(base, 'work')
  const opened = join(base, 'opened.txt')
  const openScript = join(base, 'open.sh')
  mkdirSync(destination, { recursive: true })
  mkdirSync(next, { recursive: true })
  mkdirSync(workDir, { recursive: true })
  writeFileSync(join(destination, 'old'), 'old')
  writeFileSync(join(next, 'new'), 'new')
  writeFileSync(openScript, `#!/bin/sh\nprintf '%s\\n' "$1" > '${opened}'\n`, { mode: 0o755 })
  chmodSync(openScript, 0o755)
  const script = join(workDir, 'update.sh')
  const child = spawn(process.execPath, ['-e', ''])
  await once(child, 'exit')
  writeFileSync(
    script,
    macUpdateScript({ parentPid: child.pid, destination, next, backup, workDir, open: openScript }),
    { mode: 0o700 },
  )
  t.after(() => {
    try {
      chmodSync(parentDir, 0o755)
    } catch {
      // 이미 지워졌다.
    }
    rmSync(base, { recursive: true, force: true })
  })
  chmodSync(parentDir, 0o555)
  assert.throws(
    () => execFileSync('/bin/sh', [script], { stdio: 'ignore' }),
    (error) => error.status === 1,
  )
  assert.equal(readFileSync(join(destination, 'old'), 'utf8'), 'old')
  assert.equal(existsSync(workDir), false)
  assert.equal(readFileSync(opened, 'utf8').trim(), destination)
})

test('Mac 기본 업데이트는 서명과 버전을 확인한 뒤 부모 앱 종료 후 실제 앱 번들을 교체한다', async (t) => {
  if (process.platform !== 'darwin') return t.skip('macOS에서만 실행합니다.')
  const root = mkdtempSync(join(tmpdir(), 'tablet-update-root-'))
  const tempRoot = mkdtempSync(join(tmpdir(), 'tablet-update-tmp-'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'tablet-control', version: '0.1.1' }))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(tempRoot, { recursive: true, force: true })
  })
  const scratch = mkdtempSync(join(tmpdir(), 'tablet-update-mac-'))
  const installDir = mkdtempSync(join(tmpdir(), 'tablet-update-install-'))
  const sourceParent = join(scratch, 'source')
  mkdirSync(sourceParent)
  t.after(() => {
    rmSync(scratch, { recursive: true, force: true })
    rmSync(installDir, { recursive: true, force: true })
  })
  function makeApp(parent, version) {
    const app = join(parent, 'TabletControl.app')
    mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
    writeFileSync(
      join(app, 'Contents/Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.tabletcontrol.desktop</string>
<key>CFBundleExecutable</key><string>TabletControl</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`,
    )
    const executable = join(app, 'Contents/MacOS/TabletControl')
    writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    chmodSync(executable, 0o755)
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'ignore' })
    return app
  }
  const sourceApp = makeApp(sourceParent, '0.1.2')
  const archivePath = join(scratch, 'TabletControl-0.1.2-macOS-arm64.zip')
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', sourceApp, archivePath], {
    stdio: 'ignore',
  })
  const payload = readFileSync(archivePath)
  const destination = makeApp(installDir, '0.1.1')
  const opened = join(installDir, 'opened.txt')
  const fakeOpen = join(installDir, 'fake-open.sh')
  writeFileSync(fakeOpen, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`, { mode: 0o755 })
  chmodSync(fakeOpen, 0o755)
  const asset = {
    name: 'TabletControl-0.1.2-macOS-arm64.zip',
    size: payload.length,
    digest: 'sha256:' + hash('sha256', payload),
  }
  const release = { tag_name: 'v0.1.2', draft: false, prerelease: false, assets: [asset] }
  const parent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  t.after(() => {
    if (parent.exitCode === null) parent.kill('SIGKILL')
  })
  const update = createAppUpdate({
    root,
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl: async (url) => {
      if (url === appUpdateReleaseApi) return new Response(JSON.stringify(release), { status: 200 })
      if (url.endsWith('/' + asset.name))
        return new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } })
      return new Response('', { status: 404 })
    },
    tempRoot,
    parentPid: parent.pid,
    appPath: destination,
    openCommand: fakeOpen,
    spawnImpl: spawn,
    log() {},
    quit: () => parent.kill('SIGKILL'),
  })
  assert.equal((await update.check()).available, true)
  update.install()
  await waitFor(() => existsSync(opened) && readFileSync(opened, 'utf8').includes(destination), 12000)
  const version = execFileSync(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleShortVersionString', 'raw', join(destination, 'Contents/Info.plist')],
    { encoding: 'utf8' },
  ).trim()
  assert.equal(version, '0.1.2')
  await waitFor(() => readdirSync(tempRoot).length === 0)
  assert.equal(
    readdirSync(installDir).some((name) => name.startsWith('.TabletControl.app.backup-')),
    false,
  )
  assert.equal(update.snapshot().status, 'installing')
})
