import { publicMarket } from './aster-fixture.mjs'
// Production client routing, wallet lifetime and dashboard content. Only the
// static app is loaded from the origin. No real address, signature or API call.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { parseEther, numberToHex } from 'viem'
import { hostedOrigin } from './hosted-origin.mjs'
const hosted = process.argv.includes('--hosted')
const origin = hosted ? hostedOrigin() : 'http://127.0.0.1:5209'
const output = 'output/live/' + (hosted ? 'hosted' : 'preview') + '/wallet-fixtures'
const server = hosted ? null : await preview({ preview: { host: '127.0.0.1', port: 5209, strictPort: true } })
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())
const a = '0x' + '1'.repeat(40)
const b = '0x' + '2'.repeat(40)
const amounts = { [a]: '18.5346', [b]: '0.000000000000000001' }
const coins = ['BNB', 'ASTER', 'BTC', 'ETH', 'SOL']
const prices = [450.5, 42.12, 104231.5, 2930.01, 120]
const errors = []
const balanceReads = []

let slow,
  marketFailure = false
let failChart = false,
  bookReads = 0
try {
  await mkdir(output, { recursive: true })
  const ctx = await browser.newContext({ serviceWorkers: 'block' })
  // Exercise only synthetic, public subscriptions in this fixture.
  const subscriptions = new Map()
  await ctx.routeWebSocket('wss://fstream.asterdex.com/stream', (socket) => {
    socket.onMessage((raw) => {
      const { method, params } = JSON.parse(raw)
      for (const key of params) {
        assert.match(key, /^[a-z]+usdt@(ticker|markPrice@1s|depth20|kline_\w+)$/)
        if (method === 'SUBSCRIBE') subscriptions.set(key, socket)
        else subscriptions.delete(key)
      }
    })
  })
  await ctx.addInitScript(
    ({ a, b }) => {
      const listeners = new Map()
      window.activeAccount = a
      window.methods = []
      window.switchAccount = (next) => {
        window.activeAccount = next
        for (const listener of listeners.get('accountsChanged') ?? []) listener([next])
      }
      window.ethereum = {
        on(event, handler) {
          if (!listeners.has(event)) listeners.set(event, new Set())
          listeners.get(event).add(handler)
        },
        removeListener(event, handler) {
          listeners.get(event)?.delete(handler)
        },
        async request({ method }) {
          window.methods.push(method)
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [window.activeAccount]
          if (method === 'wallet_requestPermissions') {
            window.switchAccount(window.activeAccount === a ? b : a)
            return []
          }
          if (method === 'personal_sign') return 'fixture'
          throw Error('Unexpected wallet action')
        },
      }
    },
    { a, b },
  )
  const page = await ctx.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url())
    const body = req.method() === 'POST' ? req.postDataJSON() : null
    const send = (json) => route.fulfill({ json })
    if (url.origin === origin && req.method() === 'GET' && url.pathname.startsWith('/api/stealth/markets/')) {
      if (marketFailure) return route.fulfill({ status: 503 })
      const trends = url.pathname.endsWith('/trends')
      assert.ok(trends || url.pathname.endsWith('/tickers'))
      return send({
        at: Date.now(),
        data: Object.fromEntries(
          coins.map((coin, i) => [
            coin,
            trends
              ? Array.from({ length: 96 }, (_, j) => prices[i] + j / 100)
              : { mark: prices[i], change: i % 2 ? -1 : 1, volume: 92300000 },
          ]),
        ),
      })
    }
    if (url.origin === origin && req.method() === 'GET' && !url.pathname.startsWith('/api/'))
      return route.continue()
    if (url.origin === 'https://bsc-dataseed.bnbchain.org' && body) {
      if (body.method === 'eth_chainId') return send({ jsonrpc: '2.0', id: body.id, result: numberToHex(56) })
      if (body.method === 'eth_getBalance' && body.params[0] in amounts) {
        balanceReads.push(body.params[0])
        if (slow) await slow
        return send({ jsonrpc: '2.0', id: body.id, result: numberToHex(parseEther(amounts[body.params[0]])) })
      }
    }
    if (url.origin === 'https://fapi.asterdex.com' && req.method() === 'GET') {
      if (marketFailure || (failChart && url.pathname.endsWith('/klines')))
        return route.fulfill({ status: 503 })
      if (url.pathname.endsWith('/depth')) bookReads++
      const data = publicMarket(url)
      if (url.pathname.endsWith('/premiumIndex'))
        data.forEach((item, i) => (item.markPrice = String(prices[i])))
      if (data) return send(data)
    }
    errors.push('Unexpected call ' + url.pathname)
    return route.abort()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const nav = (name) => page.locator('nav').getByRole('link', { name, exact: true })
  const active = (name) => page.locator('nav a[aria-current="page"]').filter({ hasText: name }).waitFor()
  const text = (value) => page.getByText(value, { exact: true }).first()
  async function layout(screen) {
    for (const width of [
      1440, 1280, 1151, 1081, 1024, 961, 960, 811, 768, 581, 540, 414, 390, 375, 360, 320,
    ]) {
      await page.setViewportSize({ width, height: 900 })
      const data = await page.evaluate(async () => {
        await document.fonts.ready
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
        const header = document.querySelector('.site-header .header-inner').getBoundingClientRect()
        const wallet = document.querySelector('.site-wallet > button').getBoundingClientRect()
        const brand = document.querySelector('.wordmark').getBoundingClientRect()
        const nav = [...document.querySelectorAll('nav a span')].map((el) => el.getBoundingClientRect())
        return {
          width: document.documentElement.scrollWidth,
          topRight:
            Math.abs(wallet.right - header.right) < 2 &&
            Math.abs(wallet.top + wallet.bottom - (brand.top + brand.bottom)) < 3,
          overlap: nav.some((n, i) => i > 0 && n.left < nav[i - 1].right - 0.5),
        }
      })
      assert.equal(data.width, width, screen + ' width ' + width)
      assert.ok(data.topRight && !data.overlap, screen + ' nav ' + width + ' ' + JSON.stringify(data))
      if ([390, 1280, 320, 811].includes(width))
        await page.screenshot({
          path: output + '/' + screen + '-' + width + '.png',
          fullPage: true,
          animations: 'disabled',
        })
    }
  }

  await page.goto(origin)
  await page.locator('#top h1').waitFor()
  assert.equal(await page.locator('a[href="/app"]').count(), 3)
  assert.equal(await page.locator('a[href="/perps"]').count(), 2)
  assert.equal(await page.locator('a[href="/verify"]').count(), 2)
  await page.locator('#top a[href="/app"]').click()
  await page.waitForURL(origin + '/app')
  await page.locator('#root main h1').first().waitFor()
  await page.goBack()
  await page.locator('#top h1').waitFor()
  await page.goto(origin + '/?external')
  assert.equal(page.url(), origin + '/app?external')
  await active('Overview')
  await page.locator('svg.market-trend').nth(3).waitFor()
  assert.deepEqual(await page.evaluate(() => window.methods), [])
  assert.deepEqual(balanceReads, [])
  await layout('public')
  if (!hosted) {
    const first = page.locator('.ticker-price').first()
    for (const coin of coins) {
      for (const type of ['markPrice@1s', 'ticker']) {
        const stream = coin.toLowerCase() + 'usdt@' + type
        const socket = subscriptions.get(stream)
        assert.ok(socket)
        socket.send(
          JSON.stringify({ stream, data: { s: coin + 'USDT', p: '45.25', P: '1', q: '120', E: Date.now() } }),
        )
      }
    }
    await first.filter({ hasText: '$45.25' }).waitFor()
    assert.equal(
      (await page.locator('.ticker-price').allInnerTexts()).filter((t) => t.includes('$45.25')).length,
      coins.length,
    )
  }
  await button('Connect wallet').click()
  await text('18.5346 BNB').waitFor()
  assert.deepEqual(await page.evaluate(() => window.methods), ['eth_requestAccounts', 'eth_accounts'])
  await layout('connected')
  await button('Receive BNB').click()
  assert.ok((await page.getByRole('dialog').innerText()).includes(a))
  await button('Close').click()
  await button('Hide balance').click()
  await nav('My Profile').click()
  await active('My Profile')
  await button('Show balance').waitFor()
  assert.equal(await page.locator('.live-amount').innerText(), '••••••')
  assert.equal(await page.locator('.profile-details code').innerText(), a)
  await button('Show balance').click()
  await text('18.5346 BNB').waitFor()
  await layout('profile')
  await page.locator('.wallet-switch').click()
  await page.locator('#account-menu').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#account-menu').waitFor({ state: 'detached' })
  await page.locator('.wordmark').click()
  await page.locator('a[href="/perps?market=BTC"]').click()
  await active('Perps')
  assert.equal(await page.getByLabel('Perps market').inputValue(), 'BTC')
  await page.getByLabel('BTC 1h candles · live prices').waitFor()
  const reads = bookReads
  failChart = true
  await page.getByLabel('Chart interval').selectOption('15m')
  await button('Retry chart').waitFor()
  assert.match(await page.locator('.mini-price').innerText(), /104,?231/)
  failChart = false
  await button('Retry chart').click()
  await page.getByLabel('BTC 15m candles · live prices').waitFor()
  assert.equal(bookReads, reads)
  await page.goBack()
  await active('Overview')
  await page.locator('.quick-actions-strip a[href="/verify"]').click()
  await page.locator('#payment-hash').waitFor()
  await page.goBack()
  await page.locator('.quick-actions-strip a[href="/funding"]').click()
  await page.locator('.aster-fund input').waitFor()
  await nav('Overview').click()
  await page.locator('.live-balance a[href="/funding"]').click()
  await page.locator('.aster-fund input').waitFor()
  await nav('Activity').click()
  await text('No deposits recorded on this device.').waitFor()
  await nav('Overview').click()
  await text('Aster deposits').waitFor()
  assert.equal(await page.evaluate(() => window.methods.filter((x) => x === 'personal_sign').length), 0)
  await button('Hide balance').click()
  assert.equal(await text('Aster deposits').count(), 0)
  await button('Show balance').click()
  await text('18.5346 BNB').waitFor()
  await layout('history')
  await page.locator('.wallet-switch').click()
  await button('Switch account').click()
  await text('0.000000000000000001 BNB').waitFor()
  assert.equal(await page.locator('.overview-transfer').count(), 0)
  await button('Receive BNB').click()
  await page.evaluate((a) => window.switchAccount(a), a)
  await button('Connect wallet').waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  let release
  slow = new Promise((resolve) => {
    release = resolve
  })
  const waiting = page.waitForRequest(
    (req) =>
      req.url().includes('bsc-dataseed.bnbchain.org') && req.postDataJSON()?.method === 'eth_getBalance',
  )
  await button('Connect wallet').click()
  await waiting
  await page.locator('.wallet-switch').click()
  await button('Disconnect wallet').click()
  release()
  slow = undefined
  await button('Connect wallet').waitFor()
  assert.equal(await page.locator('.live-amount').count(), 0)
  assert.equal(await page.evaluate(() => sessionStorage.length + localStorage.length), 0)
  marketFailure = true
  await button('Refresh markets').click()
  await text('Markets unavailable').waitFor()
  assert.equal(await page.locator('svg.market-trend').count(), 0)
  assert.equal(await page.locator('.live-headline').innerText(), '— BNB')
  marketFailure = false
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Refresh markets').click()
  await page.locator('svg.market-trend').nth(3).waitFor()
  await page.goto(origin + '/wallet')
  await active('My Profile')
  await page.waitForURL(origin + '/profile')
  await page.evaluate(() => {
    delete window.ethereum
  })
  await button('Connect wallet').click()
  await page.locator('.wallet-error').waitFor()
  await button('Dismiss wallet message').click()
  assert.deepEqual(errors, [])
  console.log(
    'Overview and My Profile passed on 16 viewport widths. Verified read-only connection, navigation, QR, local Aster activity, hidden balances, switching, disconnect, interrupted reads and feed fallback.',
  )
} finally {
  await browser.close()
  await server?.close()
}
