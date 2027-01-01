import { test, expect, type Page } from '@playwright/test'

async function countInkPixels(page: Page): Promise<number> {
  return page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let ink = 0
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) ink++
    }
    return ink
  })
}

async function drawSketch(page: Page, isTouch: boolean): Promise<void> {
  const canvas = page.locator('canvas')
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  const cx = box!.x + box!.width / 2
  const cy = box!.y + box!.height / 2
  const r = Math.min(box!.width, box!.height) * 0.25

  if (isTouch) {
    // Draw a circle via pointer events on touch devices (plus a tap for WebKit dot parity).
    await canvas.tap({ position: { x: box!.width * 0.5, y: box!.height * 0.5 } })
    await canvas.evaluate((el: HTMLCanvasElement) => {
      const rect = el.getBoundingClientRect()
      const cxLocal = rect.left + rect.width / 2
      const cyLocal = rect.top + rect.height / 2
      const radius = Math.min(rect.width, rect.height) * 0.26
      const fire = (type: string, x: number, y: number) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 1,
            isPrimary: true,
            button: 0,
            buttons: type === 'pointerup' ? 0 : 1,
            clientX: x,
            clientY: y,
            pointerType: 'touch',
          })
        )
      fire('pointerdown', cxLocal + radius, cyLocal)
      for (let step = 1; step <= 24; step++) {
        const angle = (step / 24) * Math.PI * 2
        fire('pointermove', cxLocal + Math.cos(angle) * radius, cyLocal + Math.sin(angle) * radius)
      }
      fire('pointerup', cxLocal + radius, cyLocal)
    })
  } else {
    await page.mouse.move(cx + r, cy)
    await page.mouse.down()
    for (let step = 1; step <= 24; step++) {
      const angle = (step / 24) * Math.PI * 2
      await page.mouse.move(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r)
    }
    await page.mouse.up()
  }
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1)
}

test('two-player Classic match lifecycle, word privacy, live local inference, rotation ink preservation, and rematch', async ({
  browser,
}, info) => {
  test.setTimeout(90_000)
  const isTouch = info.project.name !== 'desktop'
  const contextOptions = {
    baseURL: info.project.use.baseURL,
    viewport: info.project.use.viewport,
    hasTouch: info.project.use.hasTouch,
    isMobile: info.project.use.isMobile,
    deviceScaleFactor: info.project.use.deviceScaleFactor,
    userAgent: info.project.use.userAgent,
  }

  const ctxA = await browser.newContext(contextOptions)
  const ctxB = await browser.newContext(contextOptions)
  const pageA = await ctxA.newPage()
  const pageB = await ctxB.newPage()

  const errors: string[] = []
  for (const [label, page] of [
    ['A', pageA],
    ['B', pageB],
  ] as const) {
    page.on('pageerror', err => errors.push(`[${label} pageerror] ${err.message}`))
    page.on('console', msg => {
      if (msg.type() === 'error') errors.push(`[${label} console.error] ${msg.text()}`)
    })
  }

  try {
    await Promise.all([pageA.goto('/preview/play'), pageB.goto('/preview/play')])

    // Wait for real local DoodleNet model to finish loading in both browser contexts
    await Promise.all([
      expect(pageA.getByTestId('model-status')).toContainText('Model: ready', { timeout: 30_000 }),
      expect(pageB.getByTestId('model-status')).toContainText('Model: ready', { timeout: 30_000 }),
    ])

    // Player A creates a fast 1-round 15s match
    await pageA.getByLabel('Player name').fill('Ari')
    await pageA.getByLabel('Round duration seconds').fill('15')
    await pageA.getByLabel('Round count').fill('1')
    await pageA.getByRole('button', { name: 'Create room' }).click()

    const roomCode = (await pageA.getByTestId('room-code').textContent())?.trim() ?? ''
    expect(roomCode).toMatch(/^[A-Z2-9]{6}$/)

    // Player B joins by room code
    await pageB.getByLabel('Player name').fill('Sam')
    await pageB.getByLabel('Room code').fill(roomCode)
    await pageB.getByRole('button', { name: 'Join room' }).click()
    await expect(pageB.getByTestId('room-code')).toHaveText(roomCode)
    await expect(pageA.getByTestId('lobby-summary')).toContainText('Players (2 / 32)')

    // Wait until both players report modelReady and Start match becomes enabled
    const startButton = pageA.getByRole('button', { name: 'Start match' })
    await expect(startButton).toBeEnabled({ timeout: 15_000 })
    await startButton.click()

    // Word selection privacy check: 3 distinct offers per player, zero cross-player leakage
    await Promise.all([
      expect(pageA.getByTestId('word-offer')).toHaveCount(3, { timeout: 10_000 }),
      expect(pageB.getByTestId('word-offer')).toHaveCount(3, { timeout: 10_000 }),
    ])
    const offersA = (await pageA.getByTestId('word-offer').allTextContents()).map(s => s.trim())
    const offersB = (await pageB.getByTestId('word-offer').allTextContents()).map(s => s.trim())
    expect(new Set(offersA).size).toBe(3)
    expect(new Set(offersB).size).toBe(3)
    for (const word of offersB) {
      expect(offersA).not.toContain(word)
    }
    for (const word of offersA) {
      expect(offersB).not.toContain(word)
    }

    // Both players choose their first offered word
    await pageA.getByTestId('word-offer').first().click()
    await pageB.getByTestId('word-offer').first().click()

    // Synchronized COUNTDOWN -> DRAWING
    await Promise.all([
      expect(pageA.getByTestId('secret-target')).toContainText(offersA[0], { timeout: 10_000 }),
      expect(pageB.getByTestId('secret-target')).toContainText(offersB[0], { timeout: 10_000 }),
    ])

    await expect(pageA.getByTestId('drawing-solved-summary')).toContainText('Solved: 0 / 2')
    await expect(pageA.getByTestId('ai-guess-chat')).toBeVisible()
    await expect(pageB.getByTestId('ai-guess-chat')).toBeVisible()
    await assertNoHorizontalOverflow(pageA)
    await assertNoHorizontalOverflow(pageB)

    // Draw real strokes in both contexts and verify live local DoodleNet inference + 500ms AI guess chat
    await drawSketch(pageA, isTouch)
    await drawSketch(pageB, isTouch)

    const inkA = await countInkPixels(pageA)
    const inkB = await countInkPixels(pageB)
    expect(inkA).toBeGreaterThan(20)
    expect(inkB).toBeGreaterThan(20)

    await expect(pageA.getByTestId('top5-list').locator('li')).toHaveCount(5, { timeout: 10_000 })
    await expect(pageA.getByTestId('live-latency')).toContainText('ms')
    await expect(pageB.getByTestId('top5-list').locator('li')).toHaveCount(5, { timeout: 10_000 })
    await expect(pageA.getByTestId('ai-chat-entry').first()).toBeVisible({ timeout: 5_000 })
    await expect(pageB.getByTestId('ai-chat-entry').first()).toBeVisible({ timeout: 5_000 })

    // Optional screenshot capture when requested locally (never hardcodes host paths in CI)
    if (info.project.name === 'desktop' && process.env.CLASSIC_MATCH_SCREENSHOT) {
      await pageA.screenshot({
        path: process.env.CLASSIC_MATCH_SCREENSHOT,
        fullPage: true,
      })
    }

    // Verify portrait -> landscape rotation preserves canvas ink pixels and layout without overflow
    if (isTouch) {
      await pageB.setViewportSize({ width: 844, height: 390 })
      const inkAfterRotate = await countInkPixels(pageB)
      expect(inkAfterRotate).toBe(inkB)
      await assertNoHorizontalOverflow(pageB)
    }

    // Wait for round completion -> ROUND_RESULTS (reveals both words) -> GAME_RESULTS
    await Promise.all([
      expect(pageA.getByTestId('round-results')).toBeVisible({ timeout: 25_000 }),
      expect(pageB.getByTestId('round-results')).toBeVisible({ timeout: 25_000 }),
    ])
    await expect(pageA.getByTestId('round-results')).toContainText(offersA[0])
    await expect(pageA.getByTestId('round-results')).toContainText(offersB[0])

    await Promise.all([
      expect(pageA.getByTestId('game-results')).toBeVisible({ timeout: 12_000 }),
      expect(pageB.getByTestId('game-results')).toBeVisible({ timeout: 12_000 }),
    ])
    await expect(pageA.getByTestId('leaderboard-list').locator('li')).toHaveCount(2)

    // Host triggers rematch -> both contexts cleanly return to LOBBY
    await pageA.getByRole('button', { name: 'Rematch' }).click()
    await Promise.all([
      expect(pageA.getByTestId('room-code')).toHaveText(roomCode, { timeout: 10_000 }),
      expect(pageB.getByTestId('room-code')).toHaveText(roomCode, { timeout: 10_000 }),
    ])

    // Switch mode in lobby to One Stroke, start, verify single-stroke lock & Clear unlock!
    await pageA.getByLabel('Lobby game mode').selectOption('one_stroke')
    await expect(pageB.getByTestId('lobby-mode-pill')).toContainText('One Stroke', { timeout: 5_000 })
    await expect(startButton).toBeEnabled({ timeout: 10_000 })
    await startButton.click()

    await Promise.all([
      expect(pageA.getByTestId('word-offer')).toHaveCount(3, { timeout: 10_000 }),
      expect(pageB.getByTestId('word-offer')).toHaveCount(3, { timeout: 10_000 }),
    ])
    await pageA.getByTestId('word-offer').first().click()
    await pageB.getByTestId('word-offer').first().click()
    await expect(pageA.getByTestId('secret-target')).toBeVisible({ timeout: 10_000 })

    // Right-clicks and extra fingers draw nothing, so they must not use up the stroke.
    for (const extra of [{ button: 2, isPrimary: true }, { button: 0, isPrimary: false }]) {
      for (const type of ['pointerdown', 'pointerup']) {
        await pageA.locator('canvas').dispatchEvent(type, { bubbles: true, pointerId: 9, ...extra })
      }
    }
    await expect(pageA.getByTestId('one-stroke-locked')).toBeHidden()

    // Single pointer stroke locks the whiteboard immediately; Clear unlocks it cleanly
    const oneStrokeCanvas = pageA.locator('canvas')
    const osBox = await oneStrokeCanvas.boundingBox()
    expect(osBox).not.toBeNull()
    if (isTouch) {
      await oneStrokeCanvas.tap({ position: { x: osBox!.width * 0.3, y: osBox!.height * 0.3 } })
    } else {
      await pageA.mouse.move(osBox!.x + osBox!.width * 0.3, osBox!.y + osBox!.height * 0.3)
      await pageA.mouse.down()
      await pageA.mouse.move(osBox!.x + osBox!.width * 0.35, osBox!.y + osBox!.height * 0.35)
      await pageA.mouse.up()
    }
    await expect(pageA.getByTestId('one-stroke-locked')).toBeVisible({ timeout: 5_000 })
    await pageA.getByRole('button', { name: 'Clear' }).click()
    await expect(pageA.getByTestId('one-stroke-locked')).toBeHidden({ timeout: 5_000 })
    await assertNoHorizontalOverflow(pageA)

    expect(errors).toEqual([])
  } finally {
    await ctxA.close()
    await ctxB.close()
  }
})
