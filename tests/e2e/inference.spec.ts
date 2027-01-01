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

  // Verify live AI guess chat window is visible and fits within viewport
  const chat = page.getByTestId('ai-guess-chat')
  await expect(chat).toBeVisible()
  await expect(page.getByTestId('ai-chat-empty')).toBeVisible()

  // Check zero horizontal overflow on current viewport (including Pixel 5 & iPhone 13)
  const noOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  )
  expect(noOverflow).toBe(true)

  const canvas = page.locator('canvas')
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  const chatBox = await chat.boundingBox()
  const viewport = page.viewportSize()
  expect(box).not.toBeNull()
  expect(chatBox).not.toBeNull()
  expect(viewport).not.toBeNull()
  expect(chatBox!.x).toBeGreaterThanOrEqual(0)
  expect(chatBox!.x + chatBox!.width).toBeLessThanOrEqual(viewport!.width + 1)

  // On desktop, AI guess chat sits side-by-side to the right of the whiteboard
  if (info.project.name === 'desktop') {
    expect(chatBox!.x).toBeGreaterThanOrEqual(box!.x + box!.width - 2)
  }

  // Draw a recognizable sun (circle + 8 rays) on the canvas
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

  // Verify live 500ms AI guess chat receives qualifying "sun" entries and keeps ticking every ~500ms
  const sunGuessEntries = chat.locator('[data-testid="ai-chat-entry"][data-kind="guess"]', {
    hasText: /sun/i,
  })
  await expect(sunGuessEntries.first()).toBeVisible({ timeout: 10_000 })
  const countBefore = await chat.getByTestId('ai-chat-entry').count()
  await page.waitForTimeout(1150)
  const countAfter = await chat.getByTestId('ai-chat-entry').count()
  expect(countAfter).toBeGreaterThan(countBefore)

  // Verify zero horizontal overflow even after chat populates
  const noOverflowAfter = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  )
  expect(noOverflowAfter).toBe(true)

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

  // Clear resets canvas and predictions and appends system message to chat
  await page.getByRole('button', { name: 'Clear' }).click()
  await expect(page.getByTestId('current-guess')).toHaveText('—')
  await expect(page.getByTestId('top5-item')).toHaveCount(0)
  await expect(
    chat.locator('[data-testid="ai-chat-entry"][data-kind="system"]', { hasText: 'Canvas cleared' }),
  ).toBeVisible()

  // Restart resets tick, clears chat log, and keeps model ready
  await page.getByRole('button', { name: 'Restart' }).click()
  await expect(status).toHaveAttribute('data-status', 'ready')
  await expect(chat.getByTestId('ai-chat-entry')).toHaveCount(0)
  await expect(page.getByTestId('ai-chat-empty')).toBeVisible()

  expect(consoleErrors).toEqual([])
  expect(pageErrors).toEqual([])
})
