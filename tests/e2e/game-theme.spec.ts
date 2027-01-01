import { expect, test, type Page } from '@playwright/test'

// The WebKit run loads a local model in each participating browser.
test.setTimeout(60_000)

async function checkPortraitArt(page: Page) {
  const size = page.viewportSize()!
  if (size.width >= size.height) return
  const logo = page.locator('.brand')
  await expect(logo).toBeVisible()
  const bounds = (await logo.boundingBox())!
  expect(bounds.y + bounds.height).toBeLessThan(size.height * 0.20)
  await expect(page.locator('main .panel')).toBeInViewport({ ratio: 1 })
}

test('home opens local practice with the chosen player, guesses and a saved drawing', async ({ page }, info) => {
  await page.goto('/')
  await expect(page.getByLabel('Player name')).toBeVisible()
  if (process.env.LIVE_GAME_SHOTS) await page.screenshot({path: process.env.LIVE_GAME_SHOTS + '/' + info.project.name + '-root.png'})
  await page.getByLabel('Player name').fill('Pickle')
  await page.getByLabel('Next face').click()
  await page.getByLabel('Mute sounds').click()
  await page.getByLabel('Focus mode').click()
  await expect(page.getByLabel('Exit focus mode')).toBeVisible()
  await page.getByRole('button', {name: 'Play!', exact:true}).click()
  const offers = page.getByTestId('word-offer')
  await expect(offers).toHaveCount(3)
  await checkPortraitArt(page)
  expect(new Set(await offers.allTextContents()).size).toBe(3)
  await offers.first().click()
  const canvas = page.locator('canvas')
  if (info.project.name === 'desktop') await canvas.click()
  else await canvas.tap()
  await expect(page.getByTestId('ai-chat-entry').first()).toBeVisible({timeout:15000})
  await page.getByRole('button', { name: 'Finish sketch' }).click()
  await expect(page.getByRole('heading')).toContainText('Pickle drew')
  await expect(page.getByAltText('Your sketch')).toBeVisible()
  await checkPortraitArt(page)
  await expect(page.getByRole('link', {name:'Save drawing'})).toHaveAttribute('href', /^data:image\/png/)
  await page.getByRole('button', {name:'Home'}).click()
  await expect(page.getByLabel('Player name')).toHaveValue('Pickle')
  await expect(page.getByLabel('Enable sounds')).toBeVisible()
})

test('a customized look follows the player into an invited browser and survives refresh', async ({page, browser}) => {
  await page.goto('/')
  await page.getByLabel('Player name').fill('Toast')
  await page.getByLabel('Randomize avatar').click()
  const avatar = await page.locator('.picker .critter').innerHTML()
  await page.getByRole('button', {name:'Create room'}).click()
  const code = await page.getByTestId('room-code').innerText()
  const guest = await browser.newPage()
  await guest.goto('/?room=' + code)
  await guest.getByLabel('Player name').fill('Jam')
  await guest.getByRole('button', { name: 'Join room' }).click()
  const host = guest.getByRole('listitem').filter({hasText:'Toast'}).locator('.critter')
  await expect(host).toBeVisible()
  expect(await host.innerHTML()).toBe(avatar)
  await page.reload()
  await expect(page.locator('.you .critter')).toBeVisible()
  expect(await page.locator('.you .critter').innerHTML()).toBe(avatar)
  await guest.close()
})
