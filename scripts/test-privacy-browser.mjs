import { publicMarket } from './aster-fixture.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { chromium } from 'playwright'
import { erc20Abi, getAddress, hexToString, numberToHex, parseEther } from 'viem'
import { exercise } from './privacy-fixture.mjs'

const output = resolve('output/privacy')
await mkdir(output, { recursive: true })
const button = (p, name) => p.getByRole('button', { name, exact: true })
const fill = (p, name, value) => p.getByLabel(name, { exact: true }).fill(value)
const text = (p, value) => p.getByText(value, { exact: true })
const password = () => randomBytes(24).toString('base64url')
async function until(page, selector, timeout = 30000) {
  await Promise.race([
    selector.first().waitFor({ timeout }),
    page
      .getByRole('alert')
      .first()
      .waitFor({ timeout })
      .then(async () => {
        throw Error('UI: ' + (await page.getByRole('alert').first().innerText()).slice(0, 150))
      }),
  ])
}
async function balance(p, value, symbol = 'BNB') {
  await until(p, p.locator('.pv-total').filter({ hasText: value + ' ' + symbol }))
  assert.equal((await p.locator('.pv-total').innerText()).replace(/\s+/g, ' ').trim(), value + ' ' + symbol)
}
async function layout(p, file) {
  await p.evaluate(() => document.fonts.ready)
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    'Page overflow on ' + file,
  )
  await p.screenshot({ path: join(output, file + '.png'), fullPage: true })
}
async function create(p, target) {
  const pass = password()
  await until(p, button(p, 'Create backup'))
  await fill(p, 'Passphrase', pass)
  await fill(p, 'Confirm passphrase', pass)
  await button(p, 'Create backup').click()
  await until(p, button(p, 'Download backup'))
  const download = p.waitForEvent('download')
  await button(p, 'Download backup').click()
  await (await download).saveAs(target)
  const data = JSON.parse(await readFile(target, 'utf8'))
  assert.ok(data.encrypted && !data.seed && !data.secret)
  await p.getByLabel(/I saved my backup/).check()
  await fill(p, 'Passphrase', pass)
  await button(p, 'Unlock wallet').click()
  await balance(p, '0')
  return pass
}
async function confirm(p, op, expected, approval = false) {
  const kind = op.toLowerCase()
  await button(p, 'Review ' + kind).click()
  const confirm = button(p, approval ? 'Approve exact amount' : 'Confirm ' + kind)
  await until(p, confirm)
  await p.getByLabel(/I checked the details/).check()
  await confirm.click()
  await until(p, p.locator('.pv-success').filter({ hasText: expected ?? op + ' confirmed' }), 155000)
  console.log('OK', expected ?? op)
}
await exercise(async ({ client, a, b, payout, trading, manifest, origin, dir, relayer, mine, privacy }) => {
  const [native, token] = manifest.vaults
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())
  const broadcasts = [],
    relays = [],
    outside = []
  let active
  async function open(account, width = 1250) {
    const ctx = await browser.newContext({
      viewport: { width, height: 930 },
      acceptDownloads: true,
      serviceWorkers: 'block',
    })
    await ctx.routeWebSocket('wss://fstream.asterdex.com/stream', (socket) => socket.close())
    const page = await ctx.newPage()
    page.setDefaultTimeout(18000)
    const user = { account, page }
    const rpc = 'http://127.0.0.1:8545'
    await ctx.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url())
      if (url.origin === origin && url.pathname.startsWith('/fixture-aster/')) {
        const data = publicMarket(url)
        if (!data) throw Error('Unexpected private Aster call')
        return route.fulfill({ json: data })
      }
      if (url.origin === origin) {
        if (url.pathname === '/api/stealth/privacy/relay') relays.push(req.postDataJSON())
        return route.continue()
      }
      if (url.origin === rpc && url.pathname === '/') {
        const headers = {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
        }
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
        if (user.waitForRpc) await user.waitForRpc
        const body = req.postDataJSON()
        for (const item of [body].flat()) {
          if (item.method === 'eth_sendRawTransaction' && process.env.STEALTH_WORKSPACE_TEST) {
            const { parseTransaction, recoverTransactionAddress } = await import('viem')
            const serializedTransaction = item.params[0]
            const tx = parseTransaction(serializedTransaction)
            assert.equal(tx.chainId, 31337)
            assert.equal(tx.to, '0x' + '3'.repeat(40))
            assert.notEqual(await recoverTransactionAddress({ serializedTransaction }), a.address)
            continue
          }
          assert.match(
            item.method,
            /^eth_(chainId|blockNumber|call|estimateGas|gasPrice|getBalance|getBlockByNumber|getBlockByHash|getCode|getLogs|getTransactionByHash|getTransactionReceipt|getTransactionCount)$/,
          )
        }
        // Only forward checked requests to the disposable chain.
        const response = await fetch(client.transport.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
        })
        const rpcBody = await response.json()
        for (const item of [rpcBody].flat()) {
          if (item.error) console.error('Local RPC', item.error.message.slice(0, 160))
          const request = [body].flat().find((entry) => entry.id === item.id)
          if (user.gasPrice && request?.method === 'eth_gasPrice') item.result = numberToHex(user.gasPrice)
        }
        return route.fulfill({
          status: response.status,
          contentType: 'application/json',
          headers,
          json: rpcBody,
        })
      }
      outside.push(url.origin)
      return route.abort()
    })
    await page.exposeFunction('fixtureRequest', async ({ method, params = [] }) => {
      const signer = user.account
      if (method === 'wallet_requestPermissions') {
        assert.deepEqual(params, [{ eth_accounts: {} }])
        if (user.noPicker) throw Error('No account selector')
        if (user.chosen) user.account = user.chosen
        return []
      }
      if (method === 'eth_chainId') return numberToHex(31337)
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [signer.address]
      if (method === 'personal_sign') {
        assert.equal(getAddress(params[1]), signer.address)
        const content = hexToString(params[0])
        assert.ok(content.includes(origin) && /^blindside \| /.test(content))
        return signer.signMessage({ message: { raw: params[0] } })
      }
      if (method === 'eth_sendTransaction') {
        const [{ to, from, value, gas, data }] = params
        assert.equal(getAddress(from), a.address)
        assert.equal(signer.address, a.address)
        assert.ok([native.address, token.address, token.asset.address].includes(getAddress(to)))
        const hash = await client.sendTransaction({
          account: signer,
          to,
          data,
          gas: BigInt(gas),
          value: BigInt(value),
        })
        broadcasts.push({ hash, to })
        await mine()
        const receipt = await client.waitForTransactionReceipt({ hash, timeout: 15000 })
        assert.equal(receipt.status, 'success')
        console.log('Confirmed local wallet request', data.slice(0, 10), String(receipt.blockNumber))
        return hash
      }
      throw Error('Unsupported wallet operation: ' + method)
    })
    await page.addInitScript(() => {
      window.ethereum = { request: (q) => window.fixtureRequest(q), on() {}, removeListener() {} }
    })
    page.on('pageerror', (e) => console.error('Browser error', e.message.slice(0, 180)))
    page.on('console', (m) => {
      if (m.type() === 'error') console.error('Browser log', m.text().slice(0, 150))
    })
    page.on('response', async (r) => {
      if (r.status() >= 400) console.error('HTTP', r.status(), new URL(r.url()).pathname)
    })
    return user
  }
  try {
    const first = await open(a),
      sender = first.page
    active = sender
    if (process.env.STEALTH_WORKSPACE_TEST) {
      const pass = password()
      const assets = new Set()
      sender.on('request', (request) => {
        if (request.resourceType() === 'script')
          assets.add(new URL(request.url()).pathname.split('/').pop().split('-')[0])
      })
      await sender.goto(origin + '/app')
      await sender.getByRole('heading', { name: 'Create your account' }).waitFor()
      assert.equal(await sender.locator('nav, .market-table, .arrival, .access-close').count(), 0)
      assert.ok(
        !['Workspace', 'MarketPanel', 'AsterFunding', 'WalletView', 'WalletSession', 'History'].some((name) =>
          assets.has(name),
        ),
      )
      await fill(sender, 'Passphrase', pass)
      await button(sender, 'Show passphrase').click()
      await button(sender, 'Restore from backup').click()
      assert.equal(await sender.getByLabel('Passphrase', { exact: true }).inputValue(), '')
      assert.equal(await sender.getByLabel('Passphrase', { exact: true }).getAttribute('type'), 'password')
      await button(sender, 'Create account').click()
      assert.equal(await sender.getByLabel('Confirm passphrase').count(), 0)
      await fill(sender, 'Passphrase', pass)
      await button(sender, 'Create account').click()
      const wait = sender.waitForEvent('download')
      await button(sender, 'Download backup').click()
      const file = join(dir, 'private.json')
      const backup = await wait
      assert.match(backup.suggestedFilename(), /^blindside-wallet-[a-f0-9]{8}\.json$/)
      await backup.saveAs(file)
      await sender.locator('input[type=file]').setInputFiles(file)
      await sender.getByLabel(/Remember this account/).check()
      await fill(sender, 'Passphrase', pass)
      await button(sender, 'Verify backup').click()
      await button(sender, 'Shield BNB').waitFor()
      assert.equal(broadcasts.length, 0)
      await layout(sender, 'account-start')
      await button(sender, 'Shield BNB').click()
      await button(sender, 'Connect BNB Smart Chain wallet').click()
      await fill(sender, 'Amount', '0.60')
      await layout(sender, 'account-shield')
      await confirm(sender, 'Shield')
      await sender.locator('.account-form > details > summary').click()
      await balance(sender, '0.6')
      await sender.locator('a[href="/app"]').first().click()
      await sender.locator('.one-total').filter({ hasText: /BNB/ }).waitFor()
      await layout(sender, 'account-home')
      for (const [path, trigger, chunk] of [
        ['/perps', 'hover', 'MarketPanel'],
        ['/activity', 'focus', 'History'],
        ['/fund-perps', 'touchstart', 'AsterFunding'],
      ]) {
        const link = sender.locator('a[href="' + path + '"]').first()
        assert.ok(!assets.has(chunk), 'Unexpected eager load of ' + chunk)
        const ready = sender.waitForResponse(
          (r) =>
            new URL(r.url()).pathname.includes('/' + chunk + '-') && r.request().resourceType() === 'script',
        )
        if (trigger === 'touchstart') await link.dispatchEvent(trigger)
        else await link[trigger]()
        assert.ok((await ready).ok())
        assert.equal(sender.url(), origin + '/app')
      }
      console.log('OK small entry and hover, focus and touch loading without navigation')
      const openProfile = async (p) => {
        await p.locator('a.one-profile').click()
        await p.getByRole('heading', { name: 'Advanced' }).waitFor()
        return p.locator('code').first().innerText()
      }
      await sender.locator('a.one-profile').hover()
      await sender.evaluate(() => {
        window.sawWait = false
        window.routeObserver = new MutationObserver((changes) => {
          for (const change of changes)
            for (const el of change.addedNodes) {
              if (el instanceof Element && (el.matches('.route-wait') || el.querySelector('.route-wait')))
                window.sawWait = true
            }
        })
        window.routeObserver.observe(document.body, { childList: true, subtree: true })
      })
      const derived = await openProfile(sender)
      assert.equal(
        await sender.evaluate(() => {
          window.routeObserver.disconnect()
          return window.sawWait
        }),
        false,
        'Preloaded profile flashed a loading card',
      )
      assert.notEqual(derived, a.address)
      const delayed = Promise.withResolvers()
      first.waitForRpc = delayed.promise
      let quickTop
      try {
        await sender.locator('a[href="/app"]').first().click()
        await sender.getByText(/Checked .*Updating/).waitFor()
        assert.equal(await sender.locator('.one-total').first().innerText(), '0.60 BNB')
        await sender
          .locator('.balance-card')
          .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
        quickTop = (await sender.locator('.quick-links').boundingBox()).y
        console.log('OK cached shielded total on return while fresh RPC reads are held')
      } finally {
        first.waitForRpc = undefined
        delayed.resolve()
      }
      await sender.locator('.one-total[aria-busy="false"]').first().waitFor()
      assert.ok(
        Math.abs((await sender.locator('.quick-links').boundingBox()).y - quickTop) < 1,
        'Balance refresh moved quick actions',
      )
      await sender.locator('a[href="/fund-perps"]').first().click()
      await sender.getByText('Fund Aster perps').waitFor()
      assert.equal(
        (await sender.locator('.aster-fund code').first().innerText()).toLowerCase(),
        derived.toLowerCase(),
      )
      await layout(sender, 'account-funding')
      assert.equal(relays.length, 0)
      assert.equal(broadcasts.length, 1)
      const mobile = (await open(b, 390)).page
      active = mobile
      await mobile.goto(origin + '/app')
      await button(mobile, 'Restore from backup').click()
      await mobile.locator('input[type=file]').setInputFiles(file)
      await fill(mobile, 'Passphrase', pass)
      await button(mobile, 'Restore account').click()
      await mobile.locator('a.one-profile').waitFor()
      assert.equal(await openProfile(mobile), derived)
      await layout(mobile, 'account-profile')
      await mobile.getByRole('button', { name: /^Auto-lock/ }).click()
      await mobile.getByLabel('Auto-lock interval').selectOption('15')
      await mobile.getByRole('button', { name: /^Passphrase/ }).click()
      const changed = password()
      await fill(mobile, 'Current passphrase', pass)
      await fill(mobile, 'New passphrase', changed)
      await fill(mobile, 'Confirm new passphrase', changed)
      const updatedFile = mobile.waitForEvent('download')
      await button(mobile, 'Download new backup').click()
      await mobile.locator('input[type=file]').setInputFiles(file)
      await mobile.getByText('Choose the new backup you just downloaded.').waitFor()
      assert.ok(await button(mobile, 'Confirm change').isDisabled())
      await mobile.locator('input[type=file]').setInputFiles(await (await updatedFile).path())
      await button(mobile, 'Confirm change').click()
      await mobile.getByText(/Passphrase changed/).waitFor()
      await mobile.locator('header button[aria-label="Lock account"]').click()
      await fill(mobile, 'Passphrase', changed)
      await button(mobile, 'Sign in').click()
      assert.equal(await openProfile(mobile), derived)
      await mobile.locator('nav a[href="/perps"]').click()
      await mobile.getByText('Enable Aster trading?').waitFor()
      assert.equal(await button(mobile, 'Approve access').count(), 0)
      assert.equal(await mobile.getByLabel('Account passphrase').count(), 1)
      await layout(mobile, 'account-perps')
      await mobile.locator('.chart-controls').getByRole('button', { name: '15m', exact: true }).click()
      await mobile.setViewportSize({ width: 390, height: 560 })
      const savedTop = await mobile.evaluate(() => {
        window.scrollTo({ top: 145, behavior: 'instant' })
        return window.scrollY
      })
      assert.ok(savedTop > 0)
      // Activate without moving focus or scrolling the navbar into view.
      await mobile.locator('nav a[href="/activity"]').evaluate((link) => link.click())
      await mobile.locator('.one-filters').getByRole('button', { name: 'Payments' }).click()
      await mobile.goBack()
      await mobile.locator('.chart-controls button[aria-pressed="true"]').filter({ hasText: '15m' }).waitFor()
      await mobile.waitForFunction((top) => Math.abs(window.scrollY - top) < 1, savedTop)
      await mobile.goForward()
      await mobile
        .locator('.one-filters button[aria-pressed="true"]')
        .filter({ hasText: 'Payments' })
        .waitFor()
      await mobile.locator('nav a[href="/perps"]').click()
      await mobile.locator('.chart-controls button[aria-pressed="true"]').filter({ hasText: '15m' }).waitFor()
      await mobile.setViewportSize({ width: 390, height: 930 })
      console.log(
        'OK interval, activity filter and scroll restored across Back, Forward and in-app navigation',
      )
      await mobile.locator('a[href="/fund-perps"]').first().click()
      await until(mobile, mobile.getByText('Fund Aster perps'))
      assert.equal(relays.length, 0)
      assert.equal(broadcasts.length, 1)
      const secondUser = await open(b, 390)
      const skip = secondUser.page
      active = skip
      await skip.goto(origin + '/app')
      await skip.getByRole('heading', { name: 'Create your account' }).waitFor()
      await layout(skip, 'account-intro')
      await fill(skip, 'Passphrase', pass)
      await button(skip, 'Create account').click()
      const second = skip.waitForEvent('download')
      await button(skip, 'Download backup').click()
      await skip.locator('input[type=file]').setInputFiles(file)
      await skip.getByRole('alert').filter({ hasText: 'different account' }).waitFor()
      await skip.locator('input[type=file]').setInputFiles(await (await second).path())
      await fill(skip, 'Passphrase', password())
      await button(skip, 'Verify backup').click()
      await skip.getByRole('alert').filter({ hasText: 'Could not unlock' }).waitFor()
      assert.equal(await skip.locator('a.one-profile').count(), 0)
      await fill(skip, 'Passphrase', pass)
      await button(skip, 'Verify backup').click()
      // A slow vault read must not hold back navigation, activity or the rest of Overview.
      const gate = Promise.withResolvers()
      secondUser.waitForRpc = gate.promise
      try {
        await button(skip, 'Go to dashboard').click()
        await skip.getByRole('heading', { name: 'Recent activity' }).waitFor()
        await skip.getByRole('heading', { name: 'Perpetuals' }).waitFor()
        await skip.locator('.one-total[aria-busy=true]').waitFor()
        await button(skip, 'Hide balances').click()
        assert.equal(await skip.locator('.one-total').innerText(), '••••')
        await button(skip, 'Show balances').click()
      } finally {
        gate.resolve()
        secondUser.waitForRpc = undefined
      }
      await skip.locator('.one-total').filter({ hasText: '0.00 BNB' }).waitFor()
      await layout(skip, 'account-empty')
      await skip.getByRole('link', { name: 'Fund perps' }).click()
      await skip.getByRole('link', { name: 'Fund from private balance' }).click()
      await skip.getByRole('link', { name: 'Use a public wallet instead' }).waitFor()
      await skip.locator('nav a[href="/perps"]').click()
      await skip.getByText('Enable Aster trading?').waitFor()
      await skip.getByRole('link', { name: 'Withdraw', exact: true }).click()
      await skip.getByText('Withdraw to BNB Smart Chain').waitFor()
      assert.equal(broadcasts.length, 1)
      assert.equal(relays.length, 0)
      await skip.locator('a[href="/app"]').first().click()
      await skip.locator('a[href="/receive"]').click()
      const receive = skip.locator('.pv-field input[readonly]').first()
      await receive.waitFor()
      await skip.getByText('QR code and payment options').click()
      await skip.getByLabel(/Requested amount/).fill('0.05')
      await skip.getByText('QR code and payment options').click()
      const request = await receive.inputValue()
      assert.ok(request.startsWith(origin + '/private#pay=blindside3.'))
      await layout(skip, 'account-receive')
      active = sender
      await sender.goto(origin + '/shield?fund&market=BTC')
      await fill(sender, 'Passphrase', pass)
      await button(sender, 'Sign in').click()
      await button(sender, 'Connect BNB Smart Chain wallet').click()
      await fill(sender, 'Amount', '0.10')
      await confirm(sender, 'Shield')
      await sender.getByRole('link', { name: 'Continue to funding' }).click()
      await until(sender, sender.getByText('Fund Aster perps'))
      assert.equal(new URL(sender.url()).search, '?market=BTC')
      assert.equal(relays.length, 0)
      await sender.locator('nav a[href="/send"]').click()
      await sender.getByLabel(/Payment link or private address/).fill(request)
      assert.equal(await sender.getByLabel('Amount', { exact: true }).inputValue(), '0.05')
      await layout(sender, 'account-send')
      await sender.goto(request)
      await fill(sender, 'Passphrase', pass)
      await button(sender, 'Sign in').click()
      await sender.getByText('Payment request', { exact: true }).waitFor()
      assert.equal(await sender.getByLabel('Amount', { exact: true }).inputValue(), '0.05')
      assert.ok(await sender.getByLabel(/Payment link or private address/).evaluate((n) => n.readOnly))
      await confirm(sender, 'Send')
      await sender.locator('nav a[href="/activity"]').click()
      await button(sender, 'Payments').click()
      await sender
        .getByRole('button', { name: /^Details · Sent/ })
        .first()
        .click()
      await button(sender, 'Copy receipt link').waitFor()
      await layout(sender, 'account-activity')
      await button(sender, 'View receipt').click()
      await button(sender, 'Copy receipt link').waitFor()
      await layout(sender, 'account-receipt')
      await button(sender, 'Back to activity').click()
      await button(sender, 'Close ×').click()
      active = skip
      await skip.locator('a[href="/app"]').first().click()
      await skip.locator('.one-total').filter({ hasText: '0.05 BNB' }).waitFor()
      await skip.locator('a[href="/withdraw"]').click()
      await skip.getByLabel('Public recipient').fill(b.address)
      await fill(skip, 'Amount', '0.05')
      await layout(skip, 'account-unshield')
      await confirm(skip, 'Unshield')
      await skip.locator('a[href="/app"]').first().click()
      await skip.locator('.one-total').filter({ hasText: '0.00 BNB' }).waitFor()
      await skip.locator('.recent .event-row').filter({ hasText: 'Unshielded BNB' }).waitFor()
      assert.equal(relays.length, 2)
      console.log('OK payment link, private transfer, activity, receipt and unshield')
      assert.deepEqual(outside, [])
      console.log('OK account, backup, native shield, Aster recipient, single payment, mobile restore')
      return
    }
    await sender.goto(origin + '/private')
    await until(sender, button(sender, 'Create backup'))
    await layout(sender, '01-access')
    await create(sender, join(dir, 'a.json'))
    await layout(sender, '02-wallet')
    console.log('OK new wallet')
    await button(sender, 'Shield').click()
    await button(sender, 'Connect BNB Smart Chain wallet').click()
    await fill(sender, 'Amount', '1.25')
    await confirm(sender, 'Shield')
    await balance(sender, '1.25')
    await fill(sender, 'Amount', '0.25')
    await confirm(sender, 'Shield')
    await balance(sender, '1.5')
    assert.equal(await client.getBalance({ address: native.address }), parseEther('1.5'))
    await button(sender, 'Fund perps').click()
    await button(sender, 'Connect receiving wallet').click()
    await sender.getByText(/This account shielded funds/).waitFor()
    assert.equal(await button(sender, 'Verify receiving wallet').count(), 0)
    console.log('OK shielding account rejected without a signature')
    const second = await open(b, 390),
      recipient = second.page
    active = recipient
    await recipient.goto(origin + '/private')
    const pass = await create(recipient, join(dir, 'b.json'))
    const addr = await recipient.locator('.pv-share code').first().innerText()
    await button(recipient, 'Payment link').click()
    await recipient.getByLabel(/Requested amount/).fill('1.4')
    const link = await recipient.locator('.pv-share code').first().innerText()
    assert.ok(link.startsWith(origin + '/private#pay=') && link.includes('amount=1.4'))
    await layout(recipient, '03-request-mobile')
    active = sender
    await button(sender, 'Send').click()
    await sender.getByLabel(/Payment link or private address/).fill(link)
    await confirm(sender, 'Send')
    await balance(sender, '0.1')
    assert.equal(relays.length, 1)
    const tracked = await privacy.request('receipt', relays[0])
    assert.ok(tracked.hash)
    assert.deepEqual(await privacy.request('relay', relays[0]), tracked)
    const transfer = await client.getTransaction({ hash: tracked.hash })
    assert.equal(getAddress(transfer.from), relayer.address)
    assert.equal(transfer.value, 0n)
    await assert.rejects(client.call({ account: relayer.address, to: native.address, data: transfer.input }))
    const share = await sender.locator('.pv-share code').first().innerText()
    assert.ok(
      share.startsWith(origin + '/private#receipt=') &&
        !share.toLowerCase().includes(a.address.slice(2).toLowerCase()),
    )
    console.log('OK duplicate relay request and double-spend prevention')
    active = recipient
    await button(recipient, 'Refresh private balance').click()
    await balance(recipient, '1.4')
    await layout(recipient, '04-received-mobile')
    await text(recipient, 'Receive through a public wallet address').click()
    await button(recipient, 'Connect BNB Smart Chain wallet').click()
    await recipient.getByRole('checkbox', { name: /directory is public/ }).check()
    await button(recipient, 'Sign listing').click()
    await until(recipient, text(recipient, 'Listing published for seven days.'))
    active = sender
    await sender.getByLabel(/Payment link or private address/).fill(b.address)
    await fill(sender, 'Amount', '0.03')
    await confirm(sender, 'Send')
    await balance(sender, '0.07')
    active = recipient
    await button(recipient, 'Refresh private balance').click()
    await balance(recipient, '1.43')
    await recipient.getByRole('checkbox', { name: /directory is public/ }).check()
    await button(recipient, 'Remove listing').click()
    await until(recipient, recipient.getByText(/Listing removed/))
    assert.deepEqual(await privacy.request('lookup', { deploy: native.deploy, address: b.address }), {
      listing: null,
    })
    console.log('OK public address registration, second private delivery and removal')
    await recipient.context().close()
    const newDevice = await open(b),
      recovered = newDevice.page
    active = recovered
    await recovered.goto(share)
    await until(recovered, text(recovered, 'Vault payment verified'))
    await layout(recovered, '05-receipt')
    await recovered.goto(origin + '/private')
    await button(recovered, 'Open backup').click()
    await recovered.getByLabel('Backup file').setInputFiles(join(dir, 'b.json'))
    await fill(recovered, 'Passphrase', pass)
    await button(recovered, 'Unlock wallet').click()
    await balance(recovered, '1.43')
    assert.equal(await recovered.locator('.pv-share code').first().innerText(), addr)
    console.log('OK receipt, recovery and balance on new device')
    await button(recovered, 'Withdraw').click()
    await recovered.getByLabel('Public recipient').fill(b.address)
    await fill(recovered, 'Amount', '0.1')
    await confirm(recovered, 'Withdraw')
    await balance(recovered, '1.33')
    assert.equal(await client.getBalance({ address: b.address }), parseEther('0.0995'))
    active = sender
    await sender.getByLabel('Vault asset').selectOption(token.deploy)
    await balance(sender, '0', 'TESTUSD')
    await button(sender, 'Shield').click()
    await button(sender, 'Connect BNB Smart Chain wallet').click()
    await fill(sender, 'Amount', '2.125')
    await confirm(sender, 'Shield', 'Token allowance updated', true)
    await confirm(sender, 'Shield')
    await balance(sender, '2.125', 'TESTUSD')
    await button(sender, 'Withdraw').click()
    await sender.getByLabel('Public recipient').fill(b.address)
    await fill(sender, 'Amount', '2.125')
    await confirm(sender, 'Withdraw')
    await balance(sender, '0', 'TESTUSD')
    assert.equal(
      await client.readContract({
        address: token.asset.address,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [b.address],
      }),
      2125000n,
    )
    console.log('OK token deposit, exact allowance and full exit')
    active = recovered
    await button(recovered, 'Fund perps').click()
    newDevice.noPicker = true
    await button(recovered, 'Connect receiving wallet').click()
    await button(recovered, 'Use active account').click()
    await text(recovered, b.address).first().waitFor()
    newDevice.noPicker = false
    await button(recovered, 'Change receiving wallet').click()
    await recovered.getByText(/returned the same address/).waitFor()
    await button(recovered, 'Use active account').click()
    await recovered.getByLabel(/I control this receiving/).check()
    newDevice.chosen = payout
    await button(recovered, 'Change receiving wallet').click()
    await text(recovered, payout.address).first().waitFor()
    assert.equal(await recovered.getByLabel(/I control this receiving/).isChecked(), false)
    await fill(recovered, 'BNB for gas', '0.002')
    await recovered.getByRole('button', { name: /Use max/ }).click()
    assert.equal(await recovered.getByLabel('BNB to deposit').inputValue(), '1.32135')
    console.log('OK wallet picker, unchanged selection, manual fallback, cleared consent and maximum')
    await fill(recovered, 'BNB to deposit', '1')
    await fill(recovered, 'BNB for gas', '0.002')
    await recovered.getByLabel(/I control this receiving/).check()
    await button(recovered, 'Verify receiving wallet').click()
    await until(recovered, button(recovered, 'Review withdraw'))
    await confirm(recovered, 'Withdraw', 'Payout confirmed')
    await balance(recovered, '0.322964824120603016')
    assert.equal(await client.getBalance({ address: payout.address }), parseEther('1.002'))
    await recovered.getByRole('link', { name: 'Continue to Funding' }).click()
    await until(recovered, recovered.getByText(/Vault payout verified/))
    await button(recovered, 'Connect BNB wallet').click()
    await until(recovered, button(recovered, 'Review deposit'))
    assert.equal(await recovered.getByLabel('Amount in BNB').inputValue(), '1')
    assert.ok((await recovered.locator('.aster-fund').innerText()).includes(payout.address))
    await layout(recovered, '06-deposit')
    console.log('OK relay payout to dedicated account and Aster deposit handoff')
    assert.equal(await client.getBalance({ address: native.address }), parseEther('0.3985'))
    assert.deepEqual(outside, [])
    assert.equal(broadcasts.length, 4)
    assert.equal(relays.length, 5)
    console.log('Passed with real browser proofs on chain 31337. No external calls.')
  } catch (e) {
    if (active && !active.isClosed()) {
      await active.screenshot({ path: join(output, 'failure.png'), fullPage: true }).catch(() => {})
      const state = await active
        .locator('h1,h2,button,[role="alert"],[role="status"]')
        .allTextContents()
        .catch(() => [])
      console.error(
        'Last controls',
        state
          .map((v) => v.slice(0, 85))
          .join(' | ')
          .slice(-610),
      )
    }
    throw e
  } finally {
    await browser.close()
  }
})
