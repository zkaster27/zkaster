import { publicMarket } from './aster-fixture.mjs'
// Exercise the v2 account before a BSC vault is pinned, with ephemeral browser state only.
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { preview } from 'vite'
import settings from '../src/privacy/config.json' with { type: 'json' }
import { COINS } from '../src/markets/market.ts'
if (settings.vaults.length) throw Error('Run the active vault tests for this release.')
const origin = 'http://127.0.0.1:5275'
const host = await preview({ preview: { host: '127.0.0.1', port: 5275, strictPort: true } })
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())
const errors = []
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const pass = randomUUID()
  await page.routeWebSocket('**/*', (socket) => socket.close())
  await page.addInitScript(() => {
    window.ethereum = {
      on() {},
      removeListener() {},
      request: async ({ method }) => {
        if (method === 'eth_chainId') return '0x38'
        if (['eth_requestAccounts', 'eth_accounts'].includes(method)) return ['0x' + '1'.repeat(40)]
        throw Error('Unexpected wallet request')
      },
    }
  })
  await page.route('**/*', (r) => {
    const q = r.request(),
      url = new URL(q.url())
    const send = (json) => r.fulfill({ json, headers: { 'Access-Control-Allow-Origin': origin } })
    if (url.origin === origin && q.method() === 'GET') {
      if (!url.pathname.startsWith('/api/')) return r.continue()
      if (url.pathname.startsWith('/api/stealth/markets/'))
        return send({
          at: Date.now(),
          data: Object.fromEntries(
            COINS.map((coin) => [
              coin,
              url.pathname.endsWith('trends')
                ? Array(96).fill(2)
                : { mark: coin === 'BNB' ? 450 : 50, change: 1, volume: 12000 },
            ]),
          ),
        })
    }
    if (q.method() === 'POST' && url.origin === 'https://bsc-dataseed.bnbchain.org') {
      const { method, id } = q.postDataJSON()
      const rpc = {
        eth_chainId: '0x38',
        eth_getBalance: '0xde0b6b3a7640000',
        eth_getCode: '0x1234',
        eth_gasPrice: '0x3b9aca00',
        eth_estimateGas: '0xabcd',
      }
      if (rpc[method]) return send({ jsonrpc: '2.0', id, result: rpc[method] })
    }
    if (q.method() === 'GET' && url.origin === 'https://fapi.asterdex.com' && publicMarket(url))
      return send(publicMarket(url))
    errors.push(q.method() + ' ' + url.pathname)
    return r.abort()
  })
  async function layout(label) {
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 850 })
      await page.evaluate(() => document.fonts.ready)
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        label + ' overflow at ' + width,
      )
      if (process.env.BSC_SCREENSHOTS)
        await page.screenshot({ path: 'output/bnb/' + label + '-' + width + '.png', fullPage: true })
    }
  }
  await page.goto(origin + '/app')
  await page.getByLabel('Passphrase', { exact: true }).fill(pass)
  await button('Create account').click()
  const file = page.waitForEvent('download')
  await button('Download backup').click()
  await page.locator('input[type=file]').setInputFiles(await (await file).path())
  await page.getByLabel('Passphrase', { exact: true }).fill(pass)
  await button('Verify backup').click()
  await button('Connect wallet').click()
  await page.locator('.one-total').filter({ hasText: '1.00 BNB' }).waitFor()
  await page.getByText('≈ $450.00', { exact: true }).waitFor()
  await layout('overview')
  await button('Receive BNB').click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /BNB Smart Chain \(chain 56\)/)
  assert.ok((await dialog.innerText()).includes('0x' + '1'.repeat(40)))
  await button('Close').click()
  await page.locator('nav a[href="/shield"]').click()
  await page.getByText(/Private payments will open/).waitFor()
  assert.equal(await page.locator('main input, main form').count(), 0)
  await page.locator('nav a[href="/app"]').click()
  await page.locator('a[href="/fund-perps"]').first().click()
  await page.getByRole('heading', { name: 'Fund Aster perps' }).waitFor()
  const address = await page.locator('.aster-fund code').first().textContent()
  assert.match(address, /^0x[0-9a-fA-F]{40}$/)
  assert.notEqual(address, '0x' + '1'.repeat(40))
  await page.getByLabel('Amount in BNB').fill('0.1')
  await button('Review deposit').click()
  await button('Confirm in wallet').waitFor()
  await layout('funding')
  assert.ok((await page.locator('.aster-fund').innerText()).includes(address))
  await button('Edit amount').click()
  await page.locator('nav a[href="/perps"]').click()
  await page.getByText('Enable Aster trading?').waitFor()
  await layout('trading')
  await page.locator('nav a[href="/activity"]').click()
  await page.getByText('No matching transfers on this device.').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Verified BNB valuation, backup, vault gating, and Aster deposit review and session gating at desktop and mobile widths.',
  )
} finally {
  await browser.close()
  await host.close()
}
