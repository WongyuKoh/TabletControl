import { expect, test } from '@playwright/test'
import { build } from 'vite'

test('웹 연결 목록은 키 없이 두 주소를 저장하고 선택과 개별 삭제를 지원한다', async ({ page }) => {
  const result = await build({
    configFile: 'vite.pages.config.ts',
    logLevel: 'silent',
    build: { write: false },
  })
  const files = (Array.isArray(result) ? result : [result]).flatMap((bundle) =>
    'output' in bundle ? bundle.output : [],
  )
  const base = 'https://start.example.org/TabletControl/'
  const connection = `${base}connect/`
  await page.route('**/*', async (route) => {
    const url = route.request().url()
    if (!url.startsWith(base)) return route.fulfill({ body: 'host' })
    const path = url.slice(base.length) + (url.endsWith('/') ? 'index.html' : '')
    const file = files.find((item) => item.fileName === path)
    if (!file) return route.abort()
    const contentType =
      file.type === 'chunk' ? 'text/javascript' : file.fileName.endsWith('.css') ? 'text/css' : 'text/html'
    await route.fulfill({ contentType, body: file.type === 'chunk' ? file.code : Buffer.from(file.source) })
  })
  const hosts = ['https://mac.example.org', 'https://pc.example.org']
  for (const host of hosts) {
    await page.goto(connection)
    const address = host + '/#key=' + 'a'.repeat(43)
    await page.locator('#address').fill(address)
    await page.getByRole('checkbox').check()
    await page.locator('#connect').click()
    await expect(page).toHaveURL(address)
  }
  await page.goto(base)
  await page.getByRole('link', { name: '태블릿·다른 기기 연결', exact: true }).click()
  await expect(page).toHaveURL(connection)
  await expect(page.locator('#saved-hosts a')).toHaveText([...hosts].reverse())
  expect(await page.evaluate(() => Object.values(localStorage))).toEqual([
    JSON.stringify([...hosts].reverse()),
  ])
  await page.getByRole('button', { name: hosts[1] + ' 목록에서 삭제' }).click()
  await page.reload()
  await expect(page.locator('#saved-hosts a')).toHaveText([hosts[0]])
  await page.getByRole('link', { name: hosts[0] }).click()
  await expect(page).toHaveURL(hosts[0] + '/')
})
