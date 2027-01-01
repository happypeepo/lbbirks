import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test'
import { pickColor } from './pickColor.ts'
import { typeName } from './typeName.ts'

const SHOTS = process.env.LIVE_GAME_SHOTS

type Player = { page: Page; word: () => string; solve: () => void }

/** Opens the game with its AI guesses held back, so that `solve` alone decides when a word is recognized. */
async function openPlayer(browser: Browser, info: TestInfo, name: string, path = '/play/'): Promise<Player> {
  const { baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent } = info.project.use
  const context = await browser.newContext({ baseURL, viewport, hasTouch, isMobile, deviceScaleFactor, userAgent })
  const page = await context.newPage()
  let word = { id: -1, label: '' }
  let startedAt = 0
  let solve = () => {}
  await page.routeWebSocket(/socket-io/, ws => {
    const server = ws.connectToServer()
    ws.onMessage(message => {
      const id = String(message).match(/^42(\d+)\["guess:submit"/)?.[1]
      if (id) ws.send(`43${id}[{"ok":false,"code":"STALE_TICK","message":"Held back by the test"}]`)
      else server.send(message)
    })
    server.onMessage(message => {
      const [, event] = String(message).match(/^42(\["(?:player:private|room:state)".*)$/) ?? []
      const state = event ? JSON.parse(event)[1] : {}
      word = state.selectedWord ?? word
      startedAt = state.roundStartAt ?? startedAt
      ws.send(message)
    })
    solve = () => {
      const tick = Math.floor((Date.now() - startedAt) / 500) + 1
      server.send(`42${JSON.stringify(['guess:submit', { round: 1, tick, categoryId: word.id, confidence: 1 }])}`)
    }
  })
  await page.goto(path)
  await expect(async () => {
    await typeName(page, name)
    await expect(page.getByLabel('Player name')).toHaveValue(name, { timeout: 500 })
  }).toPass()
  return { page, word: () => word.label, solve: () => solve() }
}

async function startMatch(browser: Browser, info: TestInfo, names: string[], mode: string): Promise<Player[]> {
  const host = await openPlayer(browser, info, names[0])
  await host.page.getByRole('button', { name: 'Create room' }).click()
  const code = (await host.page.getByTestId('room-code').textContent())!
  const players = [host]
  for (const name of names.slice(1)) {
    const guest = await openPlayer(browser, info, name, `/play/?room=${code}`)
    await guest.page.getByRole('button', { name: 'Join room' }).click()
    await expect(guest.page.getByTestId('room-code')).toBeVisible()
    players.push(guest)
  }
  await host.page.getByRole('combobox', { name: 'Mode', exact: true }).selectOption(mode)
  await host.page.getByRole('button', { name: 'Start game' }).click({ timeout: 20_000 })
  for (const { page } of players) await page.getByTestId('word-offer').first().click()
  for (const { page } of players) await expect(page.getByTestId('target')).toBeVisible({ timeout: 10_000 })
  return players
}

/** Drags across the board at a height given as a share of it. `hold` keeps the pointer down. */
async function drawLine(page: Page, height: number, hold = false) {
  const box = (await page.getByLabel('Drawing area').boundingBox())!
  const y = box.y + box.height * height
  await page.mouse.move(box.x + box.width * 0.2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.8, y, { steps: 8 })
  if (!hold) await page.mouse.up()
}

/** Which of these heights have ink in the middle of the watched drawing. */
function inkAt(page: Page, player: string, heights: number[]) {
  return page.getByRole('img', { name: `${player}’s drawing` }).evaluate((canvas: HTMLCanvasElement, at) => {
    const context = canvas.getContext('2d')!
    return at.filter(h => context.getImageData(256, Math.round(h * 512), 1, 1).data[3] > 200)
  }, heights)
}

test('a player who is done watches the others draw, undo and clear, live', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const long = 'Samantha Montgomery Jr'
  const [ari, sam, kim] = await startMatch(browser, info, ['Ari', long, 'Kim'], 'classic')
  const sees = (player: Player, whom: string, heights: number[]) =>
    expect.poll(() => inkAt(player.page, whom, [0.3, 0.5, 0.7])).toEqual(heights)
  const undo = sam.page.getByRole('button', { name: 'Undo' })

  await drawLine(sam.page, 0.3)
  ari.solve()
  await expect(ari.page.getByText(`Watching ${long}`)).toBeVisible()
  await expect(ari.page.getByTestId('target')).toContainText('The AI got it! +')
  await expect(ari.page.getByLabel('Drawing area'), 'the own board steps aside').toBeHidden()
  await sees(ari, long, [0.3])
  await drawLine(sam.page, 0.5, true)
  await sees(ari, long, [0.3, 0.5])
  await sam.page.mouse.up()
  // Whole visible words only: "ear" is a word to draw, and is also part of the hidden Clear button.
  await expect(ari.page.locator('main')).not.toContainText(new RegExp(`\\b${sam.word()}\\b`, 'i'), { useInnerText: true })

  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 720]]) {
    await ari.page.setViewportSize({ width, height })
    const wide = await ari.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(wide, `no sideways scroll at ${width}`).toBeLessThanOrEqual(0)
    const board = ari.page.getByRole('img', { name: `${long}’s drawing` })
    await expect(board).toBeInViewport({ ratio: 1 })
    await expect(ari.page.getByRole('button', { name: long })).toBeInViewport({ ratio: 1 })
    const box = (await board.boundingBox())!
    expect(Math.abs(box.width - box.height), 'the drawing is not stretched').toBeLessThan(1)
    if (SHOTS) await ari.page.screenshot({ path: `${SHOTS}/${info.project.name}-watch-${width}.png` })
  }

  await undo.click()
  await sees(ari, long, [0.3])
  await sam.page.getByRole('button', { name: 'Eraser' }).click()
  await sam.page.getByLabel('Brush size').fill('27')
  await drawLine(sam.page, 0.3)
  await sees(ari, long, [])
  await sam.page.getByRole('button', { name: 'Pencil' }).click()
  await drawLine(sam.page, 0.7)
  await sees(ari, long, [0.7])

  // Switching, by keyboard.
  await drawLine(kim.page, 0.5)
  const kimButton = ari.page.getByRole('button', { name: 'Kim' })
  await kimButton.focus()
  await ari.page.keyboard.press('Enter')
  await expect(kimButton).toHaveAttribute('aria-pressed', 'true')
  await sees(ari, 'Kim', [0.5])

  // Kim finishes: Ari moves on, and both see what Samantha drew before they looked.
  kim.solve()
  await sees(ari, long, [0.7])
  await sees(kim, long, [0.7])
  await sam.page.getByRole('button', { name: 'Clear' }).click()
  await sees(ari, long, [])

  // A lost connection leaves nobody to watch, without ending the round.
  await sam.page.context().close()
  await expect(ari.page.getByText('Nobody else is drawing')).toBeVisible()
  if (SHOTS) await ari.page.screenshot({ path: `${SHOTS}/${info.project.name}-watch-nobody.png` })
  for (const { page } of [ari, kim]) await page.context().close()
})

test('a spectator sees the artist’s colors, thickness, fills, erasing and undo, pixel for pixel', async ({ browser }, info) => {
  test.setTimeout(60_000)
  const [ari, sam] = await startMatch(browser, info, ['Ari', 'Sam'], 'classic')
  ari.solve()
  const watched = ari.page.getByRole('img', { name: 'Sam’s drawing' })
  await expect(watched).toBeVisible()
  const own = sam.page.getByLabel('Drawing area')
  const box = (await own.boundingBox())!
  const at = (x: number, y: number) => [box.x + x * box.width, box.y + y * box.height] as const
  const pixels = (canvas: HTMLCanvasElement) => [...canvas.getContext('2d')!.getImageData(0, 0, 512, 512).data].join()
  /** What both of them see at the middle of the ring, inside its right half, and outside it. */
  const sees = async (middle: number[], right: number[], outside: number[]) => {
    await expect.poll(() => watched.evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('2d')!
      return [[256, 256], [330, 300], [20, 20]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data])
    })).toEqual([middle, right, outside])
    expect(await watched.evaluate(pixels) === await own.evaluate(pixels), 'both boards are the same').toBe(true)
  }
  const none = [0, 0, 0, 0]
  const blue = [0, 178, 255, 255]

  // A thin ring that only just closes, which is what a fill could leak out of.
  await sam.page.getByLabel('Brush size').fill('4')
  await pickColor(sam.page, 'Yellow')
  await sam.page.mouse.move(...at(0.8, 0.5))
  await sam.page.mouse.down()
  for (let i = 1; i <= 40; i++) {
    const angle = (i / 40) * Math.PI * 2
    await sam.page.mouse.move(...at(0.5 + Math.cos(angle) * 0.3, 0.5 + Math.sin(angle) * 0.3))
  }
  await sam.page.mouse.up()
  await sam.page.getByRole('button', { name: 'Fill' }).click()
  await pickColor(sam.page, 'Sky blue')
  await sam.page.mouse.click(...at(0.5, 0.5))
  await sees(blue, blue, none)

  await sam.page.getByRole('button', { name: 'Eraser' }).click()
  await sam.page.getByLabel('Brush size').fill('40')
  await sam.page.mouse.move(...at(0.4, 0.5))
  await sam.page.mouse.down()
  await sam.page.mouse.move(...at(0.6, 0.5), { steps: 4 })
  await sam.page.mouse.up()
  await sees(none, blue, none)
  if (SHOTS) {
    await sam.page.screenshot({ path: `${SHOTS}/${info.project.name}-tools-artist.png` })
    await ari.page.screenshot({ path: `${SHOTS}/${info.project.name}-tools-spectator.png` })
  }

  await sam.page.getByRole('button', { name: 'Undo' }).click()
  await sees(blue, blue, none)
  await sam.page.getByRole('button', { name: 'Undo' }).click()
  await sees(none, none, none)
  await sam.page.getByRole('button', { name: 'Redo' }).click()
  await sees(blue, blue, none)
  for (const { page } of [ari, sam]) await page.context().close()
})

test('Time Attack players keep their own board and are never watched', async ({ browser }, info) => {
  const host = await openPlayer(browser, info, 'Ari')
  await host.page.getByRole('button', { name: 'Create room' }).click()
  const code = (await host.page.getByTestId('room-code').textContent())!
  const guest = await openPlayer(browser, info, 'Sam', `/play/?room=${code}`)
  await guest.page.getByRole('button', { name: 'Join room' }).click()
  await host.page.getByRole('combobox', { name: 'Mode', exact: true }).selectOption('time_attack')
  await host.page.getByRole('button', { name: 'Start game' }).click({ timeout: 20_000 })
  await expect(host.page.getByTestId('target')).toBeVisible({ timeout: 10_000 })
  host.solve()
  await expect(host.page.getByText('1 solved')).toBeVisible()
  await expect(host.page.getByLabel('Drawing area')).toBeVisible()
  await expect(host.page.getByText('Watching')).toHaveCount(0)
  for (const { page } of [host, guest]) await page.context().close()
})
