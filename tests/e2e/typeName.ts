import { expect, type Page } from '@playwright/test'

/** Playwright's WebKit sometimes drops text typed in the page's first second, with the field focused and working. */
export async function typeName(page: Page, name: string) {
  const field = page.getByLabel('Player name')
  await expect(async () => {
    await field.fill(name)
    await expect(field).toHaveValue(name.slice(0, 22), { timeout: 500 })
  }).toPass({ timeout: 5_000 })
}
