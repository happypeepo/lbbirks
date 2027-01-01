import { test, expect } from '@playwright/test'

test('music waits for a first tap, stops when muted and stays muted after a refresh', async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.AudioContext
    const opened: AudioContext[] = []
    Object.assign(window, { opened })
    window.AudioContext = class extends Real {
      constructor() {
        super()
        opened.push(this)
      }
      createBufferSource() {
        const source = super.createBufferSource()
        const start = source.start.bind(source)
        source.start = () => {
          Object.assign(this, { music: source.loop && source.buffer!.duration > 30 })
          start()
        }
        return source
      }
    }
  })
  const playing = () => page.evaluate(() =>
    (window as unknown as { opened: (AudioContext & { music?: boolean })[] }).opened
      .filter(context => context.music && context.state !== 'closed').length)

  await page.goto('/play/')
  await expect(page.getByLabel('Mute sounds')).toBeVisible()
  expect(await playing()).toBe(0)
  await page.getByRole('button', { name: 'How to play' }).click()
  await expect.poll(playing).toBe(1)
  await page.getByRole('button', { name: 'Got it!' }).click()
  expect(await playing(), 'later taps do not start it again').toBe(1)

  await page.getByLabel('Mute sounds').click()
  await expect.poll(playing).toBe(0)
  await page.reload()
  await page.getByRole('button', { name: 'How to play' }).click()
  await page.getByRole('button', { name: 'Got it!' }).click()
  await expect(page.getByLabel('Enable sounds')).toBeVisible()
  expect(await playing()).toBe(0)
  await page.getByLabel('Enable sounds').click()
  await expect.poll(playing).toBe(1)
})

test('both pages have a tab icon', async ({ page }) => {
  for (const path of ['/', '/play/']) {
    await page.goto(path)
    for (const rel of ['icon', 'apple-touch-icon']) {
      const href = await page.locator(`link[rel="${rel}"]`).getAttribute('href')
      const response = await page.request.get(href!)
      expect(response.headers()['content-type']).toMatch(/^image\//)
    }
  }
})
