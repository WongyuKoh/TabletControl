import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
const required = [
  'TABLET_ANDROID_KEYSTORE',
  'TABLET_ANDROID_KEY_ALIAS',
  'TABLET_ANDROID_STORE_PASSWORD',
  'TABLET_ANDROID_KEY_PASSWORD',
]
if (!sdk || required.some((name) => !process.env[name]))
  throw Error('Android SDK 및 배포용 서명 환경 변수를 설정하세요. 디버그 키로 대체하지 않습니다.')
if (process.platform === 'win32') throw Error('릴리스 APK 빌드는 macOS 또는 Linux에서 실행하세요.')
const scratch = mkdtempSync(join(tmpdir(), 'tablet-apk-sign-'))
const apk = join(scratch, 'TabletControl.apk')
try {
  const gradle = resolve('mobile/android')
  execFileSync('./gradlew', [':app:testReleaseUnitTest', ':app:assembleRelease'], {
    cwd: gradle,
    stdio: 'inherit',
  })
  execFileSync(
    join(sdk, 'build-tools', '36.0.0', 'apksigner'),
    [
      'sign',
      '--ks',
      resolve(process.env.TABLET_ANDROID_KEYSTORE),
      '--ks-key-alias',
      process.env.TABLET_ANDROID_KEY_ALIAS,
      '--ks-pass',
      'env:TABLET_ANDROID_STORE_PASSWORD',
      '--key-pass',
      'env:TABLET_ANDROID_KEY_PASSWORD',
      '--out',
      apk,
      join(gradle, 'app/build/outputs/apk/release/app-release-unsigned.apk'),
    ],
    { stdio: 'inherit' },
  )
  execFileSync(process.execPath, ['scripts/package-android.mjs', apk], { stdio: 'inherit' })
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
