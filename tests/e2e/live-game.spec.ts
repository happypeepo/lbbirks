import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test'
import { typeName } from './typeName.ts'

const SHOTS = process.env.LIVE_GAME_SHOTS

// Two model loads and nine viewport changes can exceed the default 30s on mobile WebKit.
test.setTimeout(60_000)

async function openPlayer(browser: Browser, info: TestInfo, path = '/play/'): Promise<Page> {
  const { baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = info.project.use
  const context = await browser.newContext({ baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })
  const page = await context.newPage()
  await page.goto(path)
  return page
}

async function shot(page: Page, info: TestInfo, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(wide, `${name} has no sideways scroll`).toBeLessThanOrEqual(0)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-${name}.png` })
}

async function createRoom(page: Page, name: string): Promise<string> {
  await typeName(page, name)
  await page.getByRole('button', { name: 'Create room' }).click()
  const code = (await page.getByTestId('room-code').textContent())!
  expect(code).toMatch(/^[A-Z2-9]{6}$/)
  return code
}

async function joinInvite(page: Page, name: string) {
  const code = await page.getByLabel('Room code').inputValue()
  await typeName(page, name)
  await page.getByRole('button', { name: 'Join room', exact: true }).click()
  const lobby = page.getByTestId('room-code')
  await expect(lobby).toBeVisible({ timeout: 10_000 })
  await expect(lobby).toHaveText(code)
}

test('friends play a full One Stroke match from an invite link, through a refresh, to a rematch', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const host = await openPlayer(browser, info)
  await shot(host, info, '1-home')
  await host.getByRole('button', { name: 'Create room' }).click()
  await expect(host.getByRole('alert')).toHaveText('Enter your name first')
  const code = await createRoom(host, 'Ari')
  await expect(host.getByRole('button', { name: 'Start game' })).toBeDisabled()

  const guest = await openPlayer(browser, info, `/play/?room=${code.toLowerCase()}`)
  await expect(guest.getByLabel('Room code')).toHaveValue(code)
  await joinInvite(guest, 'Samantha the Magnificent')

  await host.getByRole('combobox', {name: 'Mode', exact: true}).selectOption('one_stroke')
  await host.getByLabel('Rounds').selectOption('1')
  await host.getByLabel('Seconds').selectOption('15')
  await expect(guest.getByTestId('lobby-mode')).toHaveText('One Stroke · 1 round · 15s')
  await shot(host, info, '2-lobby')
  await host.getByRole('button', { name: 'Start game' }).click({ timeout: 20_000 })

  await expect(host.getByTestId('word-offer')).toHaveCount(3)
  const offers = await host.getByTestId('word-offer').allTextContents()
  await shot(host, info, '3-choose')
  await host.getByTestId('word-offer').first().click()
  await expect(host.getByRole('heading', { name: 'Locked in!' })).toBeVisible()
  await guest.getByTestId('word-offer').first().click()

  const target = host.getByTestId('target')
  await expect(target).toBeVisible({ timeout: 10_000 })
  await expect(target).toHaveText(`Draw ${offers[0]}`)
  await expect(host.getByRole('button', { name: 'Undo' }), 'one stroke cannot be taken back').toHaveCount(0)
  await expect(host.getByRole('button', { name: 'Fill' }), 'a fill would be a second stroke').toHaveCount(0)
  await host.keyboard.press('f')
  await expect(host.getByRole('button', { name: 'Pencil' })).toHaveAttribute('aria-pressed', 'true')
  const canvas = host.locator('canvas')
  const before = await canvas.boundingBox()
  await canvas.click({ position: { x: before!.width / 2, y: before!.height / 2 } })
  await expect(host.getByTestId('board-lock')).toContainText(/Stroke used|The AI got it/)
  await expect(host.getByTestId('ai-chat-entry').first()).toBeVisible()
  expect(await canvas.boundingBox(), 'guesses never move the board').toEqual(before)
  await shot(host, info, '4-draw')

  await guest.reload()
  await expect(guest.getByTestId('target')).toBeVisible({ timeout: 10_000 })

  await expect(host.getByRole('region', { name: 'Round results' })).toBeVisible({ timeout: 25_000 })
  await shot(host, info, '5-round')
  await expect(host.getByTestId('leaderboard').getByRole('listitem')).toHaveCount(2, { timeout: 10_000 })
  await shot(host, info, '6-final')
  await host.getByRole('button', { name: 'Play again' }).click()
  await expect(guest.getByTestId('room-code')).toHaveText(code)

  await host.context().close()
  await guest.context().close()
})

test('Battle Royale crowns the last player when the rival leaves, and a bad code is explained', async ({ browser }, info) => {
  const host = await openPlayer(browser, info)
  const code = await createRoom(host, 'Ari')
  await host.getByRole('combobox', {name: 'Mode', exact: true}).selectOption('battle_royale')

  const rival = await openPlayer(browser, info)
  await rival.getByRole('button', { name: 'Join room with a code' }).click()
  await typeName(rival, 'Sam')
  await rival.getByLabel('Room code').fill('ZZZZZZ')
  await rival.getByRole('button', { name: 'Join room' }).click()
  await expect(rival.getByRole('alert')).toContainText('does not exist')
  await rival.getByRole('button', { name: 'Create a room instead' }).click()
  await expect(rival.getByRole('alert')).toHaveCount(0)
  await rival.getByRole('button', { name: 'Join room with a code' }).click()
  await rival.getByLabel('Room code').fill(code)
  await rival.getByRole('button', { name: 'Join room' }).click()
  await expect(rival.getByRole('alert')).toHaveCount(0)

  await expect(rival, 'a used invite must not outrank the seat on refresh').toHaveURL(/\/play\/$/)
  await host.getByRole('button', { name: 'Start game' }).click({ timeout: 20_000 })
  await expect(rival.getByTestId('word-offer')).toHaveCount(3)
  rival.once('dialog', dialog => void dialog.accept())
  await rival.getByRole('button', { name: 'Leave room' }).click()
  await expect(rival.getByRole('button', { name: 'Create room' })).toBeVisible()
  await expect(host.getByRole('heading', { name: 'Ari wins!' })).toBeVisible()

  await host.context().close()
  await rival.context().close()
})

test('home and drawing fit small phones in both orientations', async ({ browser }, info) => {
  const host = await openPlayer(browser, info)
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [667, 375]]) {
    await host.setViewportSize({ width, height })
    await expect(host.getByRole('button', { name: 'Join room with a code' })).toBeInViewport({ ratio: 1 })
    await shot(host, info, `7-home-${width}`)
  }
  const code = await createRoom(host, 'Ari')
  const guest = await openPlayer(browser, info, `/play/?room=${code}`)
  await joinInvite(guest, 'Sam')
  await host.getByRole('combobox', {name: 'Mode', exact: true}).selectOption('time_attack')
  await host.getByRole('button', { name: 'Start game' }).click({ timeout: 20_000 })
  await expect(host.getByTestId('target')).toBeVisible({ timeout: 10_000 })
  for (const [width, height] of [[320, 568], [393, 727], [390, 844], [844, 390], [667, 375]]) {
    await host.setViewportSize({ width, height })
    for (const visible of [host.locator('canvas'), host.getByRole('button', { name: 'Clear' }), host.getByRole('button', { name: 'Skip word' })]) {
      await expect(visible).toBeInViewport({ ratio: 1 })
    }
    // The whole chat box, not the feed inside it: WebKit rounds the box's clip edge and reports the feed as 99.9% visible.
    if (height > 568) await expect(host.locator('.aichat-root')).toBeInViewport({ ratio: 1 })
    const panel = (await host.getByRole('region', { name: 'Drawing round' }).boundingBox())!
    const skip = (await host.getByRole('button', { name: 'Skip word' }).boundingBox())!
    expect(panel.x + panel.width - skip.x - skip.width, 'controls stay inside the panel').toBeGreaterThan(8)
    await shot(host, info, `8-draw-${width}`)
  }
  await host.context().close()
  await guest.context().close()
})
