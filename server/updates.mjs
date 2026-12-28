import { hash, randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { RequestError } from './control.mjs'

const maxSize = 128 * 1024 * 1024
const androidPackage = 'local.tabletcontrol.tablet'
const official =
  /^https:\/\/(testflight\.apple\.com\/join\/[a-zA-Z0-9]{8}|apps\.apple\.com\/app\/id[1-9]\d{0,18})$/

function validVersion(info) {
  return (
    Number.isSafeInteger(info?.versionCode) &&
    info.versionCode > 0 &&
    info.versionCode <= 2100000000 &&
    typeof info.versionName === 'string' &&
    /^\d+(?:\.\d+){1,3}$/.test(info.versionName) &&
    info.versionName.length <= 32
  )
}

export function androidRelease({ packageName, versionName, versionCode }, bytes) {
  const size = bytes.length
  if (
    !validVersion({ versionName, versionCode }) ||
    packageName !== androidPackage ||
    !size ||
    size > maxSize
  )
    throw Error('갤럭시 탭 APK의 패키지 이름, 버전 또는 크기를 확인하세요.')
  return { packageName, versionName, versionCode, size, sha256: hash('sha256', bytes) }
}

export function ipadRelease(source, url) {
  function setting(name) {
    const matches = [...source.matchAll(new RegExp('^\\s*' + name + '\\s*=\\s*([0-9.]+);', 'gm'))]
    const values = new Set(matches.map((match) => match[1]))
    if (values.size !== 1) throw Error('iPad 빌드 설정을 확인하세요. ' + name)
    return matches[0][1]
  }
  return checkIPad(
    { versionName: setting('MARKETING_VERSION'), versionCode: Number(setting('CURRENT_PROJECT_VERSION')) },
    url,
  )
}

function checkIPad(info, url) {
  if (!validVersion(info) || (url && !official.test(url)))
    throw Error('iPad의 버전과 Apple 배포 주소를 확인하세요.')
  return { versionName: info.versionName, versionCode: info.versionCode, ...(url && { url }) }
}

export function readAndroid(folder) {
  let info
  try {
    info = JSON.parse(readFileSync(join(folder, 'TabletControl.android.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  const path = join(folder, 'TabletControl.apk')
  const stat = statSync(path)
  if (!stat.isFile() || stat.size !== info?.size || stat.size > maxSize)
    throw Error('APK 크기가 일치하지 않습니다.')
  const bytes = readFileSync(path)
  const release = androidRelease(info, bytes)
  if (release.sha256 !== info.sha256) throw Error('APK와 배포 정보가 일치하지 않습니다.')
  // Serve the exact bytes checked at startup, even while another build replaces the file.
  return { release, bytes }
}

export function loadUpdates(root, desktop, url = process.env.TABLET_IPAD_UPDATE_URL) {
  const folder = join(root, 'release')
  let android, ipad
  try {
    android = readAndroid(folder)
  } catch {
    console.warn('갤럭시 탭 업데이트 파일을 검증하지 못해 배포를 생략합니다.')
  }
  try {
    if (desktop) {
      const info = JSON.parse(readFileSync(join(folder, 'TabletControl.ipad.json'), 'utf8'))
      ipad = checkIPad(info, url || info.url)
    } else {
      ipad = ipadRelease(
        readFileSync(join(root, 'mobile/ipad/TabletControl.xcodeproj/project.pbxproj'), 'utf8'),
        url,
      )
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('iPad 빌드 정보 또는 배포 주소를 확인하세요.')
  }
  return createUpdates(android, ipad)
}

export function createUpdates(android, ipad, now = Date.now) {
  const installers = new Map()
  const lifetime = 10 * 60 * 1000

  function issue(owner, limit) {
    if (!android) throw new RequestError(404, '갤럭시 탭 설치 파일이 없습니다.')
    const time = now()
    const active = []
    for (const [path, link] of installers) {
      if (link.expires <= time) installers.delete(path)
      else if (link.owner === owner) active.push(path)
    }
    if (active.length >= limit) installers.delete(active[0])
    const path = '/api/updates/install/' + randomBytes(32).toString('base64url') + '/TabletControl.apk'
    installers.set(path, { owner, expires: time + lifetime })
    return { path, lifetime }
  }

  return {
    manifest: { ...(android && { android: android.release }), ...(ipad && { ipad }) },
    issue: () => issue('mac', 1),
    issueTablet(deviceKey) {
      // 등록한 기기는 각자 한 주소만 유지한다. 메인 QR 키는 여러 태블릿이 공유할 수 있다.
      return deviceKey ? issue(hash('sha256', deviceKey), 1) : issue('shared', 64)
    },
    revokeTablet(deviceKey) {
      const owner = hash('sha256', deviceKey)
      for (const [path, link] of installers) if (link.owner === owner) installers.delete(path)
    },
    clear() {
      installers.clear()
    },
    download(req, res, path) {
      if (path && !(installers.get(path)?.expires > now())) {
        installers.delete(path)
        throw new RequestError(
          404,
          '설치 주소가 만료되었습니다. 태블릿에서 새 주소를 복사하거나 Mac에서 설치 QR 코드를 다시 열어 주세요.',
        )
      }
      if (!android) throw new RequestError(404, '갤럭시 탭 설치 파일이 없습니다.')
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="TabletControl.apk"',
        'Content-Length': android.bytes.length,
      })
      res.end(req.method === 'HEAD' ? undefined : android.bytes)
    },
  }
}
