import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import {
  accessSync,
  chmodSync,
  constants,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { RequestError } from './control.mjs'

const repo = 'WongyuKoh/TabletControl'
const releaseApi = `https://api.github.com/repos/${repo}/releases/latest`
const maxAssetSize = 512 * 1024 * 1024
const downloadTimeout = 30 * 60 * 1000
const workDirPrefix = 'tabletcontrol-update-'
const versionPattern = /^(\d+)\.(\d+)\.(\d+)$/

function versionParts(value) {
  const match = versionPattern.exec(typeof value === 'string' ? value.trim().replace(/^v/, '') : '')
  if (!match) return
  const parts = match.slice(1).map(Number)
  if (parts.some((part) => !Number.isSafeInteger(part))) return
  return parts
}

export function isNewerVersion(current, latest) {
  const a = versionParts(current)
  const b = versionParts(latest)
  if (!a || !b) return false
  for (let index = 0; index < 3; index++) {
    if (b[index] !== a[index]) return b[index] > a[index]
  }
  return false
}

function releaseVersion(tag) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(typeof tag === 'string' ? tag : '')
  return match?.[1]
}

export function selectReleaseAsset(release, platform, arch, version) {
  const names =
    platform === 'darwin' && arch === 'arm64'
      ? [`TabletControl-${version}-macOS-arm64.zip`, `TabletControl-${version}-macOS-arm64-preview.zip`]
      : platform === 'win32' && arch === 'x64'
        ? [`TabletControl-${version}-windows-x64-setup.exe`]
        : []
  for (const name of names) {
    const asset = release?.assets?.find((item) => item?.name === name)
    if (asset && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= maxAssetSize)
      return asset
  }
}

function assetUrl(tag, name) {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`
}

async function checksumFor(asset, tag, fetchImpl, signal) {
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')
  if (digest) return digest[1].toLowerCase()
  const response = await fetchImpl(assetUrl(tag, 'SHA256SUMS.txt'), {
    headers: { 'User-Agent': 'TabletControl', Accept: 'text/plain', 'Accept-Encoding': 'identity' },
    redirect: 'follow',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  if (!response.ok) throw Error('업데이트 파일의 체크섬을 확인할 수 없습니다.')
  const text = await response.text()
  if (text.length > 65536) throw Error('업데이트 파일의 체크섬을 확인할 수 없습니다.')
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?(?:\.\/)?(.+)$/i.exec(line.trim())
    if (match && match[2] === asset.name) return match[1].toLowerCase()
  }
  throw Error('업데이트 파일의 체크섬을 확인할 수 없습니다.')
}

async function downloadAsset(url, destination, asset, expectedSha, fetchImpl, signal, onProgress) {
  const response = await fetchImpl(url, {
    headers: {
      'User-Agent': 'TabletControl',
      Accept: 'application/octet-stream',
      'Accept-Encoding': 'identity',
    },
    redirect: 'follow',
    signal: AbortSignal.any([signal, AbortSignal.timeout(downloadTimeout)]),
  })
  if (!response.ok || !response.body) throw Error('업데이트 파일을 내려받지 못했습니다.')
  const length = Number(response.headers.get('content-length'))
  if (Number.isFinite(length) && length > maxAssetSize) throw Error('업데이트 파일이 너무 큽니다.')
  const hash = createHash('sha256')
  let size = 0
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length
      if (size > maxAssetSize) return callback(Error('업데이트 파일이 너무 큽니다.'))
      hash.update(chunk)
      onProgress?.(Math.max(0, Math.min(1, size / asset.size)))
      callback(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(destination, { mode: 0o600 }), {
    signal,
  })
  if (size !== asset.size) throw Error('업데이트 파일 크기가 일치하지 않습니다.')
  const sha256 = hash.digest('hex')
  if (sha256 !== expectedSha) throw Error('업데이트 파일의 체크섬이 일치하지 않습니다.')
  return { size, sha256 }
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, `'\\''`) + "'"
}

export function macUpdateScript({ parentPid, destination, next, backup, workDir, open = '/usr/bin/open' }) {
  return `#!/bin/sh
set -u
parent_pid=${shellQuote(parentPid)}
destination=${shellQuote(destination)}
next=${shellQuote(next)}
backup=${shellQuote(backup)}
work_dir=${shellQuote(workDir)}
open_cmd=${shellQuote(open)}
while kill -0 "$parent_pid" 2>/dev/null; do sleep 0.2; done
restore() {
  if [ -e "$backup" ] && [ ! -e "$destination" ]; then
    mv "$backup" "$destination" 2>/dev/null || true
  fi
  rm -rf "$next" "$work_dir" 2>/dev/null || true
  if [ -e "$destination" ]; then "$open_cmd" "$destination" >/dev/null 2>&1 || true; fi
  exit 1
}
if [ -e "$destination" ]; then
  mv "$destination" "$backup" 2>/dev/null || restore
fi
mv "$next" "$destination" 2>/dev/null || restore
if ! "$open_cmd" "$destination" >/dev/null 2>&1; then
  rm -rf "$destination" 2>/dev/null || true
  restore
fi
rm -rf "$backup" "$work_dir" 2>/dev/null || true
exit 0
`
}

export function windowsUpdateScript({ parentPid, installerName }) {
  if (!/^[A-Za-z0-9._-]+$/.test(installerName)) throw Error('업데이트 파일 이름을 확인하지 못했습니다.')
  const lines = [
    '@echo off',
    'setlocal',
    'set "PATH=%SystemRoot%\\System32;%SystemRoot%"',
    'set "TARGET=%~1"',
    ':wait',
    'tasklist /FI "PID eq %TARGET%" /NH 2>nul | find "%TARGET%" >nul',
    'if not errorlevel 1 (',
    '  ping -n 2 127.0.0.1 >nul',
    '  goto wait',
    ')',
    `start "" /wait "%~dp0${installerName}" /S --updated --force-run`,
    `del /f /q "%~dp0${installerName}" >nul 2>nul`,
    'cd /d "%SystemRoot%"',
    'del /f /q "%~f0" >nul 2>nul',
    'rmdir "%~dp0" >nul 2>nul',
    'exit /b 0',
  ]
  return lines.join('\r\n') + '\r\n'
}

function macBundlePath(execPath) {
  let path
  try {
    path = realpathSync(resolve(execPath))
  } catch {
    path = resolve(execPath)
  }
  while (path !== dirname(path)) {
    if (path.endsWith('.app')) return path
    path = dirname(path)
  }
}

function messageFor(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
    return '업데이트 서버의 응답이 없습니다. 잠시 후 다시 시도하세요.'
  if (error instanceof TypeError && /fetch failed/i.test(error.message))
    return '업데이트 서버에 연결하지 못했습니다. 네트워크를 확인하세요.'
  if (
    error instanceof Error &&
    error.message &&
    !/[\r\n]/.test(error.message) &&
    /[가-힣]/.test(error.message)
  )
    return error.message
  return '업데이트하지 못했습니다. 잠시 후 다시 시도하세요.'
}

function spawnDetached(spawnImpl, file, args, options) {
  return new Promise((resolvePromise, reject) => {
    let child
    try {
      child = spawnImpl(file, args, options)
    } catch (error) {
      reject(error)
      return
    }
    if (!child || typeof child.once !== 'function') {
      resolvePromise(child)
      return
    }
    let settled = false
    function cleanup() {
      child.removeListener?.('spawn', spawned)
      child.removeListener?.('error', failed)
    }
    function spawned() {
      if (settled) return
      settled = true
      cleanup()
      child.unref?.()
      resolvePromise(child)
    }
    function failed(error) {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    child.once('spawn', spawned)
    child.once('error', failed)
  })
}

function cleanupStaleWorkDirs(tempRoot) {
  let entries
  try {
    entries = readdirSync(tempRoot, { withFileTypes: true })
  } catch {
    return
  }
  const cutoff = Date.now() - 60 * 60 * 1000
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(workDirPrefix)) continue
    const path = join(tempRoot, entry.name)
    try {
      if (lstatSync(path).mtimeMs > cutoff) continue
      rmSync(path, { recursive: true, force: true })
    } catch {
      // 다른 실행 중인 업데이트가 사용 중이면 다음 실행에서 정리한다.
    }
  }
}

export function createAppUpdate({
  root,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  execPath = process.execPath,
  parentPid = platform === 'win32' ? process.pid : process.ppid,
  appPath,
  applyUpdate,
  spawnImpl = spawn,
  execFileImpl = execFileSync,
  tempRoot = tmpdir(),
  comspec = process.env.ComSpec || 'cmd.exe',
  openCommand = '/usr/bin/open',
  quit,
  log = console.warn,
} = {}) {
  const currentVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  cleanupStaleWorkDirs(tempRoot)
  let state = { currentVersion, available: false, status: 'checking' }
  let candidate
  let installing = false
  let stopped = false
  let workDir
  let controller

  const snapshot = () => ({ ...state })

  async function check() {
    if (stopped || installing) return snapshot()
    state = { ...state, status: 'checking', error: undefined, progress: undefined }
    try {
      const response = await fetchImpl(releaseApi, {
        headers: {
          'User-Agent': `TabletControl/${currentVersion}`,
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(10000),
      })
      if (!response.ok) throw Error('GitHub Releases를 확인하지 못했습니다.')
      const release = await response.json()
      const latestVersion = releaseVersion(release?.tag_name)
      if (
        !latestVersion ||
        release?.draft ||
        release?.prerelease ||
        !isNewerVersion(currentVersion, latestVersion)
      ) {
        state = { currentVersion, available: false, status: 'idle' }
        return snapshot()
      }
      const asset = selectReleaseAsset(release, platform, arch, latestVersion)
      if (!asset) {
        log(`TabletControl 업데이트: ${platform}-${arch}용 파일을 찾지 못했습니다.`)
        state = { currentVersion, available: false, status: 'idle' }
        return snapshot()
      }
      candidate = { latestVersion, tag: release.tag_name, asset }
      state = { currentVersion, latestVersion, available: true, status: 'available' }
      return snapshot()
    } catch (error) {
      if (!stopped) {
        log('TabletControl 업데이트 확인 실패: ' + messageFor(error))
        state = { currentVersion, available: false, status: 'idle' }
      }
      return snapshot()
    }
  }

  async function applyDefault(context) {
    if (platform === 'darwin') {
      if (typeof parentPid !== 'number' || parentPid <= 1)
        throw Error('앱의 업데이트 실행 위치를 확인하지 못했습니다.')
      const destination = appPath ?? macBundlePath(execPath)
      if (!destination || !existsSync(join(destination, 'Contents/Info.plist')))
        throw Error('설치된 앱 위치를 확인하지 못했습니다.')
      const parent = dirname(destination)
      try {
        accessSync(parent, constants.W_OK)
      } catch {
        throw Error('앱이 설치된 폴더에 쓸 권한이 없어 자동 업데이트할 수 없습니다.')
      }
      const extract = join(context.workDir, 'extract')
      mkdirSync(extract)
      try {
        execFileImpl('/usr/bin/ditto', ['-x', '-k', context.archivePath, extract], { stdio: 'ignore' })
      } catch {
        throw Error('업데이트 파일의 압축을 풀지 못했습니다.')
      }
      const extracted = join(extract, 'TabletControl.app')
      if (
        !existsSync(join(extracted, 'Contents/Info.plist')) ||
        !existsSync(join(extracted, 'Contents/MacOS/TabletControl'))
      )
        throw Error('업데이트 앱을 확인하지 못했습니다.')
      let identifier
      let version
      try {
        const readPlist = (key) =>
          String(
            execFileImpl(
              '/usr/bin/plutil',
              ['-extract', key, 'raw', join(extracted, 'Contents/Info.plist')],
              { encoding: 'utf8' },
            ),
          ).trim()
        identifier = readPlist('CFBundleIdentifier')
        version = readPlist('CFBundleShortVersionString')
      } catch {
        throw Error('업데이트 앱의 정보를 확인하지 못했습니다.')
      }
      if (identifier !== 'local.tabletcontrol.desktop')
        throw Error('업데이트 앱의 식별자가 일치하지 않습니다.')
      if (version !== context.latestVersion) throw Error('업데이트 앱의 버전이 일치하지 않습니다.')
      try {
        execFileImpl('/usr/bin/codesign', ['--verify', '--deep', '--strict', extracted], {
          stdio: 'ignore',
        })
      } catch {
        throw Error('업데이트 앱의 서명을 확인하지 못했습니다.')
      }
      const suffix = randomUUID()
      const next = join(parent, `.TabletControl.app.update-${suffix}`)
      const backup = join(parent, `.TabletControl.app.backup-${suffix}`)
      try {
        execFileImpl('/usr/bin/ditto', [extracted, next], { stdio: 'ignore' })
      } catch {
        rmSync(next, { recursive: true, force: true })
        throw Error('업데이트 앱을 설치할 위치에 준비하지 못했습니다.')
      }
      const script = join(context.workDir, 'update.sh')
      try {
        writeFileSync(
          script,
          macUpdateScript({
            parentPid,
            destination,
            next,
            backup,
            workDir: context.workDir,
            open: openCommand,
          }),
          { mode: 0o700 },
        )
        chmodSync(script, 0o700)
        await spawnDetached(spawnImpl, '/bin/sh', [script], {
          detached: true,
          stdio: 'ignore',
          env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        })
      } catch {
        rmSync(next, { recursive: true, force: true })
        throw Error('업데이트 설치 프로그램을 시작하지 못했습니다.')
      }
      return
    }
    if (platform === 'win32') {
      if (typeof parentPid !== 'number' || !Number.isSafeInteger(parentPid) || parentPid <= 0)
        throw Error('앱의 업데이트 실행 위치를 확인하지 못했습니다.')
      if (!execPath || !/\.exe$/i.test(execPath)) throw Error('설치된 앱 위치를 확인하지 못했습니다.')
      const installerName = context.asset.name
      const script = join(context.workDir, 'update.cmd')
      writeFileSync(script, windowsUpdateScript({ parentPid, installerName }), { mode: 0o600 })
      try {
        await spawnDetached(spawnImpl, comspec, ['/d', '/c', 'update.cmd', String(parentPid)], {
          cwd: context.workDir,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
      } catch {
        throw Error('업데이트 설치 프로그램을 시작하지 못했습니다.')
      }
      return
    }
    throw Error('이 운영체제에서는 자동 업데이트를 사용할 수 없습니다.')
  }

  async function runInstall() {
    if (!candidate) throw Error('업데이트 정보를 확인하지 못했습니다.')
    if (typeof quit !== 'function')
      throw Error('앱을 다시 시작할 수 없어 자동 업데이트를 완료하지 못했습니다.')
    controller = new AbortController()
    workDir = mkdtempSync(join(tempRoot, workDirPrefix))
    const archivePath = join(workDir, candidate.asset.name)
    const sha256 = await checksumFor(candidate.asset, candidate.tag, fetchImpl, controller.signal)
    await downloadAsset(
      assetUrl(candidate.tag, candidate.asset.name),
      archivePath,
      candidate.asset,
      sha256,
      fetchImpl,
      controller.signal,
      (progress) => {
        if (state.status === 'downloading') state = { ...state, progress }
      },
    )
    if (stopped) throw Error('업데이트가 취소되었습니다.')
    state = { ...state, status: 'installing', progress: 1, error: undefined }
    const context = {
      workDir,
      archivePath,
      asset: candidate.asset,
      latestVersion: candidate.latestVersion,
      currentVersion,
      platform,
      arch,
    }
    if (applyUpdate) await applyUpdate(context)
    else await applyDefault(context)
    setTimeout(() => {
      try {
        quit()
      } catch (error) {
        installing = false
        state = { ...state, status: 'error', error: messageFor(error) }
        log('TabletControl 업데이트 실패: ' + messageFor(error))
      }
    }, 300).unref()
  }

  function install() {
    if (installing || state.status === 'downloading' || state.status === 'installing') return snapshot()
    if (!candidate || !state.available)
      throw new RequestError(409, '업데이트 정보를 확인하지 못했습니다. 잠시 후 다시 시도하세요.')
    installing = true
    state = { ...state, status: 'downloading', progress: 0, error: undefined }
    void runInstall().catch((error) => {
      installing = false
      if (!stopped) {
        state = { ...state, status: 'error', error: messageFor(error) }
        log('TabletControl 업데이트 실패: ' + messageFor(error))
      }
      if (workDir) {
        try {
          rmSync(workDir, { recursive: true, force: true })
        } catch {
          // 임시 폴더가 남아도 다음 실행에서 정리한다.
        }
      }
      workDir = undefined
    })
    return snapshot()
  }

  function stop() {
    stopped = true
    controller?.abort()
    if (workDir && !installing) {
      try {
        rmSync(workDir, { recursive: true, force: true })
      } catch {
        // 종료를 막지 않는다.
      }
      workDir = undefined
    }
  }

  return { snapshot, check, install, stop }
}
