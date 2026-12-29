import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'

type UpdateState = {
  currentVersion: string
  latestVersion?: string
  available: boolean
  status: 'checking' | 'idle' | 'available' | 'downloading' | 'installing' | 'error'
  progress?: number
  error?: string
}

async function start(appUpdate: { snapshot: () => UpdateState; install: () => UpdateState }) {
  const server = createServer(
    createHandler({
      dist: resolve('dist'),
      guestPort: 4174,
      lan: false,
      appUpdate,
      displays: { appWindow: { screen: { id: 1 } } },
    }),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`,
    close() {
      server.closeAllConnections()
      server.close()
    },
  }
}

test('앱 시작 시 새 버전을 확인해 모달을 띄우고 버튼 한 번으로 업데이트를 시작한다', async ({ page }) => {
  let state: UpdateState = { currentVersion: '0.1.1', available: false, status: 'checking' }
  let installs = 0
  const appUpdate = {
    snapshot: () => state,
    install: () => {
      installs++
      state = { ...state, status: 'downloading', progress: 0.4 }
      return state
    },
  }
  const server = await start(appUpdate)
  try {
    await page.addInitScript(() => {
      window.tabletControlPlatform = 'darwin'
    })
    await page.goto(server.url)
    const dialog = page.getByRole('dialog', { name: 'TabletControl 업데이트' })
    await expect(dialog).toHaveCount(0)
    state = { currentVersion: '0.1.1', latestVersion: '0.1.2', available: true, status: 'available' }
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('0.1.1')
    await expect(dialog).toContainText('0.1.2')
    await dialog.getByRole('button', { name: '업데이트', exact: true }).click()
    await expect.poll(() => installs).toBe(1)
    await expect(dialog.getByRole('status')).toContainText('업데이트를 다운로드하고 있습니다. 40%')
    await expect(dialog.getByRole('button', { name: '나중에', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    state = { ...state, status: 'installing', progress: 1 }
    await expect(dialog.getByRole('status')).toContainText('업데이트를 설치하고 있습니다.')
    await expect(dialog.getByRole('button', { name: '나중에', exact: true })).toHaveCount(0)
  } finally {
    server.close()
  }
})

test('일반 브라우저 관리 화면에는 데스크톱 업데이트 모달을 표시하지 않는다', async ({ page }) => {
  const state: UpdateState = {
    currentVersion: '0.1.1',
    latestVersion: '0.1.2',
    available: true,
    status: 'available',
  }
  const server = await start({
    snapshot: () => state,
    install: () => state,
  })
  try {
    await page.goto(server.url)
    await expect(page.getByRole('button', { name: '기기 연결', exact: true })).toBeVisible()
    await page.waitForTimeout(1200)
    await expect(page.getByRole('dialog', { name: 'TabletControl 업데이트' })).toHaveCount(0)
  } finally {
    server.close()
  }
})

test('작업 저장에 실패하면 업데이트를 시작하지 않고 저장 성공 후 다시 시도할 수 있다', async ({ page }) => {
  let state: UpdateState = {
    currentVersion: '0.1.1',
    latestVersion: '0.1.2',
    available: true,
    status: 'available',
  }
  let installs = 0
  const appUpdate = {
    snapshot: () => state,
    install: () => {
      installs++
      state = { ...state, status: 'downloading', progress: 0.4 }
      return state
    },
  }
  const server = await start(appUpdate)
  try {
    await page.addInitScript(() => {
      window.tabletControlPlatform = 'darwin'
    })
    await page.goto(server.url)
    const dialog = page.getByRole('dialog', { name: 'TabletControl 업데이트' })
    await expect(dialog).toBeVisible()
    await page.evaluate(() => {
      window.tabletControlFlush = async () => 'failed'
    })
    await dialog.getByRole('button', { name: '업데이트', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('작업을 저장하지 못했습니다.')
    expect(installs).toBe(0)
    await page.evaluate(() => {
      window.tabletControlFlush = async () => 'saved'
    })
    await dialog.getByRole('button', { name: '다시 시도', exact: true }).click()
    await expect.poll(() => installs).toBe(1)
    await expect(dialog.getByRole('status')).toContainText('업데이트를 다운로드하고 있습니다. 40%')
  } finally {
    server.close()
  }
})

test('업데이트 오류를 보여 주고 다시 시도 버튼으로 재시작할 수 있다', async ({ page }) => {
  let state: UpdateState = {
    currentVersion: '0.1.1',
    latestVersion: '0.1.2',
    available: true,
    status: 'available',
  }
  let installs = 0
  const appUpdate = {
    snapshot: () => state,
    install: () => {
      installs++
      state =
        installs === 1
          ? { ...state, status: 'error', error: '업데이트 파일을 내려받지 못했습니다.' }
          : { ...state, status: 'downloading', progress: 0.25, error: undefined }
      return state
    },
  }
  const server = await start(appUpdate)
  try {
    await page.addInitScript(() => {
      window.tabletControlPlatform = 'win32'
    })
    await page.goto(server.url)
    const dialog = page.getByRole('dialog', { name: 'TabletControl 업데이트' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: '업데이트', exact: true }).click()
    await expect.poll(() => installs).toBe(1)
    await expect(dialog.getByRole('alert')).toContainText('업데이트 파일을 내려받지 못했습니다.')
    const retry = dialog.getByRole('button', { name: '다시 시도', exact: true })
    await expect(retry).toBeEnabled()
    await retry.click()
    await expect.poll(() => installs).toBe(2)
    await expect(dialog.getByRole('status')).toContainText('업데이트를 다운로드하고 있습니다. 25%')
  } finally {
    server.close()
  }
})
