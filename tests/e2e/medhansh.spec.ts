import { test, expect, type Page } from '@playwright/test'
import { pickColor } from './pickColor.ts'

async function countInkPixels(page: Page): Promise<number> {
  return page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let ink = 0
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 0) ink++
    }
    return ink
  })
}

async function drawSun(page: Page): Promise<void> {
  const canvas = page.locator('canvas')
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  const cx = box!.x + box!.width / 2
  const cy = box!.y + box!.height / 2
  const radius = Math.min(box!.width, box!.height) * 0.18

  await page.mouse.move(cx + radius, cy)
  await page.mouse.down()
  for (let step = 1; step <= 24; step++) {
    const angle = (step / 24) * Math.PI * 2
    await page.mouse.move(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius)
  }
  await page.mouse.up()
  for (let ray = 0; ray < 8; ray++) {
    const angle = (ray / 8) * Math.PI * 2
    await page.mouse.move(cx + Math.cos(angle) * radius * 1.35, cy + Math.sin(angle) * radius * 1.35)
    await page.mouse.down()
    await page.mouse.move(cx + Math.cos(angle) * radius * 2.05, cy + Math.sin(angle) * radius * 2.05, { steps: 3 })
    await page.mouse.up()
  }
}

async function drawAcrossCenter(page: Page): Promise<void> {
  const canvas = page.locator('canvas')
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  const y = box!.y + box!.height / 2
  await page.mouse.move(box!.x + box!.width * 0.3, y)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width * 0.7, y, { steps: 12 })
  await page.mouse.up()
}

test('choosing a prompt opens a board with an AI guess action', async ({ page }) => {
  await page.goto('/preview/picker')
  await page.getByRole('button', { name: 'belt' }).click()
  await expect(page.getByRole('heading', { name: 'Draw belt' })).toBeVisible()
  await expect(page.getByTestId('model-status')).toContainText('Model: ready', { timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Ask AI to guess' })).toBeDisabled()
})

test('drawing tools preserve ink, erase transparently, and keep clear undoable', async ({ page }) => {
  await page.goto('/preview/board')
  const canvas = page.locator('canvas')
  await expect(canvas).toHaveAttribute('aria-label', 'Drawing area')
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
  await page.getByLabel('Brush size').fill('18')
  await pickColor(page, 'Dark red')
  await drawAcrossCenter(page)
  const inkAfterDraw = await countInkPixels(page)
  expect(inkAfterDraw).toBeGreaterThan(100)

  await pickColor(page, 'Dark blue')
  expect(await countInkPixels(page)).toBe(inkAfterDraw)
  await page.getByRole('button', { name: 'Eraser' }).click()
  await page.getByLabel('Brush size').fill('27')
  await drawAcrossCenter(page)
  expect(await countInkPixels(page)).toBeLessThan(inkAfterDraw * 0.05)

  await page.getByRole('button', { name: 'Undo' }).click()
  expect(await countInkPixels(page)).toBe(inkAfterDraw)
  await page.getByRole('button', { name: 'Clear' }).click()
  expect(await countInkPixels(page)).toBe(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  expect(await countInkPixels(page)).toBe(inkAfterDraw)

  for (const viewport of [
    { width: 320, height: 640 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport)
    await page.evaluate(() => window.scrollTo(0, 0))
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    )
    expect(overflow).toBe(false)
    await expect(canvas).toBeInViewport({ ratio: 0.95 })
    await expect(page.getByRole('button', { name: 'Clear' })).toBeInViewport()
    expect(await countInkPixels(page)).toBe(inkAfterDraw)
    const box = await canvas.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(viewport.width === 320 ? 280 : 140)
  }
})

test('AI drawing preview recognizes locally and supports undo, redo, and reversible clear', async ({ page }) => {
  await page.goto('/preview/board')
  await expect(page.getByTestId('model-status')).toContainText('Model: ready', { timeout: 30_000 })
  await expect(page.getByRole('heading', { name: 'Draw something for the AI to guess' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ask AI to guess' })).toBeDisabled()

  const canvas = page.locator('canvas')
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
  await drawSun(page)
  const fullDrawingInk = await countInkPixels(page)
  expect(fullDrawingInk).toBeGreaterThan(20)

  await page.getByRole('button', { name: 'Ask AI to guess' }).click()
  await expect(page.getByTestId('current-guess')).toHaveText('sun', { timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled()
  await page.getByRole('button', { name: 'Undo' }).click()
  const oneStrokeUndoneInk = await countInkPixels(page)
  expect(oneStrokeUndoneInk).toBeGreaterThan(20)
  expect(oneStrokeUndoneInk).toBeLessThan(fullDrawingInk)

  await page.getByRole('button', { name: 'Redo' }).click()
  expect(await countInkPixels(page)).toBe(fullDrawingInk)

  await page.getByRole('button', { name: 'Clear' }).click()
  expect(await countInkPixels(page)).toBe(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  expect(await countInkPixels(page)).toBeGreaterThan(20)
  await expect(canvas).toHaveAttribute('aria-label', 'Drawing area')
})

test('board preview displays the parent-controlled timer, guesses, scores, and players', async ({ page }) => {
  await page.goto('/src/gameplay/preview.html')
  await expect(page.getByRole('heading', { name: 'Draw bicycle' })).toBeVisible()
  await expect(page.getByTestId('round-number')).toHaveText('3')
  await expect(page.getByTestId('round-time')).toHaveText('00:15')
  await expect(page.getByTestId('player-score')).toHaveText('1,250 pts')
  await expect(page.getByTestId('player-progress')).toHaveText('1 / 3 recognized')

  await page.getByRole('button', { name: 'Simulate AI guess' }).click()
  await expect(page.getByTestId('current-guess')).toHaveText('bicycle')
  await expect(page.getByTestId('guess-confidence')).toContainText('84%')
  await page.getByRole('button', { name: 'Repeat same AI guess' }).click()
  await expect(page.getByTestId('guess-history').locator('li')).toHaveCount(1)
  await page.getByRole('button', { name: 'Simulate different AI guess' }).click()
  await expect(page.getByTestId('guess-history').locator('li')).toHaveCount(2)
  await page.getByRole('button', { name: 'Repeat same AI guess' }).click()
  await expect(page.getByTestId('guess-history').locator('li')).toHaveCount(2)
})

test('waiting and finished states lock tools, while a repeated-word new round resets the canvas', async ({ page }) => {
  await page.goto('/src/gameplay/preview.html')
  const canvas = page.locator('canvas')

  await page.getByRole('button', { name: 'Wait for players' }).click()
  await expect(page.getByTestId('round-state')).toHaveText('Waiting for players')
  await expect(canvas).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByRole('button', { name: 'Pencil' })).toBeDisabled()

  await page.getByRole('button', { name: 'Start drawing' }).click()
  await expect(page.getByTestId('round-state')).toHaveText('Drawing in progress')
  await drawDot(page)
  expect(await countInkPixels(page)).toBeGreaterThan(0)
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled()

  await page.getByRole('button', { name: 'Start next round' }).click()
  await expect(page.getByRole('heading', { name: 'Draw bicycle' })).toBeVisible()
  await expect(page.getByTestId('round-number')).toHaveText('4')
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
  expect(await countInkPixels(page)).toBe(0)

  await drawDot(page)
  expect(await countInkPixels(page)).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Finish round' }).click()
  await expect(page.getByTestId('round-state')).toHaveText('Round finished')
  await expect(canvas).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Clear' })).toBeDisabled()
  await page.keyboard.press('Control+z')
  expect(await countInkPixels(page)).toBeGreaterThan(0)
})

test('surface snapshot stays 512 square and drawing coordinates survive rotation', async ({ page }) => {
  await page.goto('/src/gameplay/preview.html')
  const canvas = page.locator('canvas')
  await drawDot(page)
  await page.getByRole('button', { name: 'Inspect snapshot' }).click()
  await expect(page.getByTestId('snapshot-info')).toContainText('512 × 512')
  await expect(page.getByTestId('snapshot-info')).toContainText('independent')

  const inkBeforeRotation = await countInkPixels(page)
  await page.setViewportSize({ width: 844, height: 390 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(canvas).toBeInViewport({ ratio: 0.95 })
  await expect(page.getByTestId('round-time')).toBeInViewport({ ratio: 0.95 })
  await expect(page.getByTestId('current-guess')).toBeInViewport({ ratio: 0.95 })
  await expect(page.getByRole('toolbar', { name: 'Drawing tools' })).toBeInViewport({ ratio: 0.95 })
  await expect(page.getByRole('button', { name: 'Clear' })).toBeInViewport({ ratio: 0.95 })
  expect(await countInkPixels(page)).toBe(inkBeforeRotation)

  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.click(box!.x + box!.width * 0.25, box!.y + box!.height * 0.25)
  expect(await countInkPixels(page)).toBeGreaterThan(inkBeforeRotation)
})

test('compact portrait keeps the timer, AI guess, drawing tools, canvas, and clear action visible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/src/gameplay/preview.html')
  await expect(page.getByTestId('round-time')).toBeInViewport({ ratio: 0.95 })
  await expect(page.getByTestId('current-guess')).toBeInViewport({ ratio: 0.95 })
  await expect(page.getByRole('toolbar', { name: 'Drawing tools' })).toBeInViewport({ ratio: 0.95 })
  await expect(page.locator('canvas')).toBeInViewport({ ratio: 0.95 })
  await expect(page.getByRole('button', { name: 'Clear' })).toBeInViewport({ ratio: 0.95 })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true)
})

async function drawDot(page: Page): Promise<void> {
  const canvas = page.locator('canvas')
  await canvas.scrollIntoViewIfNeeded()
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
}
