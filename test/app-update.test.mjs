import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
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
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createAppUpdate,
  isNewerVersion,
  macUpdateScript,
  selectReleaseAsset,
  windowsUpdateScript,
} from '../server/app-update.mjs'
import { createHandler } from '../server/relay.mjs'

const releaseApi = 'https://api.github.com/repos/WongyuKoh/TabletControl/releases/latest'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

function fixture(t, version = '0.1.1') {
  const root = mkdtempSync(join(tmpdir(), 'tablet-update-root-'))
  const tempRoot = mkdtempSync(join(tmpdir(), 'tablet-update-tmp-'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'tablet-control', version }))
  t.after(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  return { root, tempRoot }
}

async function waitFor(predicate, timeout = 8000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail('조건을 기다리는 시간이 초과되었습니다.')
}

function spawnedChild() {
  const child = new EventEmitter()
  child.unref = () => {
    child.unreferenced = true
  }
  queueMicrotask(() => child.emit('spawn'))
  return child
}

function releaseFor(version, asset) {
  return { tag_name: 'v' + version, draft: false, prerelease: false, assets: [asset] }
}

function payloadResponse(payload) {
  return new Response(payload, {
    status: 200,
    headers: { 'content-length': String(payload.length) },
  })
}

test('버전 비교와 운영체제별 릴리스 파일 선택', () => {
  assert.equal(isNewerVersion('0.1.1', '0.1.2'), true)
  assert.equal(isNewerVersion('0.1.2', '0.1.2'), false)
  assert.equal(isNewerVersion('0.9.9', '0.10.0'), true)
  assert.equal(isNewerVersion('invalid', '0.2.0'), false)
  const release = {
    assets: [
      { name: 'TabletControl-0.1.2-macOS-arm64.zip', size: 20 },
      { name: 'TabletControl-0.1.2-macOS-arm64-preview.zip', size: 21 },
      { name: 'TabletControl-0.1.2-windows-x64-setup.exe', size: 22 },
    ],
  }
  assert.equal(
    selectReleaseAsset(release, 'darwin', 'arm64', '0.1.2')?.name,
    'TabletControl-0.1.2-macOS-arm64.zip',
  )
  assert.equal(
    selectReleaseAsset(release, 'win32', 'x64', '0.1.2')?.name,
    'TabletControl-0.1.2-windows-x64-setup.exe',
  )
  assert.equal(selectReleaseAsset(release, 'linux', 'x64', '0.1.2'), undefined)
  const previewOnly = { assets: [release.assets[1]] }
  assert.equal(
    selectReleaseAsset(previewOnly, 'darwin', 'arm64', '0.1.2')?.name,
    'TabletControl-0.1.2-macOS-arm64-preview.zip',
  )
})

test('최신 릴리스 확인 후 체크섬을 검증해 업데이트를 시작하고 완료를 알린다', async (t) => {
  const { root, tempRoot } = fixture(t)
  const payload = Buffer.from('fake macOS update archive')
  const asset = {
    name: 'TabletControl-0.1.2-macOS-arm64-preview.zip',
    size: payload.length,
    digest: 'sha256:' + sha(payload),
  }
  const release = releaseFor('0.1.2', asset)
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(url)
    if (url === releaseApi) return new Response(JSON.stringify(release), { status: 200 })
    if (url === 'https://github.com/WongyuKoh/TabletControl/releases/download/v0.1.2/' + asset.name) {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(payload.subarray(0, 8))
          setTimeout(() => {
            controller.enqueue(payload.subarray(8))
            controller.close()
          }, 20)
        },
      })
      return new Response(body, {
        status: 200,
        headers: { 'content-length': String(payload.length) },
      })
    }
    return new Response('', { status: 404 })
  }
  let applied
  let quit = 0
  const update = createAppUpdate({
    root,
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl,
    tempRoot,
    parentPid: 123,
    log() {},
    applyUpdate: async (context) => {
      applied = { ...context, bytes: readFileSync(context.archivePath) }
      rmSync(context.workDir, { recursive: true, force: true })
    },
    quit: () => quit++,
  })
  assert.equal((await update.check()).available, true)
  assert.equal(update.snapshot().latestVersion, '0.1.2')
  const started = update.install()
  assert.equal(started.status, 'downloading')
  await waitFor(() => (update.snapshot().progress ?? 0) > 0 && update.snapshot().progress < 1)
  await waitFor(() => applied && quit === 1)
  assert.deepEqual(applied.bytes, payload)
  assert.equal(applied.latestVersion, '0.1.2')
  assert.equal(update.snapshot().status, 'installing')
  assert.equal(update.snapshot().progress, 1)
  assert.deepEqual(urls, [
    releaseApi,
    'https://github.com/WongyuKoh/TabletControl/releases/download/v0.1.2/' + asset.name,
  ])
})

test('체크섬 파일을 대체 경로로 읽고, 체크섬이 다르면 설치하지 않는다', async (t) => {
  const { root, tempRoot } = fixture(t)
  const payload = Buffer.from('windows installer bytes')
  const asset = { name: 'TabletControl-0.1.2-windows-x64-setup.exe', size: payload.length }
  const release = releaseFor('0.1.2', asset)
  const okFetch = async (url) => {
    if (url === releaseApi) return new Response(JSON.stringify(release), { status: 200 })
    if (url.endsWith('/SHA256SUMS.txt'))
      return new Response(`${sha(payload)}  ./${asset.name}\n`, { status: 200 })
    if (url.endsWith('/' + asset.name)) return payloadResponse(payload)
    return new Response('', { status: 404 })
  }
  let applied = false
  const update = createAppUpdate({
    root,
    platform: 'win32',
    arch: 'x64',
    fetchImpl: okFetch,
    tempRoot,
    parentPid: 123,
    log() {},
    applyUpdate: async (context) => {
      applied = true
      rmSync(context.workDir, { recursive: true, force: true })
    },
    quit() {},
  })
  await update.check()
  update.install()
  await waitFor(() => applied)

  const bad = releaseFor('0.1.2', { ...asset, digest: 'sha256:' + '0'.repeat(64) })
  const badUpdate = createAppUpdate({
    root,
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async (url) => {
      if (url === releaseApi) return new Response(JSON.stringify(bad), { status: 200 })
      if (url.endsWith('/' + asset.name)) return payloadResponse(payload)
      return new Response('', { status: 404 })
    },
    tempRoot,
    parentPid: 123,
    log() {},
    applyUpdate: async () => assert.fail('체크섬 오류인데 설치를 시작했습니다.'),
    quit() {},
  })
  await badUpdate.check()
  badUpdate.install()
  await waitFor(() => badUpdate.snapshot().status === 'error')
  assert.match(badUpdate.snapshot().error, /체크섬/)
  assert.deepEqual(readdirSync(tempRoot), [])
})

test('다운로드가 실패하면 오류를 남기고 다시 시도할 수 있다', async (t) => {
  const { root, tempRoot } = fixture(t)
  const payload = Buffer.from('fake macOS update archive')
  const asset = {
    name: 'TabletControl-0.1.2-macOS-arm64.zip',
    size: payload.length,
    digest: 'sha256:' + sha(payload),
  }
  const release = releaseFor('0.1.2', asset)
  let attempts = 0
  const fetchImpl = async (url) => {
    if (url === releaseApi) return new Response(JSON.stringify(release), { status: 200 })
    if (url.endsWith('/' + asset.name)) {
      attempts++
      return attempts === 1 ? new Response('', { status: 500 }) : payloadResponse(payload)
    }
    return new Response('', { status: 404 })
  }
  let applied = false
  let quit = 0
  const update = createAppUpdate({
    root,
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl,
    tempRoot,
    parentPid: 123,
    log() {},
    applyUpdate: async (context) => {
      applied = true
      rmSync(context.workDir, { recursive: true, force: true })
    },
    quit: () => quit++,
  })
  await update.check()
  update.install()
  await waitFor(() => update.snapshot().status === 'error')
  assert.match(update.snapshot().error, /내려받지 못했습니다/)
  assert.equal(applied, false)
  assert.equal(quit, 0)
  assert.deepEqual(readdirSync(tempRoot), [])
  assert.equal(update.install().status, 'downloading')
  await waitFor(() => applied && quit === 1)
  assert.equal(attempts, 2)
  assert.equal(update.snapshot().status, 'installing')
})

test('최신 버전이 아니거나 초안·프리릴리스이거나 네트워크가 실패하면 업데이트를 제안하지 않는다', async (t) => {
  const { root, tempRoot } = fixture(t)
  const payload = Buffer.from('x')
  const asset = {
    name: 'TabletControl-0.1.2-macOS-arm64.zip',
    size: payload.length,
    digest: 'sha256:' + sha(payload),
  }
  const cases = [
    { release: releaseFor('0.1.1', asset), log: /$^/ },
    { release: { ...releaseFor('0.1.2', asset), prerelease: true }, log: /$^/ },
    { release: { ...releaseFor('0.1.2', asset), draft: true }, log: /$^/ },
    { release: releaseFor('0.1.2', { ...asset, name: 'other.zip' }), log: /파일을 찾지 못했습니다/ },
  ]
  for (const item of cases) {
    const logs = []
    const update = createAppUpdate({
      root,
      tempRoot,
      fetchImpl: async () => new Response(JSON.stringify(item.release), { status: 200 }),
      log: (line) => logs.push(line),
    })
    assert.deepEqual(await update.check(), {
      currentVersion: '0.1.1',
      available: false,
      status: 'idle',
    })
    assert.match(logs.join('\n'), item.log)
  }
  const logs = []
  const offline = createAppUpdate({
    root,
    tempRoot,
    fetchImpl: async () => {
      throw new TypeError('fetch failed')
    },
    log: (line) => logs.push(line),
  })
  assert.equal((await offline.check()).status, 'idle')
  assert.match(logs.join('\n'), /연결하지 못했습니다/)
})

test('Windows 기본 업데이트는 PowerShell 없이 설치 도우미를 만들고 시작된 뒤에만 앱 종료를 요청한다', async (t) => {
  const { root, tempRoot } = fixture(t)
  const payload = Buffer.from('fake setup exe')
  const asset = {
    name: 'TabletControl-0.1.2-windows-x64-setup.exe',
    size: payload.length,
    digest: 'sha256:' + sha(payload),
  }
  const release = releaseFor('0.1.2', asset)
  const spawned = []
  let quit = 0
  const update = createAppUpdate({
    root,
    platform: 'win32',
    arch: 'x64',
    execPath: 'C:\\Users\\Test\\AppData\\Local\\Programs\\TabletControl\\TabletControl.exe',
    parentPid: 456,
    comspec: 'C:\\Windows\\System32\\cmd.exe',
    fetchImpl: async (url) => {
      if (url === releaseApi) return new Response(JSON.stringify(release), { status: 200 })
      if (url.endsWith('/' + asset.name)) return payloadResponse(payload)
      return new Response('', { status: 404 })
    },
    tempRoot,
    log() {},
    spawnImpl: (file, args, options) => {
      spawned.push({ file, args, options })
      return spawnedChild()
    },
    quit: () => quit++,
  })
  await update.check()
  update.install()
  await waitFor(() => spawned.length === 1 && quit === 1)
  assert.equal(spawned[0].file, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(spawned[0].args, ['/d', '/c', 'update.cmd', '456'])
  assert.equal(spawned[0].options.detached, true)
  assert.equal(spawned[0].options.stdio, 'ignore')
  assert.equal(spawned[0].options.windowsHide, true)
  const scriptPath = join(spawned[0].options.cwd, 'update.cmd')
  const script = readFileSync(scriptPath, 'utf8')
  assert.ok(script.startsWith('@echo off\r\n'))
  assert.ok(!script.includes('\uFEFF'))
  assert.doesNotMatch(script, /powershell|ExecutionPolicy|Bypass/i)
  assert.match(script, /tasklist \/FI "PID eq %TARGET%" \/NH 2>nul \| find "%TARGET%" >nul/)
  assert.match(
    script,
    /start "" \/wait "%~dp0TabletControl-0\.1\.2-windows-x64-setup\.exe" \/S --updated --force-run/,
  )
  assert.match(script, /del \/f \/q "%~dp0TabletControl-0\.1\.2-windows-x64-setup\.exe"/)
  assert.equal(update.snapshot().status, 'installing')
  assert.ok(existsSync(scriptPath), '설치 도우미가 실행되는 동안 임시 폴더를 유지한다.')
})

test(
  'Windows 설치 도우미는 실제 cmd에서 부모 종료를 기다렸다가 설치 파일을 실행한다',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
    if (!existsSync(csc)) return t.skip('csc.exe가 없습니다.')
    const { root, tempRoot } = fixture(t)
    const scratch = mkdtempSync(join(tmpdir(), 'tablet-update-win-'))
    t.after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
    const source = join(scratch, 'installer.cs')
    const exe = join(scratch, 'fake-installer.exe')
    writeFileSync(
      source,
      'using System; using System.IO; class P { static int Main(string[] args) { File.WriteAllLines(Environment.GetEnvironmentVariable("TABLET_TEST_MARKER"), args); return 0; } }',
    )
    execFileSync(csc, ['/nologo', '/target:exe', `/out:${exe}`, source], { stdio: 'ignore' })
    const payload = readFileSync(exe)
    const asset = {
      name: 'TabletControl-0.1.2-windows-x64-setup.exe',
      size: payload.length,
      digest: 'sha256:' + sha(payload),
    }
    const release = releaseFor('0.1.2', asset)
    const marker = join(scratch, 'args.txt')
    const previous = process.env.TABLET_TEST_MARKER
    process.env.TABLET_TEST_MARKER = marker
    t.after(() => {
      if (previous === undefined) delete process.env.TABLET_TEST_MARKER
      else process.env.TABLET_TEST_MARKER = previous
    })
    const parent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    t.after(() => {
      if (parent.exitCode === null) parent.kill()
    })
    const update = createAppUpdate({
      root,
      platform: 'win32',
      arch: 'x64',
      execPath: 'C:\\Program Files\\TabletControl\\TabletControl.exe',
      parentPid: parent.pid,
      fetchImpl: async (url) => {
        if (url === releaseApi) return new Response(JSON.stringify(release), { status: 200 })
        if (url.endsWith('/' + asset.name)) return payloadResponse(payload)
        return new Response('', { status: 404 })
      },
      tempRoot,
      log() {},
      quit: () => parent.kill(),
    })
    await update.check()
    update.install()
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal(existsSync(marker), false, '부모 앱이 아직 실행 중이면 설치하지 않는다.')
    parent.kill()
    await waitFor(() => existsSync(marker) && readFileSync(marker, 'utf8').includes('--force-run'))
    assert.deepEqual(readFileSync(marker, 'utf8').trim().split(/\r?\n/), ['/S', '--updated', '--force-run'])
    assert.equal(update.snapshot().status, 'installing')
    await new Promise((resolve) => setTimeout(resolve, 1000))
  },
)

test('Windows 설치 도우미를 시작하지 못하면 오류를 남기고 앱을 종료하지 않는다', async (t) => {
  const { root, tempRoot } = fixture(t)
  const payload = Buffer.from('fake setup exe')
  const asset = {
    name: 'TabletControl-0.1.2-windows-x64-setup.exe',
    size: payload.length,
    digest: 'sha256:' + sha(payload),
  }
  const release = releaseFor('0.1.2', asset)
  let quit = 0
  const update = createAppUpdate({
    root,
    platform: 'win32',
    arch: 'x64',
    execPath: 'C:\\Program Files\\TabletControl\\TabletControl.exe',
    parentPid: 456,
    fetchImpl: async (url) => {
      if (url === releaseApi) return new Response(JSON.stringify(release), { status: 200 })
      if (url.endsWith('/' + asset.name)) return payloadResponse(payload)
      return new Response('', { status: 404 })
    },
    tempRoot,
    log() {},
    spawnImpl: () => {
      const child = new EventEmitter()
      child.unref = () => {}
      queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })))
      return child
    },
    quit: () => quit++,
  })
  await update.check()
  update.install()
  await waitFor(() => update.snapshot().status === 'error')
  assert.match(update.snapshot().error, /설치 프로그램을 시작하지 못했습니다/)
  assert.equal(quit, 0)
  assert.deepEqual(readdirSync(tempRoot), [])
})

test('Mac 업데이트 도우미는 격리 속성을 건드리지 않고 경로를 안전하게 인용한다', () => {
  const mac = macUpdateScript({
    parentPid: 42,
    destination: "/Applications/Tablet Control's.app",
    next: '/Applications/.TabletControl.app.update-1',
    backup: '/Applications/.TabletControl.app.backup-1',
    workDir: '/tmp/update dir',
  })
  assert.match(mac, /parent_pid='42'/)
  assert.match(mac, /while kill -0 "\$parent_pid" 2>\/dev\/null; do sleep 0\.2; done/)
  assert.match(mac, /\/usr\/bin\/open/)
  assert.match(mac, /Tablet Control'\\''s\.app/)
  assert.doesNotMatch(mac, /xattr|quarantine/i)
})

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
  const { root, tempRoot } = fixture(t)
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
    digest: 'sha256:' + sha(payload),
  }
  const release = releaseFor('0.1.2', asset)
  const parent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  t.after(() => {
    if (parent.exitCode === null) parent.kill('SIGKILL')
  })
  const update = createAppUpdate({
    root,
    platform: 'darwin',
    arch: 'arm64',
    fetchImpl: async (url) => {
      if (url === releaseApi) return new Response(JSON.stringify(release), { status: 200 })
      if (url.endsWith('/' + asset.name)) return payloadResponse(payload)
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

test('업데이트 경로는 호스트만 사용할 수 있고 세션에 상태를 노출한다', async (t) => {
  const state = { currentVersion: '0.1.1', latestVersion: '0.1.2', available: true, status: 'available' }
  let installed = 0
  const appUpdate = {
    snapshot: () => state,
    install: () => {
      installed++
      return { ...state, status: 'downloading' }
    },
  }
  const server = createServer(
    createHandler({ dist: join(tmpdir(), 'missing-dist'), guestPort: 4174, appUpdate }),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const session = await (await fetch(base + '/api/session')).json()
  assert.deepEqual(session.appUpdate, state)
  assert.equal((await fetch(base + '/api/app-update')).status, 401)
  assert.equal((await fetch(base + '/api/app-update', { method: 'POST' })).status, 401)
  const headers = { Authorization: 'Bearer ' + session.token }
  assert.deepEqual(await (await fetch(base + '/api/app-update', { headers })).json(), state)
  const response = await fetch(base + '/api/app-update', { method: 'POST', headers })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).status, 'downloading')
  assert.equal(installed, 1)
})

test('업데이트 기능이 없는 서버는 상태를 숨기고 경로를 404로 거절한다', async (t) => {
  const server = createServer(
    createHandler({ dist: join(tmpdir(), 'missing-dist'), guestPort: 4174 }),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const session = await (await fetch(base + '/api/session')).json()
  assert.equal('appUpdate' in session, false)
  const headers = { Authorization: 'Bearer ' + session.token }
  assert.equal((await fetch(base + '/api/app-update', { headers })).status, 404)
  assert.equal((await fetch(base + '/api/app-update', { method: 'POST', headers })).status, 404)
})

test('업데이트 API는 태블릿 포트의 게스트 세션에 상태를 노출하지 않는다', async (t) => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const state = { currentVersion: '0.1.1', available: true, status: 'available' }
  server.on(
    'request',
    createHandler({
      dist: join(tmpdir(), 'missing-dist'),
      guestPort: port,
      appUpdate: { snapshot: () => state, install: () => state },
    }),
  )
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const session = await (await fetch(`http://127.0.0.1:${port}/api/session`)).json()
  assert.equal(session.role, 'guest')
  assert.equal('appUpdate' in session, false)
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/app-update`)).status, 401)
})

test('업데이트 도우미 스크립트는 Windows 경로를 안전하게 다룬다', () => {
  const windows = windowsUpdateScript({
    parentPid: 42,
    installerName: 'TabletControl-0.1.2-windows-x64-setup.exe',
  })
  assert.match(windows, /set "TARGET=%~1"/)
  assert.match(windows, /\/S --updated --force-run/)
  assert.throws(() => windowsUpdateScript({ parentPid: 42, installerName: 'bad&name.exe' }))
})
