import {test, expect} from '@playwright/test'

test('pick, draw, rotate, clear and return', async ({page}, info) => {
  await page.goto('/preview/picker')
  await expect(page.getByRole('button')).toHaveCount(3)
  await page.getByRole('button',{name:'belt'}).click()
  await expect(page.getByRole('heading',{level:1})).toHaveText('Draw belt')
  const canvas = page.locator('canvas')
  const hasInk = () => canvas.evaluate((c:HTMLCanvasElement) =>
    c.getContext('2d')!.getImageData(0,0,c.width,c.height).data.some(v => v > 0))
  expect(await hasInk()).toBe(false)
  if (info.project.name === 'desktop') {
    await canvas.hover()
    await page.mouse.down()
    await page.mouse.move(350,280,{steps:8})
    await page.mouse.up()
  } else {
    await canvas.tap()
    await page.setViewportSize({width:844,height:390})
    await expect(page.getByRole('button',{name:'Clear'})).toBeInViewport()
  }
  expect(await hasInk()).toBe(true)
  await page.getByRole('button',{name:'Clear'}).click()
  expect(await hasInk()).toBe(false)
  await page.getByRole('button',{name:'Change word'}).click()
  await expect(page.getByRole('heading',{level:1})).toHaveText('Pick a word')
})
