import { test, expect, type Page } from '@playwright/test'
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

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
function numeric(page: Page, label: string) {
  const input = page.getByRole('spinbutton', { name: label + ' 입력', exact: true })
  const range = page.getByRole('slider', { name: label, exact: true })
  return {
    input,
    range,
    minus: button(page, label + ' 줄이기'),
    plus: button(page, label + ' 늘리기'),
    async expectValue(value: number) {
      await expect(input).toHaveValue(String(value))
      await expect(range).toHaveValue(String(value))
    },
  }
}

test('굵기를 탭해 숫자를 교체하고 버튼과 슬라이더로 한 칸씩 바꾼다', async ({ page }) => {
  await page.goto(url)
  const size = numeric(page, '굵기')
  await expect(size.input).toHaveAttribute('type', 'number')
  await expect(size.input).toHaveAttribute('inputmode', 'numeric')
  await size.input.tap()
  await page.keyboard.type('26')
  await page.keyboard.press('Enter')
  await size.expectValue(26)
  await expect(size.input).not.toBeFocused()
  await size.plus.tap()
  await size.expectValue(27)
  await size.minus.tap()
  await size.expectValue(26)
  await size.range.press('ArrowRight')
  await size.expectValue(27)
  await size.input.fill('16.7')
  await size.input.press('Tab')
  await size.expectValue(17)
})

test('굵기 범위를 지키고 빈칸, 잘못된 입력과 Esc는 이전 값으로 돌린다', async ({ page }) => {
  await page.goto(url)
  const size = numeric(page, '굵기')
  await size.input.fill('-5')
  await size.input.press('Enter')
  await size.expectValue(1)
  await expect(size.minus).toBeDisabled()
  await size.input.fill('999')
  await size.input.blur()
  await size.expectValue(80)
  await expect(size.plus).toBeDisabled()
  await size.input.fill('')
  await size.input.press('Enter')
  await size.expectValue(80)
  await size.input.tap()
  await page.keyboard.type('-')
  await size.input.blur()
  await size.expectValue(80)
  await size.input.fill('44')
  await size.input.press('t')
  await expect(button(page, '펜')).toHaveAttribute('aria-pressed', 'true')
  await size.input.press('Escape')
  await size.expectValue(80)
  await page.keyboard.press('t')
  await numeric(page, '글자 크기').expectValue(42)
})

test('도구 전환 전에 입력을 적용하고 글자 크기와 각 도구의 굵기를 구분한다', async ({ page }) => {
  await page.goto(url)
  const size = numeric(page, '굵기')
  await size.input.fill('23')
  await button(page, '형광펜').tap()
  await size.expectValue(34)
  await size.input.fill('14')
  await button(page, '텍스트').tap()
  const text = numeric(page, '글자 크기')
  await text.expectValue(42)
  await text.input.fill('1')
  await text.input.press('Enter')
  await text.expectValue(8)
  await expect(text.minus).toBeDisabled()
  await text.input.fill('201')
  await text.input.press('Enter')
  await text.expectValue(200)
  await expect(text.plus).toBeDisabled()
  await button(page, '펜').tap()
  await size.expectValue(23)
  await button(page, '형광펜').tap()
  await size.expectValue(14)
})

test('레이어 불투명도 입력 중 실행 취소로 바뀐 값을 미완성 입력으로 덮어쓰지 않는다', async ({ page }) => {
  await page.goto(url)
  await page.locator('.art canvas').click()
  await button(page, '선택 · 이동').click()
  const opacity = numeric(page, '불투명도')
  await opacity.expectValue(100)
  await opacity.input.tap()
  await opacity.input.press('Backspace')
  await opacity.input.press('Escape')
  await opacity.expectValue(100)
  await opacity.input.fill('54')
  await opacity.plus.click()
  await opacity.expectValue(55)
  await opacity.input.fill('37')
  // 포커스를 유지한 채 다른 경로에서 레이어의 값을 바꾼다.
  await button(page, '실행 취소').evaluate((button: HTMLButtonElement) => button.click())
  await expect(opacity.input).toBeFocused()
  await opacity.expectValue(100)
  await opacity.input.blur()
  await opacity.expectValue(100)
  await button(page, '다시 실행').click()
  await opacity.expectValue(55)
})

test('입력 직후 캔버스를 처음 누른 획과 색 채우기에 새 설정이 적용된다', async ({ page }) => {
  await page.goto(url)
  await button(page, '파일 메뉴').click()
  await button(page, '빈 화면 만들기').click()
  const canvas = page.locator('.art canvas')
  // 흰 바탕의 초록 채널은 255이고 기본 펜 색상(#ff535e)은 83이다.
  const green = (offset: number) =>
    canvas.evaluate(
      (c: HTMLCanvasElement, dx) =>
        c.getContext('2d')!.getImageData(c.width / 2 + dx, c.height / 2, 1, 1).data[1],
      offset,
    )
  const size = numeric(page, '굵기')
  await size.input.fill('64')
  await canvas.tap()
  await size.expectValue(64)
  expect(await green(15)).toBeLessThan(150)
  await button(page, '색 채우기').click()
  const opacity = numeric(page, '불투명도')
  await opacity.input.fill('25')
  await canvas.click({ position: { x: 40, y: 40 } })
  await opacity.expectValue(25)
  expect(await green(200)).toBeCloseTo(212, -1)
})

test('좁은 패널에서 색상 허용 범위와 터치 버튼이 한 줄에 들어간다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url)
  await button(page, '속성 패널').tap()
  await button(page, '색 채우기').tap()
  const tolerance = numeric(page, '색상 허용 범위')
  await tolerance.input.fill('0')
  await tolerance.input.press('Enter')
  await tolerance.expectValue(0)
  await expect(tolerance.minus).toBeDisabled()
  await tolerance.input.fill('127')
  await tolerance.plus.tap()
  await tolerance.expectValue(128)
  await expect(tolerance.plus).toBeDisabled()
  for (const width of [390, 760]) {
    await page.setViewportSize({ width, height: 844 })
    const panel = (await page.locator('aside').boundingBox())!
    const title = (await page.getByText('색상 허용 범위', { exact: true }).boundingBox())!
    const minus = (await tolerance.minus.boundingBox())!
    const plus = (await tolerance.plus.boundingBox())!
    expect(title.x + title.width).toBeLessThan(minus.x)
    expect(title.y).toBeGreaterThanOrEqual(minus.y)
    expect(title.y + title.height).toBeLessThanOrEqual(minus.y + minus.height)
    expect(plus.x + plus.width).toBeLessThanOrEqual(panel.x + panel.width)
    expect(Math.min(minus.width, minus.height, plus.width, plus.height)).toBeGreaterThanOrEqual(36)
  }
})
