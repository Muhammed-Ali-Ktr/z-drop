import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  chromium,
  devices,
  type BrowserContext,
  type Page,
} from 'playwright-core'
import { createApp } from '../server/src/index.js'

const portOption = process.argv.find((argument) =>
  argument.startsWith('--port='),
)
const port = Number(
  portOption?.split('=')[1] || process.env.Z_DROP_TEST_PORT || 37651,
)
const origin = `http://127.0.0.1:${port}`
const { server, io } = createApp({ CLIENT_ORIGIN: origin, STUN_SERVERS: '' })
const scratchRoot = await realpath(tmpdir())
const scratch = await mkdtemp(join(scratchRoot, 'z-drop-test-'))
const contexts: BrowserContext[] = []
const errors: string[] = []
const large =
  process.argv.includes('--large') || process.env.Z_DROP_TEST_LARGE === '1'
const wait = { timeout: large ? 600_000 : 60_000 }

async function hash(path: string) {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(path)) digest.update(bytes)
  return digest.digest('hex')
}

async function startPage(page: Page, url = origin) {
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(url)
  await page.getByText('Signaling server connected', { exact: true }).waitFor()
}

async function hostInvite(host: Page) {
  await host
    .getByRole('button', { name: 'Create QR and connection code' })
    .click()
  await host.getByRole('img', { name: 'Device pairing QR code' }).waitFor()
  assert(
    await host
      .getByRole('img', { name: 'Device pairing QR code' })
      .evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      ),
  )
  return (await host.locator('.short-code').innerText()).replace(' ', '')
}

async function approve(host: Page, guest: Page) {
  await host.getByRole('button', { name: 'Accept', exact: true }).click()
  await Promise.all(
    [host, guest].map((page) =>
      page.getByText('Data channel ready', { exact: true }).waitFor(wait),
    ),
  )
}

async function download(guest: Page, filename: string) {
  const card = guest
    .locator('.transfer-item')
    .filter({ hasText: filename })
    .first()
  await card.getByText('SHA-256 verified', { exact: true }).waitFor(wait)
  const event = guest.waitForEvent('download', wait)
  await card.getByRole('link', { name: 'Download', exact: true }).click()
  const received = await event
  assert.equal(received.suggestedFilename(), filename)
  const path = await received.path()
  assert(path)
  return path
}

try {
  await stat('dist/client/index.html')
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const chromeContext = await chromium.launchPersistentContext(
    join(scratch, 'chrome'),
    {
      channel: process.env.Z_DROP_CHROME_CHANNEL || 'chrome',
      locale: 'en-US',
      permissions: ['clipboard-read', 'clipboard-write'],
    },
  )
  contexts.push(chromeContext)
  const edgeContext = await chromium.launchPersistentContext(
    join(scratch, 'edge'),
    {
      channel: process.env.Z_DROP_SECOND_CHANNEL || 'msedge',
      locale: 'en-US',
    },
  )
  contexts.push(edgeContext)
  const host = chromeContext.pages()[0] ?? (await chromeContext.newPage())
  const guest = edgeContext.pages()[0] ?? (await edgeContext.newPage())
  await Promise.all([startPage(host), startPage(guest)])
  const code = await hostInvite(host)
  await guest
    .getByRole('textbox', { name: '6-digit connection code' })
    .fill(code)
  await guest.getByRole('button', { name: 'Join' }).click()
  await host.getByRole('button', { name: 'Decline', exact: true }).click()
  await guest.getByText('The request was declined.', { exact: true }).waitFor()
  await host.getByRole('button', { name: 'Copy invite link' }).click()
  const url = await host.evaluate(() => navigator.clipboard.readText())
  assert.match(url, /#pair=[\w-]{32}$/)
  await guest.goto(url)
  try {
    await approve(host, guest)
  } catch (error) {
    console.error(
      'Pairing state:',
      await host.locator('.pairing-panel').innerText(),
      await guest.locator('main').innerText(),
      errors,
    )
    throw error
  }
  assert(!guest.url().includes('#pair='))
  console.log(
    'Chrome ↔ Edge: short-code request, decline, QR invite link, approval, WebRTC data channel',
  )

  const samples = [
    {
      name: 'z-drop-check.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('z-drop • Şifreli aktarım'),
    },
    {
      name: 'z-drop-empty.txt',
      mimeType: 'text/plain',
      buffer: Buffer.alloc(0),
    },
  ]
  await host.locator('input[type=file]').setInputFiles(samples)
  await host.getByRole('button', { name: 'Start transfer' }).click()
  for (const sample of samples) {
    await guest.getByRole('button', { name: 'Receive', exact: true }).click()
    const path = await download(guest, sample.name)
    assert.equal((await stat(path)).size, sample.buffer.length)
    assert.equal(
      await hash(path),
      createHash('sha256').update(sample.buffer).digest('hex'),
    )
  }
  console.log(
    'Queued files, including an empty file: downloaded sizes and external SHA-256 matched',
  )

  const filename = large ? 'z-drop-5gib.bin' : 'z-drop-opfs.bin'
  const source = join(scratch, filename)
  const bytes = (large ? 5120 : 40) * 1024 * 1024
  const file = await open(source, 'w')
  try {
    await file.truncate(bytes)
    const marker = Buffer.from('z-drop OPFS')
    await file.write(marker, 0, marker.length, bytes - marker.length)
  } finally {
    await file.close()
  }
  await host.locator('input[type=file]').setInputFiles(source)
  await host.getByRole('button', { name: 'Start transfer' }).click()
  await guest.getByRole('button', { name: 'Receive', exact: true }).click()
  await host.getByRole('button', { name: 'Pause', exact: true }).click()
  await host.getByText('Paused', { exact: true }).waitFor()
  await host.getByRole('button', { name: 'Resume', exact: true }).click()
  const progress = setInterval(() => {
    void host
      .locator('.transfer-item')
      .first()
      .locator('.metrics')
      .innerText({ timeout: 500 })
      .then((metrics) => console.log(metrics.replace(/\n/g, ' · ')))
      .catch(() => {})
  }, 30_000)
  let saved: string
  try {
    saved = await download(guest, filename)
  } finally {
    clearInterval(progress)
  }
  assert.equal((await stat(saved)).size, bytes)
  assert.equal(await hash(saved), await hash(source))
  console.log(
    `OPFS transfer with pause/resume: ${bytes} bytes and external SHA-256 matched`,
  )

  await guest.locator('input[type=file]').setInputFiles(source)
  await guest.getByRole('button', { name: 'Start transfer' }).click()
  await host.getByRole('button', { name: 'Receive', exact: true }).click()
  await guest.getByRole('button', { name: 'Pause', exact: true }).click()
  await guest.getByText('Paused', { exact: true }).waitFor()
  await guest
    .locator('.transfer-item')
    .first()
    .getByRole('button', { name: 'Cancel', exact: true })
    .click()
  await host
    .locator('.transfer-item')
    .first()
    .getByText(
      'Transfer cancelled. You can send the file again from the beginning.',
    )
    .waitFor()
  await guest.getByRole('button', { name: 'Start transfer' }).click()
  await host.getByRole('button', { name: 'Receive', exact: true }).click()
  await guest.getByRole('button', { name: 'Pause', exact: true }).click()
  await guest.close()
  await host
    .getByText('The other device left. You can pair again.', { exact: true })
    .waitFor()
  await host
    .locator('.transfer-item')
    .first()
    .getByText(
      'The transfer was interrupted. You can send the file again from the beginning.',
    )
    .waitFor()
  console.log(
    'Reverse transfer: receiver handles active cancellation and disconnect',
  )

  const chrome = chromeContext.browser()
  assert(chrome)
  for (const device of ['Pixel 7', 'iPhone 13']) {
    const { defaultBrowserType, ...viewport } = devices[device]
    assert.equal(
      defaultBrowserType,
      device === 'Pixel 7' ? 'chromium' : 'webkit',
    )
    const context = await chrome.newContext({ ...viewport, locale: 'en-US' })
    const mobile = await context.newPage()
    await startPage(mobile)
    assert(
      await mobile.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    await mobile.getByRole('button', { name: 'Use dark theme' }).click()
    assert.equal(
      await mobile.locator('html').getAttribute('data-theme'),
      'dark',
    )
    await mobile.getByRole('button', { name: 'Türkçeye geç' }).click()
    assert.equal(await mobile.locator('html').getAttribute('lang'), 'tr')
    await context.close()
  }
  assert.deepEqual(errors, [])
  console.log('Mobile-sized Chromium layouts, theme and language checked')
} finally {
  await Promise.all(contexts.map((context) => context.close()))
  await io.close()
  const cleanup = await realpath(scratch)
  assert.equal(dirname(cleanup), scratchRoot)
  assert(basename(cleanup).startsWith('z-drop-test-'))
  await rm(cleanup, { recursive: true, force: true, maxRetries: 3 })
}
