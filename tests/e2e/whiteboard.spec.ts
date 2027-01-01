import { test, expect, type Page } from '@playwright/test'
import { pickColor } from './pickColor.ts'
import { typeName } from './typeName.ts'

const SHOTS = process.env.LIVE_GAME_SHOTS
const pressed = (page: Page, name: string) =>
  expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')

/** The board's color at a spot given as fractions of it. */
const colorAt = (page: Page, x: number, y: number) =>
  page.locator('canvas').evaluate((canvas: HTMLCanvasElement, [x, y]) =>
    [...canvas.getContext('2d')!.getImageData(x * 512, y * 512, 1, 1).data], [x, y])

async function ring(page: Page, release = true) {
  const canvas = page.locator('canvas')
  await canvas.scrollIntoViewIfNeeded()
  const box = (await canvas.boundingBox())!
  const at = (angle: number) =>
    [box.x + (0.5 + Math.cos(angle) * 0.3) * box.width, box.y + (0.5 + Math.sin(angle) * 0.3) * box.height] as const
  await page.mouse.move(...at(0))
  await page.mouse.down()
  for (let i = 1; i <= 30; i++) await page.mouse.move(...at((i / 30) * Math.PI * 2))
  if (release) await page.mouse.up()
}

async function clickBoard(page: Page, x: number, y: number) {
  const canvas = page.locator('canvas')
  await canvas.scrollIntoViewIfNeeded()
  const box = (await canvas.boundingBox())!
  await page.mouse.click(box.x + x * box.width, box.y + y * box.height)
}

test('the AI sees a yellow, filled drawing exactly as it sees the plain black one', async ({ page }) => {
  await page.goto('/src/gameplay/preview.html')
  const inspect = async () => {
    await page.getByRole('button', { name: 'Inspect snapshot' }).evaluate((button: HTMLButtonElement) => button.click())
    return page.getByTestId('snapshot-info').textContent()
  }
  await ring(page, false)
  expect(Number(/(\d+) ink/.exec((await inspect())!)![1]), 'the line being drawn counts').toBeGreaterThan(1_000)
  await page.mouse.up()
  const black = await inspect()
  await page.getByRole('button', { name: 'Clear' }).click()
  await pickColor(page, 'Yellow')
  await ring(page)
  await page.getByRole('button', { name: 'Fill' }).click()
  await pickColor(page, 'Purple')
  await clickBoard(page, 0.5, 0.5)
  await clickBoard(page, 0.05, 0.05)
  expect(await colorAt(page, 0.5, 0.5)).toEqual([163, 0, 186, 255])
  expect(await inspect()).toBe(black)

  // The same again, down to the numbers the model reads.
  const inputs = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const { inkContext, lineArt, paintStrokes } = await load('/src/canvas/paint.ts')
    const { preprocessImageData } = await load('/src/ai/preprocess.ts')
    const line = (color: string, points: number[][], tool = 'pen', width = 10) =>
      ({ tool, color, width, points: points.map(([x, y]) => ({ x, y })) })
    const house = (color: string) => [
      line(color, [[100, 400], [100, 200], [250, 80], [400, 200], [400, 400], [100, 400]]),
      line(color, [[220, 400], [220, 300], [280, 300], [280, 400]]),
    ]
    return [
      house('#000000'),
      [...house('#ffe400'), line('#ef130b', [[250, 250]], 'fill'), line('#00b2ff', [[10, 10]], 'fill')],
      [...house('#ffe400'), line('#000000', [[10, 480], [500, 480]]),
        line('#ffffff', [[10, 480], [500, 480]], 'pen', 20)],
    ].map(strokes => {
      const context = inkContext(Object.assign(document.createElement('canvas'), { width: 512, height: 512 }))
      paintStrokes(context, lineArt(strokes as never))
      return preprocessImageData(context.getImageData(0, 0, 512, 512))!.fingerprint
    })
  })
  expect(inputs[1]).toBe(inputs[0])
  expect(inputs[2], 'white ink hides a line from the AI too').toBe(inputs[0])
})

test('shortcuts pick tools, and stay out of the way while typing, with modifiers or on a locked board', async ({ page }) => {
  await page.goto('/src/gameplay/preview.html')
  await pressed(page, 'Pencil')
  for (const [key, name] of [['f', 'Fill'], ['e', 'Eraser'], ['Shift+B', 'Eraser'], ['b', 'Pencil'], ['f', 'Fill']]) {
    await page.keyboard.press(key)
    await pressed(page, name)
  }
  await page.keyboard.press('Alt+b')
  await pressed(page, 'Fill')

  // Right after using the slider or the palette, which are inputs as well, they still work.
  await page.getByLabel('Brush size').focus()
  await page.keyboard.press('b')
  await pressed(page, 'Pencil')
  await clickBoard(page, 0.5, 0.5)
  expect((await colorAt(page, 0.5, 0.5))[3]).toBe(255)
  await page.keyboard.press('Control+c')
  await page.evaluate(() => {
    const field = document.body.appendChild(document.createElement('input'))
    field.focus()
  })
  await page.keyboard.type('cue')
  expect((await colorAt(page, 0.5, 0.5))[3], 'copying and typing leave the ink alone').toBe(255)
  await pressed(page, 'Pencil')
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press('u')
  expect((await colorAt(page, 0.5, 0.5))[3]).toBe(0)
  await page.keyboard.press('Control+y')
  expect((await colorAt(page, 0.5, 0.5))[3]).toBe(255)

  await page.getByRole('button', { name: 'Finish round' }).click()
  for (const key of ['c', 'u', 'e']) await page.keyboard.press(key)
  await pressed(page, 'Pencil')
  expect((await colorAt(page, 0.5, 0.5))[3]).toBe(255)
  await page.getByRole('button', { name: 'Start drawing' }).click()
  await page.keyboard.press('c')
  expect((await colorAt(page, 0.5, 0.5))[3]).toBe(0)
})

test('the slider sets the thickness by drag and keyboard, without drawing, scrolling or losing focus', async ({ page }) => {
  await page.goto('/preview/board')
  const slider = page.getByLabel('Brush size')
  const preview = page.getByTestId('brush-preview')
  await expect(slider).toHaveAttribute('min', '4')
  await expect(slider).toHaveAttribute('max', '40')
  await slider.scrollIntoViewIfNeeded()
  const scrolled = await page.evaluate(() => scrollY)
  const box = (await slider.boundingBox())!
  const board = (await page.locator('canvas').boundingBox())!
  await page.mouse.move(box.x + 4, box.y + box.height / 2)
  await page.mouse.down()
  // Wander over the board on the way, as a thumb does.
  await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2, { steps: 5 })
  await page.mouse.move(box.x + box.width + 30, board.y + board.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(slider).toHaveValue('40')
  await expect(preview).toHaveCSS('width', '40px')
  expect(await page.evaluate(() => scrollY)).toBe(scrolled)
  await expect(page.getByRole('button', { name: 'Undo' }), 'nothing was drawn').toBeDisabled()
  await slider.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(slider).toHaveValue('39')
  await expect(slider).toBeFocused()

  await pickColor(page, 'Green')
  await expect(preview).toHaveCSS('background-color', 'rgb(0, 204, 0)')
  await clickBoard(page, 0.5, 0.5)
  expect(await colorAt(page, 0.5, 0.5 + 17 / 512), '39 wide').toEqual([0, 204, 0, 255])
  expect((await colorAt(page, 0.5, 0.5 + 22 / 512))[3]).toBe(0)
  await page.getByRole('button', { name: 'Eraser' }).click()
  await clickBoard(page, 0.5, 0.5)
  expect((await colorAt(page, 0.5, 0.5 + 15 / 512))[3], 'the eraser is as wide').toBe(0)
  await pickColor(page, 'Green')
  await pressed(page, 'Pencil')
})

test('all 26 colors have a name, and arrow keys walk through them', async ({ page }) => {
  await page.goto('/preview/board')
  const opener = page.getByRole('button', { name: 'Color: Black' })
  await expect(page.getByRole('toolbar', { name: 'Drawing tools' })).toBeVisible()
  const phone = await opener.isVisible()
  if (phone) await opener.press('Enter')
  const swatches = page.getByRole('radiogroup', { name: 'Color' }).getByRole('radio')
  await expect(swatches).toHaveCount(26)
  const names = await swatches.evaluateAll(all => all.map(swatch => swatch.getAttribute('aria-label')))
  expect(new Set(names).size).toBe(26)
  const black = page.getByRole('radio', { name: 'Black', exact: true })
  await expect(black).toBeChecked()
  await black.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: 'Dark gray' })).toBeChecked()
  await expect(page.getByRole('radio', { name: 'Dark gray' })).toBeFocused()
  if (phone) {
    for (const size of await swatches.evaluateAll(all => all.map(swatch => swatch.getBoundingClientRect().width))) {
      expect(size, 'big enough for a finger').toBeGreaterThanOrEqual(36)
    }
    await page.keyboard.press('Escape')
    await expect(swatches.first()).toBeHidden()
    await expect(page.getByRole('button', { name: 'Color: Dark gray' })).toBeFocused()
  }
})

test('the saved practice sketch keeps its colors and fills, and the tools fit every screen', async ({ page }, info) => {
  await page.goto('/play/')
  await typeName(page, 'Pickle')
  await page.getByRole('button', { name: 'Play!', exact: true }).click()
  await page.getByTestId('word-offer').first().click()
  await pickColor(page, 'Orange')
  await ring(page)
  await page.keyboard.press('f')
  await pickColor(page, 'Mint')
  await clickBoard(page, 0.5, 0.5)
  // Filling mint with mint is nothing to undo.
  await clickBoard(page, 0.5, 0.5)
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [667, 375], [1280, 720]]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => scrollTo(0, 0))
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(wide, `no sideways scroll at ${width}`).toBeLessThanOrEqual(0)
    await expect(page.getByRole('toolbar', { name: 'Drawing tools' })).toBeInViewport({ ratio: 1 })
    await expect(page.locator('canvas')).toBeInViewport({ ratio: 1 })
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-tools-${width}.png` })
    const opener = page.getByRole('button', { name: /^Color:/ })
    if (await opener.isVisible()) {
      await opener.click()
      await expect(page.getByRole('radiogroup', { name: 'Color' })).toBeInViewport({ ratio: 1 })
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-palette-${width}.png` })
      await page.keyboard.press('Escape')
    }
  }
  await page.keyboard.press('u')
  expect((await colorAt(page, 0.5, 0.5))[3]).toBe(0)
  await page.keyboard.press('Control+y')
  await page.getByRole('button', { name: 'Finish sketch' }).click()
  const saved = await page.getByAltText('Your sketch').evaluate(async (image: HTMLImageElement) => {
    await image.decode()
    const context = Object.assign(document.createElement('canvas'), { width: 512, height: 512 }).getContext('2d')!
    context.drawImage(image, 0, 0)
    return [[256, 256], [410, 256], [5, 5]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data])
  })
  expect(saved).toEqual([[0, 255, 145, 255], [255, 113, 0, 255], [255, 255, 255, 255]])
})
