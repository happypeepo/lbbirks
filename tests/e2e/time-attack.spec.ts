import { test, expect } from '@playwright/test'

test('Time Attack deals a word without selection, and skipping swaps it and clears the ink', async ({ browser }, info) => {
  const { baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = info.project.use
  const options = { baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent }
  const host = await (await browser.newContext(options)).newPage()
  const guest = await (await browser.newContext(options)).newPage()
  const ink = () =>
    host.locator('canvas').evaluate((canvas: HTMLCanvasElement) =>
      canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some(v => v > 0))

  try {
    for (const page of [host, guest]) {
      await page.goto('/preview/play')
      await expect(page.getByTestId('model-status')).toContainText('Model: ready', { timeout: 30_000 })
    }
    await host.getByLabel('Player name').fill('Ari')
    await host.getByLabel('Game mode').selectOption('time_attack')
    await host.getByRole('button', { name: 'Create room' }).click()
    const code = (await host.getByTestId('room-code').textContent())!.trim()
    await guest.getByLabel('Player name').fill('Sam')
    await guest.getByLabel('Room code').fill(code)
    await guest.getByRole('button', { name: 'Join room' }).click()
    await host.getByRole('button', { name: 'Start match' }).click({ timeout: 15_000 })

    const target = host.getByTestId('secret-target')
    await expect(target).toBeVisible({ timeout: 10_000 })
    const first = (await target.textContent())!
    expect(first).not.toBe(await guest.getByTestId('secret-target').textContent())

    await host.locator('canvas').click({ position: { x: 60, y: 60 } })
    expect(await ink()).toBe(true)
    await host.getByTestId('skip-word-btn').click()
    await expect(target).not.toHaveText(first)
    await expect.poll(ink).toBe(false)
    await expect(host.getByRole('button', { name: 'Undo' }), 'the last word’s ink cannot come back').toBeDisabled()
    await host.keyboard.press('ControlOrMeta+z')
    expect(await ink()).toBe(false)

    const second = (await target.textContent())!
    await host.getByTestId('skip-word-btn').click()
    await expect(host.getByTestId('error-banner')).toContainText('before skipping again')
    await expect(target).toHaveText(second)
  } finally {
    await host.context().close()
    await guest.context().close()
  }
})
