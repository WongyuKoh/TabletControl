import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

if (process.platform !== 'darwin') throw Error('데스크톱 앱은 macOS에서 빌드하세요.')

const name = 'TabletControl'
const version = JSON.parse(readFileSync('package.json')).version
const minimum = '14.2'
const target = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx' + minimum
const output = 'release/' + name + '.app'
mkdirSync('release', { recursive: true })
// 컴파일이나 서명 검증이 실패해도 이전 빌드는 유지한다.
const staging = mkdtempSync('release/.build-')
const app = join(staging, name + '.app')
const contents = join(app, 'Contents')
const resources = join(contents, 'Resources')
const run = (cmd, ...args) => execFileSync('/usr/bin/' + cmd, args, { stdio: 'inherit' })

function bundle() {
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  const info = {
    CFBundleIdentifier: 'local.tabletcontrol.desktop',
    CFBundleName: name,
    CFBundleExecutable: name,
    CFBundleIconFile: name + '.icns',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    CFBundleDevelopmentRegion: 'ko',
    LSMinimumSystemVersion: minimum,
    NSHighResolutionCapable: true,
    NSLocalNetworkUsageDescription: '같은 네트워크의 태블릿과 화면을 공유하고 입력을 받습니다.',
    NSScreenCaptureUsageDescription: '선택한 Mac 창을 태블릿에 표시합니다.',
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
  }
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(contents, 'Info.plist'), '--', '-'], {
    input: JSON.stringify(info),
  })
  run(
    'swiftc',
    '-parse-as-library',
    '-O',
    '-target',
    target,
    'desktop/main.swift',
    '-o',
    join(contents, 'MacOS', name),
  )
  cpSync(process.execPath, join(contents, 'Helpers/node'))
  const license = join(dirname(process.execPath), '../LICENSE')
  if (existsSync(license)) cpSync(license, join(resources, 'Node-LICENSE'))
  // Keep Node's package scope inside the app even when it lives in a protected folder.
  for (const path of ['dist', 'server', 'package.json', 'node_modules/playwright-core', 'LICENSE'])
    cpSync(path, join(resources, path), { recursive: true, dereference: true })
  cpSync('desktop/watch-parent.mjs', join(resources, 'watch-parent.mjs'))
}

function icon() {
  const icons = join(staging, name + '.iconset')
  mkdirSync(icons)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const file = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
      execFileSync('/usr/bin/sips', [
        '-Z',
        String(size * scale),
        'public/icon-512.png',
        '--out',
        join(icons, file),
      ])
    }
  }
  run('iconutil', '-c', 'icns', '-o', join(resources, name + '.icns'), icons)
}

function helpers() {
  // server/mac-control.mjs와 server/monitor.mjs가 찾는 이름으로 미리 빌드한다.
  // 실행 시 읽기 전용인 앱 번들에 Swift 캐시를 만들 필요가 없다.
  const cache = join(resources, 'node_modules/.cache/tablet-control')
  mkdirSync(cache, { recursive: true })
  for (const [name, file] of [
    ['mac-control', 'MacControl.swift'],
    ['monitor', 'Monitor.swift'],
  ]) {
    const source = join(resources, 'server', file)
    const key = hash('sha256', Buffer.concat([Buffer.from(target), readFileSync(source)]))
    run('swiftc', '-parse-as-library', '-O', '-target', target, source, '-o', join(cache, name + '-' + key))
  }
}

try {
  bundle()
  icon()
  helpers()
  run('codesign', '--force', '--sign', '-', app)
  run('codesign', '--verify', '--deep', '--strict', app)
  rmSync(output, { recursive: true, force: true })
  renameSync(app, output)
  console.log('macOS 앱 빌드 완료 · ' + output)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
