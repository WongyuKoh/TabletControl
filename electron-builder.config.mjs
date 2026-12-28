import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'

export default {
  appId: 'local.tabletcontrol.desktop',
  productName: 'TabletControl',
  asar: true,
  npmRebuild: false,
  extraMetadata: { main: 'desktop/windows/main.mjs' },
  files: ['desktop/windows/*.mjs', '!**/node_modules/**'],
  extraResources: [
    { from: 'dist', to: 'app-runtime/dist' },
    { from: 'server', to: 'app-runtime/server' },
    { from: 'node_modules/playwright-core', to: 'app-runtime/node_modules/playwright-core' },
  ],
  // extraResources로 지정하면 builder가 원본 package.json을 app.asar에서 제외한다.
  // 런처 메타데이터는 asar에, 원본 Node 패키지 스코프는 app-runtime에 유지한다.
  afterPack: ({ appOutDir, packager }) =>
    copyFile(
      join(packager.projectDir, 'package.json'),
      join(appOutDir, 'resources/app-runtime/package.json'),
    ),
  extraFiles: ['LICENSE'],
  directories: { output: 'release/windows' },
  win: {
    icon: 'public/icon-512.png',
    artifactName: 'TabletControl-${version}-windows-${arch}.${ext}',
    target: [
      { target: 'zip', arch: ['x64'] },
      { target: 'nsis', arch: ['x64'] },
    ],
  },
  nsis: { artifactName: 'TabletControl-${version}-windows-${arch}-setup.${ext}' },
}
