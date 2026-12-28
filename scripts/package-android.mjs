import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { androidRelease } from '../server/updates.mjs'

const folder = 'mobile/android/app/build/outputs/apk/debug'
const apk = process.argv[2] || join(folder, 'app-debug.apk')
if (process.argv.length > 3) throw Error('사용법: node scripts/package-android.mjs [서명된 APK 경로]')
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
const tools = sdk ? join(sdk, 'build-tools', '36.0.0') : ''
execFileSync(join(tools, 'apksigner'), ['verify', apk])
const badging = execFileSync(join(tools, 'aapt'), ['dump', 'badging', apk], { encoding: 'utf8' })
const parsed = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/.exec(badging)
if (!parsed) throw Error('APK 버전 정보를 읽지 못했습니다.')
const [, packageName, code, versionName] = parsed
const bytes = readFileSync(apk)
const info = androidRelease({ packageName, versionCode: Number(code), versionName }, bytes)
mkdirSync('release', { recursive: true })
for (const [ext, data] of [
  ['apk', bytes],
  ['android.json', JSON.stringify(info) + '\n'],
]) {
  const file = 'release/TabletControl.' + ext
  const temp = file + '.' + process.pid
  writeFileSync(temp, data)
  renameSync(temp, file)
}
console.log('갤럭시 탭 배포 파일 준비 완료 · ' + versionName + ' (' + code + ')')
