import { chromium } from 'playwright'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { hostedOrigin } from './hosted-origin.mjs'
const origin = hostedOrigin(process.argv[2])
const owner = '0x' + randomBytes(20).toString('hex')

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())
const seen = new Set()
try {
  const p = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  p.setDefaultTimeout(35000)
  await p.addInitScript((address) => {
    window.ethereum = {
      request: async ({ method }) => {
        if (!['eth_requestAccounts', 'eth_accounts'].includes(method)) throw Error('Read only')
        return [address]
      },
      on() {},
      removeListener() {},
    }
  }, owner)
  await p.route('**/*', async (r) => {
    const q = r.request(),
      url = new URL(q.url())
    if (q.method() === 'GET' && url.origin === origin) return r.continue()
    if (q.method() === 'POST' && url.origin === 'https://bsc-dataseed.bnbchain.org') {
      const body = q.postDataJSON()
      if (
        body.method === 'eth_chainId' ||
        (body.method === 'eth_getBalance' && body.params[0].toLowerCase() === owner)
      ) {
        seen.add(body.method)
        return r.continue()
      }
    }
    if (
      q.method() === 'GET' &&
      url.origin === 'https://fapi.asterdex.com' &&
      !url.searchParams.has('user') &&
      !url.searchParams.has('signature')
    ) {
      seen.add(url.pathname)
      return r.continue()
    }
    return r.abort()
  })
  await p.goto(origin + '/app?external', { waitUntil: 'domcontentloaded' })
  await p.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await p
    .locator('.live-amount')
    .filter({ hasText: /^0 BNB|^0BNB/ })
    .waitFor()
  assert.ok(seen.has('eth_getBalance'))
  await p.getByRole('button', { name: 'Receive BNB', exact: true }).click()
  await p.getByRole('dialog').waitFor()
  assert.ok((await p.getByRole('dialog').innerText()).toLowerCase().includes(owner))
  console.log('BNB Smart Chain read and receipt address passed using a fresh public address')
  await p.goto(origin + '/perps?external', { waitUntil: 'domcontentloaded' })
  await p.locator('.live-market .mini-price').waitFor()
  await p.getByText('Connect trading wallet').waitFor()
  assert.ok(seen.has('/fapi/v3/depth'))
  console.log('Live anonymous Aster BNBUSDT market verified')
} catch (e) {
  console.log('Read check failed', e.message.slice(0, 180), [...seen])
  process.exitCode = 1
} finally {
  await browser.close()
}
