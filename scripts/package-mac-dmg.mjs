import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'

if (process.platform !== 'darwin') throw Error('macOS DMG는 macOS에서만 만들 수 있습니다.')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const app = resolve(process.env.TABLET_MAC_APP || join('release', 'TabletControl.app'))
if (!existsSync(app)) throw Error(`${app}이 없습니다. 먼저 npm run desktop:build를 실행하세요.`)
const profile = process.env.TABLET_MAC_NOTARY_PROFILE?.trim()
const distIdentity = process.env.TABLET_MAC_SIGN_IDENTITY?.trim()
if (distIdentity && !profile)
  throw Error('Developer ID 배포용 DMG에는 TABLET_MAC_NOTARY_PROFILE이 필요합니다.')
const output = join('release', `TabletControl-${version}-macOS-${process.arch}.dmg`)
const scratch = mkdtempSync(join('release', '.mac-dmg-'))
const staged = join(scratch, 'TabletControl')
const temporary = join(scratch, 'TabletControl.dmg')
try {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
  if (profile) {
    const { stderr } = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', app], { encoding: 'utf8' })
    if (
      !/^Authority=Developer ID Application:/m.test(stderr) ||
      !/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(stderr)
    )
      throw Error('먼저 Developer ID와 Hardened Runtime으로 앱을 빌드하세요.')
  }
  mkdirSync(staged)
  execFileSync('/usr/bin/ditto', [app, join(staged, 'TabletControl.app')], { stdio: 'inherit' })
  symlinkSync('/Applications', join(staged, 'Applications'), 'dir')
  execFileSync(
    '/usr/bin/hdiutil',
    [
      'create',
      '-volname',
      'TabletControl',
      '-srcfolder',
      staged,
      '-ov',
      '-format',
      'UDZO',
      '-fs',
      'HFS+',
      '-imagekey',
      'zlib-level=9',
      temporary,
    ],
    { stdio: 'inherit' },
  )
  if (distIdentity) {
    execFileSync('/usr/bin/codesign', ['--force', '--timestamp', '--sign', distIdentity, temporary], {
      stdio: 'inherit',
    })
    if (profile) {
      execFileSync(
        '/usr/bin/xcrun',
        ['notarytool', 'submit', temporary, '--keychain-profile', profile, '--wait'],
        { stdio: 'inherit' },
      )
      execFileSync('/usr/bin/xcrun', ['stapler', 'staple', temporary], { stdio: 'inherit' })
      execFileSync('/usr/bin/xcrun', ['stapler', 'validate', temporary], { stdio: 'inherit' })
    }
  }
  renameSync(temporary, output)
  console.log(`macOS ${profile ? '공증된' : '로컬 검증용(미공증)'} DMG 완료 · ${output}`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
