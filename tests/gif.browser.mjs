import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const baseURL = process.env.BASE_URL || 'http://127.0.0.1:5173'
const buffer = await readFile(new URL('./fixtures/two-colors.gif', import.meta.url))

async function expectAnimation(page, selector) {
  const colors = await page.locator(selector).evaluate(async (canvas) => {
    const ctx = canvas.getContext('2d')
    const seen = new Set()
    const end = performance.now() + 2000
    while (seen.size < 2 && performance.now() < end) {
      const [red, , blue] = ctx.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data
      if (red > 200 && blue < 60) seen.add('red')
      if (blue > 130 && red < 60) seen.add('blue')
      await new Promise(requestAnimationFrame)
    }
    return [...seen].sort()
  })
  assert.deepEqual(colors, ['blue', 'red'], `${selector} should display both GIF frames`)
}

test('GIFs animate in previews, survive cropping and reload, and export as video clips', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  await page.goto(baseURL)
  await page.waitForFunction(() => document.querySelector('.control-panel')?.getAttribute('aria-busy') === 'false')
  await page.locator('input[type="file"]').setInputFiles({ name: 'two-colors.gif', mimeType: 'image/gif', buffer })
  const item = page.getByRole('button', { name: 'Use two-colors.gif', exact: true })
  await item.waitFor()
  await Promise.all(['top', 'bottom'].map((screen) => expectAnimation(page, `[data-screen="${screen}"] canvas`)))

  await page.getByRole('button', { name: 'Crop two-colors.gif', exact: true }).click()
  await expectAnimation(page, 'canvas[aria-label="Original media crop preview"]')
  await page.getByRole('button', { name: 'Apply crop' }).click()
  await page.waitForFunction(() => document.querySelector('.control-panel')?.dataset.storageStatus === 'saved')
  await page.reload()
  await item.waitFor()
  await expectAnimation(page, '[data-screen="top"] canvas')

  await page.getByRole('button', { name: 'Export settings' }).click()
  await page.getByText('Live clip', { exact: true }).click()
  const duration = page.getByRole('slider', { name: 'Clip length' })
  await duration.press('Home')
  await page.getByRole('button', { name: 'Done' }).click()
  const top = page.waitForEvent('download', { predicate: (download) => download.suggestedFilename().includes('-top-') })
  const bottom = page.waitForEvent('download', { predicate: (download) => download.suggestedFilename().includes('-bottom-') })
  await page.getByRole('button', { name: 'Export both screens' }).click()

  for (const [pending, width] of [[top, 1920], [bottom, 1240]]) {
    const download = await pending
    const bytes = await readFile(await download.path())
    const mime = download.suggestedFilename().endsWith('.mp4') ? 'video/mp4' : 'video/webm'
    const result = await page.evaluate(async ({ bytes, mime }) => {
      const video = document.createElement('video')
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }))
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d')
      video.muted = true
      video.src = url
      try {
        await video.play()
        const colors = new Set()
        const deadline = performance.now() + 3000
        while (!video.ended && colors.size < 2 && performance.now() < deadline) {
          ctx.drawImage(video, 0, 0, 1, 1)
          const [red, , blue] = ctx.getImageData(0, 0, 1, 1).data
          if (red > 180 && blue < 60) colors.add('red')
          if (blue > 130 && red < 60) colors.add('blue')
          await new Promise(requestAnimationFrame)
        }
        return { width: video.videoWidth, height: video.videoHeight, colors: [...colors].sort() }
      } finally {
        video.pause()
        URL.revokeObjectURL(url)
      }
    }, { bytes: [...bytes], mime })
    assert.deepEqual(result, { width, height: 1080, colors: ['blue', 'red'] })
  }
})
