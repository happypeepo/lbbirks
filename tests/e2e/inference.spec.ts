import { test, expect } from '@playwright/test'

const SCREENSHOT_PATH = process.env.INFERENCE_SCREENSHOT_PATH

test('inference playground loads DoodleNet locally, classifies a live drawing, and resets cleanly', async ({
  page,
}, info) => {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', err => pageErrors.push(err.message))

  await page.goto('/preview/inference')

  // Wait for real DoodleNet model + backend warmup to reach ready
  const status = page.getByTestId('model-status')
  await expect(status).toHaveAttribute('data-status', 'ready', { timeout: 30_000 })

  // Verify initial telemetry renders cleanly
  await expect(page.getByTestId('metric-backend')).toHaveText(/wasm|webgl|cpu/)
  await expect(page.getByTestId('metric-load')).toContainText('ms')
  await expect(page.getByTestId('metric-threshold')).toHaveText('70%')

  // Check zero horizontal overflow on current viewport (including Pixel 5 & iPhone 13)
  const noOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  )
  expect(noOverflow).toBe(true)

  // Draw a recognizable sun (circle + 8 rays) on the canvas
  const canvas = page.locator('canvas')
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  const cx = box!.x + box!.width / 2
  const cy = box!.y + box!.height / 2
  const r = Math.min(box!.width, box!.height) * 0.18

  // Draw circle
  await page.mouse.move(cx + r, cy)
  await page.mouse.down()
  for (let i = 1; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2
    await page.mouse.move(cx + Math.cos(a) * r, cy + Math.sin(a) * r)
  }
  await page.mouse.up()

  // Draw 8 rays
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    await page.mouse.move(cx + Math.cos(a) * r * 1.35, cy + Math.sin(a) * r * 1.35)
    await page.mouse.down()
    await page.mouse.move(cx + Math.cos(a) * r * 2.05, cy + Math.sin(a) * r * 2.05, { steps: 3 })
    await page.mouse.up()
  }

  // Wait for live Top-5 predictions, qualifying "sun" guess, and latency metric
  const top5Items = page.getByTestId('top5-item')
  await expect(top5Items).toHaveCount(5, { timeout: 10_000 })
  await expect(page.getByTestId('current-guess')).toHaveText('sun', { timeout: 10_000 })
  await expect(page.getByTestId('metric-latency')).toContainText('ms')
  await expect(page.getByTestId('metric-tick')).not.toHaveText(/^0 \//)

  // Optional screenshot capture when INFERENCE_SCREENSHOT_PATH is set
  if (SCREENSHOT_PATH && info.project.name === 'desktop') {
    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true })
  }

  // Verify tensor count stays flat across multiple subsequent ticks (no tensor leaks)
  const tensorCountBefore = Number(await page.getByTestId('metric-tensors').textContent())
  expect(tensorCountBefore).toBeGreaterThan(0)
  // Trigger another stroke so inference actually executes again
  await page.mouse.move(cx + r * 0.3, cy - r * 0.2)
  await page.mouse.down()
  await page.mouse.move(cx + r * 0.35, cy - r * 0.2, { steps: 2 })
  await page.mouse.up()
  await page.waitForTimeout(1200)
  const tensorCountAfter = Number(await page.getByTestId('metric-tensors').textContent())
  expect(tensorCountAfter).toBe(tensorCountBefore)

  // Clear resets canvas and predictions
  await page.getByRole('button', { name: 'Clear' }).click()
  await expect(page.getByTestId('current-guess')).toHaveText('—')
  await expect(page.getByTestId('top5-item')).toHaveCount(0)

  // Restart resets tick and keeps model ready
  await page.getByRole('button', { name: 'Restart' }).click()
  await expect(status).toHaveAttribute('data-status', 'ready')

  expect(consoleErrors).toEqual([])
  expect(pageErrors).toEqual([])
})
