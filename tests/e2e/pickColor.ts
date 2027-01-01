import type { Page } from '@playwright/test'

/** Picks a color the way a player does: on a phone the palette opens from a button first. */
export async function pickColor(page: Page, name: string) {
  const swatch = page.getByRole('radio', { name, exact: true })
  if (!(await swatch.isVisible())) await page.getByRole('button', { name: /^Color:/ }).click()
  await swatch.click()
}
