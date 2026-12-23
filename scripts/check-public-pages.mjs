// Checks rendered routes. No wallet binding or order submission. Only GETs
// to the app, public market reads and fee reads from the published vault are allowed.
import assert from 'node:assert/strict'
import { toFunctionSelector } from 'viem'
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { preview } from 'vite'
import release from '../src/privacy/config.json' with { type: 'json' }
import { hostedOrigin } from './hosted-origin.mjs'
const local = process.argv.includes('--local')
const origin = local ? 'http://127.0.0.1:5193' : hostedOrigin()
const folder = 'output/live/' + (local ? 'preview' : 'hosted')
await mkdir(folder, { recursive: true })
const server = local
  ? await preview({ preview: { host: '127.0.0.1', port: 5193, strictPort: true } })
  : undefined
let browser
try {
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())
  const ctx = await browser.newContext({ serviceWorkers: 'block' })
  const errors = []
  const page = await ctx.newPage()
  page.setDefaultTimeout(40000)
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 130)))
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url())
    if (req.method() === 'GET' && url.origin === origin) {
      return route.continue()
    }
    if (
      req.method() === 'GET' &&
      url.origin === 'https://fapi.asterdex.com' &&
      !url.searchParams.has('user') &&
      !url.searchParams.has('signature')
    )
      return route.continue()
    if (url.origin === 'https://bsc-dataseed.bnbchain.org' && req.method() === 'POST') {
      const calls = [req.postDataJSON()].flat()
      if (
        calls.length === 1 &&
        calls.every(
          ({ method, params }) =>
            method === 'eth_call' &&
            !params[0].from &&
            params[0].data === toFunctionSelector('exitBps()') &&
            release.vaults.some((v) => v.address.toLowerCase() === params[0].to.toLowerCase()),
        )
      )
        return route.continue()
    }
    errors.push('Unexpected request to ' + url.origin)
    return route.abort()
  })
  await page.goto(origin)
  await page.locator('#top h1').waitFor()
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 910 : 844 })
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.locator('header a[href="/app"]').isVisible(), true)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  }
  // The external-wallet view exposes public markets and balances before account setup.
  for (const [i, [path, selector]] of [
    ['/app?external', '.hero.live-balance'],
    ['/perps?external', '.trading-account'],
    ['/mainnet', '.aster-page button'],
    ['/activity?external', '.aster-page button'],
    ['/settlement', '.aster-fund input'],
    ['/verify', 'form input'],
    ['/profile?external', '.profile-details'],
    ['/wallet', '.profile-details'],
    ['/private', '.pv-access'],
    ...['shield', 'send', 'receive', 'withdraw', 'fund-perps'].map((path) => [
      '/' + path + '?external',
      release.vaults.length ? '.pv-access' : '.setup-result',
    ]),
    ['/pay#old-receipt', '.site-expired'],
    ['/verify#old-receipt', '.site-expired'],
  ].entries()) {
    await page.setViewportSize({ width: 1280, height: 910 })
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
    await page.locator(selector).first().waitFor()
    if (path === '/mainnet') assert.equal(page.url(), origin + '/funding')
    assert.equal(new URL(page.url()).hash, '')
    if (i < 2) {
      await page
        .locator(i === 0 ? '.feed-status .live' : '.live-market .mini-price')
        .waitFor({ timeout: 25000 })
        .catch(() => {})
      console.log(
        'Market on',
        path,
        await page.locator(i === 0 ? '.feed-status .status' : '.live-market .status').innerText(),
      )
    }
    if (i === 0)
      await page
        .locator('svg.market-trend')
        .nth(3)
        .waitFor({ timeout: 10000 })
        .catch(() => {})
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1280 ? 910 : 844 })
      const data = await page.evaluate(async () => {
        await document.fonts.ready
        const extras = [...document.querySelectorAll('a,button,[aria-label],[title],[placeholder]')]
          .map((el) =>
            ['aria-label', 'title', 'placeholder', 'href'].map((k) => el.getAttribute(k)).join(' '),
          )
          .join(' ')
        return {
          width: document.documentElement.scrollWidth,
          copy: document.body.innerText + ' ' + document.title + ' ' + extras,
        }
      })
      assert.doesNotMatch(
        data.copy,
        /test[ -]?net|main[ -]?net|\bdemo\b|simulat(ed|ion|e)|sample (prices|data)|paper trading|local wallets?|13,325|opening demo/i,
      )
      if (data.width > width) errors.push(path + ' at ' + width + ' overflow ' + data.width)
      assert.equal(await page.locator('nav a:visible').count(), 7)
      assert.equal(await page.locator('header button.wallet-connect:visible').count(), 1)
      if (i < 7 && width !== 320)
        await page.screenshot({
          path: folder + '/' + i + '-' + width + '.png',
          fullPage: true,
          animations: 'disabled',
        })
    }
    console.log('Checked', path.split('#')[0])
  }
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  if (server) await server.close()
}
