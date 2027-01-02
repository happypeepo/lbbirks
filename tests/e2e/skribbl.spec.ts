import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test'
import { typeName } from './typeName.ts'

const SHOTS = process.env.LIVE_GAME_SHOTS

async function open(browser: Browser, info: TestInfo, name: string, path = '/play/') {
  const { baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = info.project.use
  const context = await browser.newContext({ baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })
  const page = await context.newPage()
  await page.goto(path)
  await typeName(page, name)
  return page
}

async function drawLine(page: Page) {
  const box = (await page.locator('.board canvas').boundingBox())!
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
}

const ink = (page: Page) => page.getByRole('img', { name: /’s drawing$/ }).evaluate((c: HTMLCanvasElement) => {
  const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height)
  let painted = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] > 100) painted++
  return painted
})

/** No sideways scrolling, and this part is on screen and wide enough to use. */
async function expectFits(page: Page, control: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  const { width, height } = page.viewportSize()!
  const box = (await page.getByTestId(control).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  expect(box.width).toBeGreaterThan(130)
  expect(box.y + box.height).toBeLessThanOrEqual(height)
}

test('two people play Skribbl: one draws live, the other guesses in chat, then they swap', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-${name}.png` })
  }
  const host = await open(browser, info, 'Ari')
  await host.route(/\/models?\//, route => route.abort()) // No AI: this mode has to work without it.
  await host.getByRole('button', { name: 'Create room' }).click()
  const code = await host.getByTestId('room-code').textContent()
  const guest = await open(browser, info, 'Sam', `/play/?room=${code}`)
  await guest.getByRole('button', { name: 'Join room', exact: true }).click()
  await expect(guest.getByTestId('room-code')).toBeVisible()

  await host.getByRole('combobox', { name: /^Mode/ }).selectOption('skribbl')
  await expect(host.getByLabel('Rounds')).toHaveValue('3')
  await host.getByLabel('Rounds').selectOption('1')
  await expect(guest.getByTestId('lobby-mode')).toHaveText('Skribbl · 1 round · 60s')
  await expect(host.getByText('Loading')).toHaveCount(0)
  await shot(host, '1-lobby')
  await host.getByRole('button', { name: 'Start game' }).click()

  for (const [turn, [artist, guesser, name]] of ([[host, guest, 'Ari'], [guest, host, 'Sam']] as const).entries()) {
    await expect(guesser.getByRole('heading', { name: `${name} is choosing` })).toBeVisible({ timeout: 15_000 })
    await expect(guesser.getByTestId('word-offer')).toHaveCount(0)
    if (!turn) await shot(guesser, '2-choosing')
    await artist.getByTestId('word-offer').first().click()
    await expect(artist.getByText(`Round 1 of 1 · Turn ${turn + 1} of 2`)).toBeVisible()
    await expect(artist.getByTestId('target')).toBeVisible({ timeout: 10_000 })
    const word = (await artist.getByTestId('target').textContent())!.replace('Draw ', '')

    await drawLine(artist)
    await expect.poll(() => ink(guesser)).toBeGreaterThan(500)
    await expect(guesser.getByTestId('skribbl-word-blanks')).toHaveAccessibleName(/^Word hint: \d+ letters?/)
    expect(await guesser.locator('main').innerText()).not.toContain(word)

    const input = guesser.getByLabel('Type your guess')
    await input.fill('qqqqqq')
    await input.press('Enter')
    await expect(artist.getByTestId('skribbl-chat-entry').filter({ hasText: 'qqqqqq' }).last()).toContainText(name === 'Ari' ? 'Sam' : 'Ari')
    await expect(input).toBeFocused()
    await expectFits(guesser, 'skribbl-chat-input')
    await expectFits(artist, 'skribbl-drawer-note')
    if (!turn) {
      await shot(artist, '3-drawer')
      await shot(guesser, '4-guesser')
      const usual = guesser.viewportSize()!
      for (const [width, height] of [[320, 568], [844, 390]]) {
        await guesser.setViewportSize({ width, height })
        await expectFits(guesser, 'skribbl-chat-input')
        await shot(guesser, `4-guesser-${width}`)
      }
      await guesser.setViewportSize(usual)
    }
    await guesser.waitForTimeout(300) // The server takes a few messages a second from one player.
    await input.fill(word.toUpperCase())
    await guesser.getByTestId('skribbl-chat-send').click()

    for (const page of [artist, guesser]) {
      await expect(page.getByRole('heading', { name: `The word was ${word}!` })).toBeVisible()
      await expect(page.getByRole('list', { name: 'Drawings' }).getByRole('listitem')).toHaveCount(1)
      await expect(page.getByText(turn ? 'Final results next!' : 'Next up: Sam draws')).toBeVisible()
    }
    if (!turn) await shot(guesser, '5-turn-results')
  }

  for (const page of [host, guest]) {
    await expect(page.getByTestId('leaderboard').getByRole('listitem')).toHaveCount(2, { timeout: 15_000 })
    await expect(page.getByRole('list', { name: 'Drawings' }).getByRole('listitem')).toHaveCount(2)
  }
  await shot(host, '6-final')
  for (const page of [host, guest]) await page.context().close()
})
