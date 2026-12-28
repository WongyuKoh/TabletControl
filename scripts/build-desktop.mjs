import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { ipadRelease, readAndroid } from '../server/updates.mjs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

if (process.platform !== 'darwin') throw Error('데스크톱 앱은 macOS에서 빌드하세요.')

const name = 'TabletControl'
const version = JSON.parse(readFileSync('package.json')).version
const minimum = '14.2'
const target = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx' + minimum
const output = 'release/' + name + '.app'
const distributionIdentity = process.env.TABLET_MAC_SIGN_IDENTITY?.trim()
if (distributionIdentity && !distributionIdentity.startsWith('Developer ID Application: '))
  throw Error('공개 빌드에는 Developer ID Application 서명 ID를 지정하세요.')
// The pin is shared by all checkouts for this Mac user. Never silently fall back
// to an ad-hoc signature if a configured signing key is missing or unreadable.
const pin = join(homedir(), 'Library', 'Application Support', name, 'signing-identity')
let identity = '-'
if (!distributionIdentity) {
  try {
    identity = readFileSync(pin, 'utf8').trim()
    if (!/^[A-F0-9]{40}$/.test(identity)) throw Error('TabletControl 로컬 서명 설정을 확인하세요.')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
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
  const folder = join(resources, 'release')
  mkdirSync(folder)
  if (!distributionIdentity || process.env.TABLET_IPAD_UPDATE_URL) {
    const ipad = ipadRelease(
      readFileSync('mobile/ipad/TabletControl.xcodeproj/project.pbxproj', 'utf8'),
      process.env.TABLET_IPAD_UPDATE_URL,
    )
    writeFileSync(join(folder, 'TabletControl.ipad.json'), JSON.stringify(ipad))
  }
  const android =
    (!distributionIdentity || process.env.TABLET_INCLUDE_ANDROID === '1') && readAndroid('release')
  if (android) {
    writeFileSync(join(folder, 'TabletControl.apk'), android.bytes)
    writeFileSync(join(folder, 'TabletControl.android.json'), JSON.stringify(android.release))
  } else if (!distributionIdentity)
    console.warn('갤럭시 탭 배포 파일이 없습니다. APK를 포함하려면 npm run desktop:with-tablet을 실행하세요.')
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

function buildMacControl() {
  // 앱 자체가 화면을 표시하므로 웹 서버용 Monitor 창은 번들에 필요하지 않다.
  const cache = join(resources, 'node_modules/.cache/tablet-control')
  mkdirSync(cache, { recursive: true })
  const source = join(resources, 'server', 'MacControl.swift')
  const key = hash('sha256', Buffer.concat([Buffer.from(target), readFileSync(source)]))
  const helper = distributionIdentity
    ? join(contents, 'Helpers', 'TabletControlWindowControl')
    : join(cache, 'mac-control-' + key)
  run('swiftc', '-parse-as-library', '-O', '-target', target, source, '-o', helper)
  return helper
}

try {
  bundle()
  icon()
  const helper = buildMacControl()
  if (distributionIdentity) {
    const sign = ['--force', '--timestamp', '--options', 'runtime', '--sign', distributionIdentity]
    const entitlements = join(staging, 'Node.entitlements')
    writeFileSync(
      entitlements,
      '<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>',
    )
    run('codesign', ...sign, '--entitlements', entitlements, join(contents, 'Helpers/node'))
    run('codesign', ...sign, helper)
    run('codesign', ...sign, app)
  } else run('codesign', '--force', '--timestamp=none', '--sign', identity, app)
  if (!distributionIdentity && identity !== '-') {
    run(
      'codesign',
      '--verify',
      '-R=identifier "local.tabletcontrol.desktop" and certificate leaf = H"' + identity + '"',
      app,
    )
  }
  run('codesign', '--verify', '--deep', '--strict', app)
  rmSync(output, { recursive: true, force: true })
  renameSync(app, output)
  console.log('macOS 앱 빌드 완료 · ' + output)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
