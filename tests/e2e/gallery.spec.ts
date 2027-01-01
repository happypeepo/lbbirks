import { test, expect, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test'
import { categories } from '../../packages/shared/game.ts'
import { typeName } from './typeName.ts'

const SHOTS = process.env.LIVE_GAME_SHOTS

/** The word IDs each page sent to the server as its AI's guess. */
const guessesSent = new WeakMap<Page, number[]>()

/**
 * With `shapes`, the page is dealt these easy words in turn: real sketches of random words are not
 * repeatable. Only the word IDs on the wire change; the server and the page run as they are.
 */
async function openPlayer(browser: Browser, info: TestInfo, path: string, shapes: string[] = []): Promise<Page> {
  const { baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = info.project.use
  const context = await browser.newContext({ baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })
  const page = await context.newPage()
  const sent: number[] = []
  guessesSent.set(page, sent)
  page.on('websocket', ws => ws.on('framesent', ({ payload }) => {
    const id = /"guess:submit".*"categoryId":(\d+)/.exec(String(payload))?.[1]
    if (id) sent.push(Number(id))
  }))
  if (shapes.length) {
    const dealt: string[] = []
    const shapeIds = shapes.map(shape => String(categories.indexOf(shape)))
    await page.routeWebSocket(/socket-io/, ws => {
      const server = ws.connectToServer()
      server.onMessage(message => ws.send(String(message).replace(/("(?:selectedWord|nextWord)":\{"id":)(\d+)/g, (_, key, id) => {
        if (!dealt.includes(id)) dealt.push(id)
        return key + (shapeIds[dealt.indexOf(id)] ?? id)
      })))
      ws.onMessage(message => server.send(/"(guess|drawing):submit"/.test(String(message))
        ? String(message).replace(/"categoryId":(\d+)/, (_, id) => `"categoryId":${dealt[shapeIds.indexOf(id)] ?? id}`)
        : message))
    })
  }
  await page.goto(path)
  return page
}

async function startMatch(browser: Browser, info: TestInfo, mode: string, shapes?: string[]) {
  const host = await openPlayer(browser, info, '/play/', shapes)
  await enterName(host, 'Ari', 'Create room')
  const code = (await host.getByTestId('room-code').textContent())!
  const guest = await openPlayer(browser, info, `/play/?room=${code}`)
  await enterName(guest, 'Sam', 'Join room')
  await host.getByRole('combobox', { name: 'Mode', exact: true }).selectOption(mode)
  if (mode !== 'time_attack') await host.getByLabel('Rounds').selectOption('1')
  await host.getByLabel('Seconds').selectOption(mode === 'time_attack' ? '30' : '15')
  await host.getByRole('button', { name: 'Start game' }).click({ timeout: 20_000 })
  return { host, guest }
}

async function enterName(page: Page, name: string, button: string) {
  await typeName(page, name)
  await page.getByRole('button', { name: button }).click()
  await expect(page.getByTestId('room-code')).toBeVisible()
}

/** Drags through these points, given as fractions of the board. */
async function draw(page: Page, points: [number, number][]) {
  const box = (await page.locator('canvas').boundingBox())!
  const at = ([x, y]: [number, number]) => [box.x + x * box.width, box.y + y * box.height] as const
  await page.mouse.move(...at(points[0]))
  await page.mouse.down()
  for (const point of points.slice(1)) await page.mouse.move(...at(point), { steps: 4 })
  await page.mouse.up()
}

/** Whether there is ink at these fractions of the drawing. */
const inkAt = (sketch: Locator, points: [number, number][]) =>
  sketch.locator('canvas').evaluate((canvas: HTMLCanvasElement, spots) => {
    const context = canvas.getContext('2d')!
    return spots.map(([x, y]) => context.getImageData(x * 512, y * 512, 1, 1).data[3] > 0)
  }, points)

async function check(page: Page, info: TestInfo, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(wide, `${name} has no sideways scroll`).toBeLessThanOrEqual(0)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-${name}.png` })
}

test('both players see each other’s drawing after the round, even after a refresh', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const { host, guest } = await startMatch(browser, info, 'classic')
  const words: string[] = []
  for (const page of [host, guest]) {
    words.push((await page.getByTestId('word-offer').first().textContent())!)
    await page.getByTestId('word-offer').first().click()
  }
  for (const page of [host, guest]) await expect(page.getByTestId('target')).toBeVisible({ timeout: 10_000 })
  await draw(host, [[0.2, 0.25], [0.8, 0.25]])
  await draw(guest, [[0.3, 0.2], [0.3, 0.8]])
  await expect(host.getByRole('list', { name: 'Drawings' })).toHaveCount(0)

  // The AI is sure of something, and only the player's own word may reach the server.
  await expect(host.getByTestId('ai-chat-entry').filter({ hasText: 'Is it' }).first()).toBeVisible({ timeout: 12_000 })
  expect(guessesSent.get(host)!.filter(id => categories[id] !== words[0])).toEqual([])

  const spots: [number, number][] = [[0.6, 0.25], [0.3, 0.6], [0.6, 0.6]]
  const expectBoth = async (page: Page) => {
    const frames = page.getByRole('list', { name: 'Drawings' }).getByRole('listitem')
    await expect(frames).toHaveCount(2)
    for (const [artist, word, ink] of [
      ['Ari', words[0], [true, false, false]],
      ['Sam', words[1], [false, true, false]],
    ] as const) {
      const frame = frames.filter({ hasText: artist })
      await expect(frame).toContainText(word)
      await frame.scrollIntoViewIfNeeded()
      await expect.poll(() => inkAt(frame, spots)).toEqual(ink)
    }
  }
  for (const page of [host, guest]) {
    await expect(page.getByRole('region', { name: 'Round results' })).toBeVisible({ timeout: 25_000 })
  }
  await check(host, info, '9-gallery-round')
  await Promise.all([host, guest].map(expectBoth))

  await expect(host.getByTestId('leaderboard')).toBeVisible({ timeout: 10_000 })
  await expectBoth(host)
  await guest.reload()
  await expect(guest.getByTestId('leaderboard')).toBeVisible({ timeout: 10_000 })
  await expectBoth(guest)
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 720]]) {
    await guest.setViewportSize({ width, height })
    await guest.evaluate(() => scrollTo(0, 0))
    await check(guest, info, `9-gallery-final-${width}`)
  }

  await host.getByRole('button', { name: 'Play again' }).click()
  await expect(guest.getByTestId('room-code')).toBeVisible()
  await host.context().close()
  await guest.context().close()
})

test('Time Attack shows the solved drawings as they were before the word changed', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const { host, guest } = await startMatch(browser, info, 'time_attack', ['circle', 'square'])
  const target = host.getByTestId('target')
  await expect(target).toBeVisible({ timeout: 10_000 })
  const solved: string[] = []
  const circle = Array.from({ length: 25 }, (_, i): [number, number] => [
    0.35 + Math.cos((i / 12) * Math.PI) * 0.3,
    0.5 + Math.sin((i / 12) * Math.PI) * 0.3,
  ])
  for (const shape of [circle, [[0.35, 0.2], [0.95, 0.2], [0.95, 0.8], [0.35, 0.8], [0.35, 0.2]] as [number, number][]]) {
    const word = (await target.textContent())!.replace('Draw ', '')
    expect(categories).toContain(word)
    await draw(host, shape)
    await expect(target).not.toHaveText(`Draw ${word}`, { timeout: 12_000 })
    solved.push(word)
  }
  // Neither this unfinished drawing nor Sam's may show up.
  await draw(guest, [[0.1, 0.1], [0.15, 0.1]])

  for (const page of [host, guest]) {
    await expect(page.getByTestId('leaderboard')).toBeVisible({ timeout: 35_000 })
    const frames = page.getByRole('list', { name: 'Drawings' }).getByRole('listitem')
    await expect(frames).toHaveCount(2)
    await expect(frames.filter({ hasText: 'Ari' })).toHaveCount(2)
    for (const [i, word] of solved.entries()) {
      const frame = frames.filter({ has: page.getByText(word, { exact: true }) })
      await frame.scrollIntoViewIfNeeded()
      await expect.poll(() => inkAt(frame, [[0.65, 0.5], [0.95, 0.5]])).toEqual([i === 0, i === 1])
    }
  }
  await check(guest, info, '9-gallery-time-attack')
  await host.context().close()
  await guest.context().close()
})
