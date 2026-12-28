import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform !== 'darwin') throw Error('macOS 릴리스 압축은 macOS에서 실행하세요.')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const app = join('release', 'TabletControl.app')
if (!existsSync(app)) throw Error('release/TabletControl.app이 없습니다. 먼저 npm run desktop:build를 실행하세요.')
const output = join('release', `TabletControl-${version}-macOS-${process.arch}.zip`)
rmSync(output, { force: true })
execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, output], { stdio: 'inherit' })
console.log('macOS 릴리스 압축 완료 · ' + output)
