import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const args = process.argv.slice(2)
const dir = args.length === 1 && args[0] === '--dir'
const windows = process.platform === 'win32'

try {
  if (args.length && !dir) throw new Error('사용법: node scripts/build-windows.mjs [--dir]')
  if (
    !existsSync(join(root, 'node_modules/electron-builder/package.json')) ||
    !existsSync(join(root, 'node_modules/playwright-core/package.json'))
  ) {
    throw new Error('먼저 npm ci를 실행하세요.')
  }
  if (!existsSync(join(root, 'dist/index.html')) || !existsSync(join(root, 'dist/sw.js'))) {
    throw new Error('먼저 npm run build로 웹 앱을 빌드하세요.')
  }

  const target = dir ? ['dir'] : []
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('electron-builder/cli.js'),
      '--config',
      'electron-builder.config.mjs',
      '--win',
      ...target,
      '--x64',
      '--publish',
      'never',
    ],
    { cwd: root, stdio: 'inherit' },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      !windows
        ? 'Windows 대상 패키징에 실패했습니다. 위 로그를 확인하거나 Windows CI에서 실행하세요.'
        : 'Windows 패키징에 실패했습니다. 위 로그를 확인하세요.',
    )
  }
  console.log('Windows 빌드 완료 · release/windows')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
