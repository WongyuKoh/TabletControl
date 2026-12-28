import { expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, preview, type PreviewServer } from 'vite'

const base = '/TabletControl/'
let directory: string
let site: PreviewServer
let connection: string
let landing: string

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tablet-pages-'))
  await build({
    configFile: resolve('vite.pages.config.ts'),
    build: { outDir: directory },
    logLevel: 'silent',
  })
  site = await preview({
    configFile: false,
    root: directory,
    base,
    appType: 'mpa',
    build: { outDir: '.' },
    preview: { host: '127.0.0.1', port: 0 },
    logLevel: 'silent',
  })
  const { port } = site.httpServer.address() as { port: number }
  connection = `http://127.0.0.1:${port}${base}`
  landing = `${connection}landing/`
})

test.afterAll(async () => {
  await site?.close()
  if (directory) await rm(directory, { recursive: true, force: true })
})

test('소개에서 실제 편집 예시를 비교하고 Mac·Windows 설치 파일을 찾을 수 있다', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(landing)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('화면 위에 바로, 수정안을 그리세요.')
  const marked = page.getByAltText(
    'TabletControl 편집기에서 여행 사이트의 버튼을 붉은 원과 화살표로 표시한 화면',
  )
  const original = page.getByAltText('펜으로 표시하기 전, 같은 여행 사이트의 원본 화면')
  await expect(marked).toBeVisible()
  await expect(marked).toHaveJSProperty('naturalWidth', 1280)
  await expect(original).toBeHidden()

  await page.getByRole('radio', { name: '수정안' }).press('ArrowLeft')
  await expect(page.getByRole('radio', { name: '원본' })).toBeChecked()
  await expect(original).toBeVisible()
  await expect(original).toHaveJSProperty('naturalWidth', 1280)
  await expect(marked).toBeHidden()

  await page.getByRole('link', { name: '호스트 앱 받기' }).click()
  await expect(page).toHaveURL(`${landing}#download`)
  await expect(page.getByRole('link', { name: /Mac용 DMG/ })).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\/WongyuKoh\/TabletControl\/releases\/download\/[^/]+\/[^/]+-macOS-arm64\.dmg$/,
  )
  await expect(page.getByRole('link', { name: /Windows용 EXE/ })).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\/WongyuKoh\/TabletControl\/releases\/download\/[^/]+\/[^/]+-windows-x64-setup\.exe$/,
  )
})

test('작은 화면에서도 소개가 가로로 넘치지 않고 기존 연결 화면을 그대로 연다', async ({ page }) => {
  await page.goto(landing)
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await page.setViewportSize({ width: 390, height: 850 })
  await page.locator('.compare label').filter({ hasText: '원본' }).tap()
  await expect(page.getByRole('radio', { name: '원본' })).toBeChecked()
  await page.getByRole('link', { name: '웹으로 연결' }).tap()
  await expect(page).toHaveURL(connection)
  await expect(page.getByRole('heading', { name: '호스트에 연결하세요' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'QR 코드 스캔' })).toBeEnabled()
  await page.getByRole('link', { name: '제품 소개' }).click()
  await expect(page).toHaveURL(landing)
})
