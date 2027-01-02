import { test, expect } from '@playwright/test'

test('the offline Skribbl preview opens every screen without errors or sideways scrolling', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('/preview/skribbl')
  const tabs = ['Lobby', 'Choose (Drawer)', 'Choose (Guesser)', 'Draw (Drawer)', 'Draw (Guesser)', 'Guesser Solved', 'Turn Results', 'Game Results']
  for (const name of tabs) {
    await page.getByRole('button', { name, exact: true }).or(page.getByRole('tab', { name, exact: true })).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0)
    if (process.env.LIVE_GAME_SHOTS) await page.screenshot({ path: `${process.env.LIVE_GAME_SHOTS}/p-${test.info().project.name}-${name}.png` })
  }
  expect(errors).toEqual([])
})
