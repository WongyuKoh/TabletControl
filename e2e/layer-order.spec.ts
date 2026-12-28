import { test, expect, type Locator, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'

let server: Server, url: string
test.beforeAll(async () => {
  server = createServer(createHandler({ dist: resolve('dist'), lan: false }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
})
test.afterAll(() => {
  server.close()
})

async function center(locator: Locator) {
  const { x, y, width, height } = (await locator.boundingBox())!
  return { x: x + width / 2, y: y + height / 2 }
}

async function editor(page: Page, count: number) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const grip = (n: number) => button('순서 변경 · 레이어 ' + n)
  const names = page.locator('.layer-name')
  const order = (...rows: number[]) => expect(names).toHaveText(rows.map((n) => '레이어 ' + n))
  const selected = (n: number) => expect(page.locator('.layer.chosen .layer-name')).toHaveText('레이어 ' + n)
  async function drag(from: number, to: number) {
    const start = await center(grip(from))
    const end = await center(grip(to))
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 6 })
  }

  await page.goto(url)
  await button('파일 메뉴').click()
  await button('빈 화면 만들기').click()
  await expect(names).toHaveCount(0)
  for (let i = 0; i < count; i++) await button('레이어 추가').click()
  return { button, grip, order, selected, drag }
}

test('마우스로 여러 칸 옮기면 겹친 색상과 선택이 바뀌고, 저장 후에도 한 번에 되돌린다', async ({ page }) => {
  const { button, grip, order, selected, drag } = await editor(page, 1)
  await expect(grip(1)).toBeDisabled()
  const canvas = page.locator('.art canvas')
  const color = () =>
    canvas.evaluate((c: HTMLCanvasElement) =>
      Array.from(c.getContext('2d')!.getImageData(c.width / 2, c.height / 2, 1, 1).data).slice(0, 3),
    )
  const red = [255, 83, 94]
  const blue = [74, 185, 255]
  await canvas.click()
  await button('레이어 추가').click()
  await button('#4ab9ff').click()
  await canvas.click()
  await button('레이어 추가').click()
  await drag(1, 3)
  await expect(page.locator('[data-drop="before"]')).toHaveText('레이어 3')
  await order(3, 2, 1)
  await selected(3)
  expect(await color()).toEqual(blue)
  await page.mouse.up()
  await order(1, 3, 2)
  await selected(1)
  await expect(button('앞으로')).toBeDisabled()
  expect(await color()).toEqual(red)
  await page.evaluate(() => window.tabletControlFlush?.())
  await page.reload()
  await order(1, 3, 2)
  await selected(1)
  await button('실행 취소').click()
  await order(3, 2, 1)
  expect(await color()).toEqual(blue)
  await button('숨기기 · 레이어 3').click()
  await button('다시 실행').click()
  await order(1, 3, 2)
  await expect(button('표시 · 레이어 3')).toBeVisible()
  expect(await color()).toEqual(red)

  await drag(1, 2)
  await expect(page.locator('[data-drop="after"]')).toHaveText('레이어 2')
  await page.mouse.up()
  await order(3, 2, 1)
  await expect(button('뒤로')).toBeDisabled()
  await button('앞으로').click()
  await order(3, 1, 2)
  await button('뒤로').click()
  await order(3, 2, 1)
})

test('잠긴 레이어와 원본은 끌 수 없고 취소하거나 목록 밖에 놓으면 순서와 선택이 유지된다', async ({
  page,
}) => {
  const { button, grip, order, selected, drag } = await editor(page, 3)
  await button('잠금 · 레이어 2').click()
  await expect(grip(2)).toBeDisabled()
  await expect(page.locator('.layer.base .layer-grip')).toHaveCount(0)
  await drag(2, 3)
  await page.mouse.up()
  await order(3, 2, 1)
  await drag(1, 3)
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-drop]')).toHaveCount(0)
  await page.mouse.up()
  await drag(1, 3)
  await page.mouse.move(300, 300)
  await page.mouse.up()
  await drag(1, 1)
  await page.mouse.up()
  await selected(3)
  await order(3, 2, 1)
  await button('숨기기 · 레이어 1').click()
  await grip(1).press('ArrowUp')
  await order(3, 1, 2)
  await selected(1)
  await expect(button('표시 · 레이어 1')).toBeVisible()
  await expect(page.locator('.layer-list > :last-child')).toHaveClass(/base/)
})

test('손가락으로 위아래로 정렬하고 터치를 취소하거나 펜으로 중간에 끼운다 @cdp', async ({ page }) => {
  const { button, grip, order, selected } = await editor(page, 3)
  const cd = await page.context().newCDPSession(page)
  async function touch(from: number, to: number, cancel = false) {
    const start = await center(grip(from))
    const end = await center(grip(to))
    await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
    await expect(page.locator('[data-drop]')).toHaveText('레이어 ' + to)
    await cd.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
  }
  await touch(1, 3, true)
  await order(3, 2, 1)
  await selected(3)
  await touch(1, 3)
  await order(1, 3, 2)
  await selected(1)
  await touch(1, 2)
  await order(3, 2, 1)
  await button('실행 취소').tap()
  await order(1, 3, 2)
  await button('다시 실행').tap()
  await order(3, 2, 1)
  for (const type of ['mousePressed', 'mouseMoved', 'mouseReleased'] as const) {
    await cd.send('Input.dispatchMouseEvent', {
      type,
      pointerType: 'pen',
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      force: type === 'mouseReleased' ? 0 : 0.5,
      ...(await center(grip(type === 'mousePressed' ? 3 : 2))),
    })
  }
  await order(2, 3, 1)
  await selected(3)
})

test('손잡이 밖에서 손가락을 쓸면 정렬하지 않고 목록만 스크롤한다 @cdp', async ({ page }) => {
  const { button, order, selected } = await editor(page, 10)
  const list = page.locator('.layer-list')
  const start = await center(button('레이어 8 선택'))
  const cd = await page.context().newCDPSession(page)
  await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
  await cd.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ ...start, y: start.y - 80 }],
  })
  await cd.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await order(10, 9, 8, 7, 6, 5, 4, 3, 2, 1)
  await selected(10)
})

test('좁은 패널에서 이름을 읽을 수 있고 긴 목록의 양 끝까지 자동으로 스크롤된다', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 800 })
  const { grip, selected, button } = await editor(page, 14)
  const list = page.locator('.layer-list')
  const name = button('레이어 14 선택').locator('span').last()
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const { y, height } = (await list.boundingBox())!
  for (const down of [true, false]) {
    const start = await center(grip(14))
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x, down ? y + height - 4 : y + 4)
    await expect(page.locator('[data-drop]')).toHaveText(down ? '레이어 1' : '레이어 13')
    await page.mouse.up()
    await selected(14)
    const names = list.locator('.layer-name')
    await expect(down ? names.last() : names.first()).toHaveText('레이어 14')
    await expect(grip(14)).toBeInViewport()
  }
})
