import { test, expect, type Page } from '@playwright/test'

const preview = '/src/pages/preview.html'

async function noSideScroll(page: Page) {
  const [scroll, client] = await page.evaluate(() =>
    [document.documentElement.scrollWidth, document.documentElement.clientWidth])
  expect(scroll).toBeLessThanOrEqual(client)
}

async function createRoom(page: Page, name = 'Mrudula') {
  await page.goto(preview)
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: 'Create room' }).click()
  await expect(page.getByRole('heading', { name: 'INK4' })).toBeVisible()
}

async function startAsHost(page: Page) {
  await createRoom(page)
  await page.getByRole('button', { name: 'Everyone else ready' }).click()
  await page.getByRole('button', { name: 'I’m ready' }).click()
  await page.getByRole('button', { name: 'Start game' }).click()
  await expect(page.getByRole('heading', { name: 'Pick a word' })).toBeVisible()
}

async function playRound(page: Page, word = 'belt') {
  await page.getByRole('button', { name: word, exact: true }).click()
  await expect(page.getByRole('heading', { name: `Your word: ${word}` })).toBeVisible()
  await page.getByRole('button', { name: 'Finish sample round' }).click()
  await expect(page.getByRole('heading', { name: 'Round results' })).toBeVisible()
}

test('home is marked as an offline preview and rejects empty input', async ({ page }) => {
  await page.goto(preview)
  await expect(page.getByText('Offline preview', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Create room' }).click()
  await expect(page.getByText('Enter a name so others know who you are.')).toBeVisible()
  await expect(page.getByLabel('Your name')).toBeFocused()
  await expect(page.getByLabel('Your name')).toHaveAttribute('aria-invalid', 'true')

  await page.getByLabel('Your name').fill('   ')
  await page.getByRole('button', { name: 'Join room' }).click()
  await expect(page.getByText('Enter a name so others know who you are.')).toBeVisible()
  await expect(page.getByText('Enter the room code your host shared.')).toBeVisible()

  await page.getByLabel('Your name').fill('Mrudula')
  await page.getByLabel('Room code').fill('ab')
  await page.getByRole('button', { name: 'Join room' }).click()
  await expect(page.getByText(/4–8 letters or numbers/)).toBeVisible()
  await expect(page.getByLabel('Room code')).toBeFocused()
  await expect(page.getByText(/Server requests/)).toHaveCount(0)
})

test('unknown code shows a server error, then recovers and joins as guest', async ({ page }) => {
  await page.goto(preview)
  await page.getByLabel('Your name').fill('  Mrudula ')
  await page.getByLabel('Room code').fill('zz99')
  await expect(page.getByLabel('Room code')).toHaveValue('ZZ99')
  await page.getByRole('button', { name: 'Join room' }).click()
  await expect(page.getByRole('alert')).toContainText('Room ZZ99 doesn’t exist')

  await page.getByLabel('Room code').fill(' ink4 ')
  await page.getByRole('button', { name: 'Join room' }).click()
  await expect(page.getByRole('heading', { name: 'INK4' })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'Mrudula (you)' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start game' })).toHaveCount(0)
  await expect(page.getByText('Waiting for the host to start the game.')).toBeVisible()
})

test('double tapping Create room sends one request', async ({ page }) => {
  await page.goto(preview)
  await page.getByLabel('Your name').fill('Mrudula')
  await page.getByRole('button', { name: 'Create room' }).dblclick()
  await expect(page.getByRole('heading', { name: 'INK4' })).toBeVisible()
  await expect(page.getByText('Server requests: 1')).toBeVisible()
})

test('keyboard only: type a name and press Enter to create', async ({ page, browserName }) => {
  await page.goto(preview)
  await page.getByLabel('Your name').focus()
  await page.keyboard.type('Keys')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'INK4' })).toBeVisible()
  await page.getByRole('button', { name: 'Copy code' }).focus()
  // Safari only tabs between text fields by default; Option+Tab reaches buttons.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(page.getByRole('button', { name: 'I’m ready' })).toBeFocused()
})

test('host Start explains why it is disabled until everyone is ready', async ({ page }) => {
  await createRoom(page)
  const start = page.getByRole('button', { name: 'Start game' })
  await expect(start).toBeDisabled()
  await expect(page.getByText('Sam is still loading.')).toBeVisible()
  await page.getByRole('button', { name: 'Everyone else ready' }).click()
  await expect(page.getByText('Mrudula is not ready yet.')).toBeVisible()
  await page.getByRole('button', { name: 'I’m ready' }).click()
  await expect(start).toBeEnabled()
  await expect(page.getByText('Everyone is ready!')).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'Open' })).toHaveCount(5)

  await page.getByRole('button', { name: 'View as guest' }).click()
  await expect(start).toHaveCount(0)
  await page.getByRole('button', { name: 'Host starts game' }).click()
  await expect(page.getByRole('heading', { name: 'Pick a word' })).toBeVisible()
})

test('copy failure shows a selectable manual fallback', async ({ page }) => {
  await createRoom(page)
  await page.getByRole('button', { name: 'Copy works' }).click()
  await page.getByRole('button', { name: 'Copy code' }).click()
  const manual = page.getByLabel(/Couldn’t copy automatically/)
  await expect(manual).toHaveValue('INK4')
  await expect(manual).toBeFocused()
})

test('leaving the lobby returns to a clean home', async ({ page }) => {
  await createRoom(page)
  await page.getByRole('button', { name: 'Leave room' }).click()
  await expect(page.getByLabel('Your name')).toHaveValue('')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the first choice locks the picker and double taps do nothing more', async ({ page }) => {
  await startAsHost(page)
  await expect(page.getByRole('button', { name: /^(flashlight|belt|mushroom)$/ })).toHaveCount(3)
  await page.getByRole('button', { name: 'mushroom' }).dblclick()
  await expect(page.getByText('You picked mushroom. Waiting for the others…')).toBeVisible()
  await expect(page.getByRole('button', { name: 'belt' })).toBeDisabled()
  await page.getByRole('button', { name: 'belt' }).click({ force: true })
  await expect(page.getByRole('heading', { name: 'Your word: mushroom' })).toBeVisible()
})

test('at zero the picker disables and waits for the server choice', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-01-01T10:00:00Z') })
  await page.goto(preview)
  await page.clock.pauseAt(new Date('2027-01-01T10:00:05Z'))
  await page.getByLabel('Your name').fill('Slow')
  await page.getByRole('button', { name: 'Create room' }).click()
  await page.clock.runFor(500)
  await page.getByRole('button', { name: 'Everyone else ready' }).click()
  await page.getByRole('button', { name: 'I’m ready' }).click()
  await page.getByRole('button', { name: 'Start game' }).click()
  await expect(page.getByRole('timer')).toHaveText('10 s left')
  await page.clock.runFor(9_000)
  await expect(page.getByRole('timer')).toHaveText('1 s left')
  await expect(page.getByRole('button', { name: 'belt' })).toBeEnabled()
  await page.clock.runFor(1_000)
  await expect(page.getByRole('timer')).toHaveText('0 s left')
  await expect(page.getByText('Time’s up! A word is being picked for you…')).toBeVisible()
  for (const word of ['flashlight', 'belt', 'mushroom']) {
    await expect(page.getByRole('button', { name: word })).toBeDisabled()
  }
  await page.clock.runFor(1_000)
  await expect(page.getByText('Your word is locked in. Waiting for the others…')).toBeVisible()
  await page.clock.runFor(1_200)
  await expect(page.getByRole('heading', { name: 'Your word: flashlight' })).toBeVisible()
})

test('round results show points, ties and zero scores', async ({ page }) => {
  await startAsHost(page)
  await playRound(page)
  const rows = page.getByRole('list', { name: 'Scores after this round' }).getByRole('listitem')
  await expect(rows).toHaveText([/#1Mrudula \(you\).*\+420420/, /#2Ari.*\+300300/, /#3Sam.*Missed\+00/])

  await page.getByRole('button', { name: 'Next round' }).click()
  await page.getByRole('combobox').selectOption('tie')
  await playRound(page, 'flashlight')
  await expect(rows).toHaveText([/#1Mrudula.*\+360780/, /#2Ari.*\+360660/, /#3Sam.*\+00/])

  await page.getByRole('button', { name: 'Next round' }).click()
  await page.getByRole('combobox').selectOption('zero')
  await playRound(page)
  await expect(rows.filter({ hasText: 'Missed' })).toHaveCount(3)
  await page.getByRole('button', { name: 'See final results' }).click()
  await expect(page.getByRole('heading', { name: 'Mrudula wins!' })).toBeVisible()
})

test('tied finals share first place, rematch resets and leave is clean', async ({ page }) => {
  await startAsHost(page)
  await page.getByRole('button', { name: 'belt' }).click()
  await page.getByRole('combobox').selectOption('tie')
  await page.getByRole('button', { name: 'Finish sample round' }).click()
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Next round' }).click()
    await playRound(page)
  }
  await page.getByRole('button', { name: 'See final results' }).click()
  await expect(page.getByRole('heading', { name: 'Ari & Mrudula tie for first!' })).toBeVisible()
  const final = page.getByRole('list', { name: 'Final scores' }).getByRole('listitem')
  await expect(final).toHaveText([/#1Ari1080/, /#1Mrudula \(you\)1080/, /#3Sam0/])

  await page.getByRole('button', { name: 'Rematch' }).click()
  await expect(page.getByRole('heading', { name: 'INK4' })).toBeVisible()
  await page.getByRole('button', { name: 'I’m ready' }).click()
  await page.getByRole('button', { name: 'Start game' }).click()
  await expect(page.getByText('Room INK4 · 3 players')).toBeVisible()
  await playRound(page)
  await expect(page.getByText('Round 1 of 3')).toBeVisible()
  await page.getByRole('button', { name: 'Leave game' }).click()
  await expect(page.getByLabel('Your name')).toHaveValue('')
})

test('nobody scoring is announced without inventing a winner', async ({ page }) => {
  await startAsHost(page)
  await page.getByRole('button', { name: 'belt' }).click()
  await page.getByRole('combobox').selectOption('zero')
  await page.getByRole('button', { name: 'Finish sample round' }).click()
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Next round' }).click()
    await playRound(page)
  }
  await page.getByRole('button', { name: 'See final results' }).click()
  await expect(page.getByRole('heading', { name: 'Nobody scored this time' })).toBeVisible()
})

for (const size of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
  test(`screens fit without sideways scrolling at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.goto(preview)
    await page.getByRole('button', { name: 'Join room' }).click()
    await noSideScroll(page)
    await createRoom(page, 'A very long player name!')
    await noSideScroll(page)
    const start = page.getByRole('button', { name: 'Start game' })
    await start.scrollIntoViewIfNeeded()
    await expect(start).toBeInViewport()
    expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await page.getByRole('button', { name: 'Everyone else ready' }).click()
    await page.getByRole('button', { name: 'I’m ready' }).click()
    await start.click()
    for (const word of ['flashlight', 'belt', 'mushroom']) {
      await expect(page.getByRole('button', { name: word })).toBeInViewport()
    }
    await noSideScroll(page)
    await playRound(page)
    await noSideScroll(page)
    await page.screenshot({ path: test.info().outputPath('results.png'), fullPage: true })
  })
}

test('offline picker still shows the three word buttons', async ({ page }) => {
  await page.goto('/preview/picker')
  await expect(page.getByRole('button')).toHaveCount(3)
  await expect(page.getByRole('heading')).toHaveText('Pick a word')
})
