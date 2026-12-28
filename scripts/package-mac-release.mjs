import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform !== 'darwin') throw Error('macOS 릴리스 압축은 macOS에서 실행하세요.')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const app = join('release', 'TabletControl.app')
if (!existsSync(app))
  throw Error('release/TabletControl.app이 없습니다. 먼저 npm run desktop:build를 실행하세요.')
const profile = process.env.TABLET_MAC_NOTARY_PROFILE?.trim()
const distIdentity = process.env.TABLET_MAC_SIGN_IDENTITY?.trim()
const preview = !profile
if (distIdentity && preview)
  throw Error('Developer ID 배포용 ZIP에는 TABLET_MAC_NOTARY_PROFILE이 필요합니다.')
const output = join(
  'release',
  `TabletControl-${version}-macOS-${process.arch}${preview ? '-preview' : ''}.zip`,
)
const scratch = mkdtempSync(join('release', '.mac-archive-'))
const archive = join(scratch, 'archive.zip')
const zip = () =>
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, archive], { stdio: 'inherit' })
try {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
  if (profile) {
    // codesign의 진단은 stderr로 출력된다. 검증 요구사항은 인증서 용도와 런타임 서명을 별도로 확인한다.
    const { stderr } = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', app], { encoding: 'utf8' })
    if (
      !/^Authority=Developer ID Application:/m.test(stderr) ||
      !/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(stderr)
    )
      throw Error('먼저 Developer ID와 Hardened Runtime으로 빌드해야 합니다.')
    zip()
    execFileSync(
      '/usr/bin/xcrun',
      ['notarytool', 'submit', archive, '--keychain-profile', profile, '--wait'],
      { stdio: 'inherit' },
    )
    execFileSync('/usr/bin/xcrun', ['stapler', 'staple', app], { stdio: 'inherit' })
    execFileSync('/usr/bin/xcrun', ['stapler', 'validate', app], { stdio: 'inherit' })
    rmSync(archive)
  }
  zip()
  renameSync(archive, output)
  console.log(`macOS ${preview ? '로컬 검증용(미공증)' : '공증된 배포용'} 압축 완료 · ${output}`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
