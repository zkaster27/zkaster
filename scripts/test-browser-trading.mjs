// A disposable browser and signer. No request to the venue leaves Playwright.
import { chromium } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import { recoverTypedDataAddress, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { publicMarket } from './aster-fixture.mjs'
const account = privateKeyToAccount(generatePrivateKey())
const origin = 'http://127.0.0.1:5219'
const host = await preview({ preview: { host: '127.0.0.1', port: 5219, strictPort: true } })
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())
const page = await browser.newPage({ serviceWorkers: 'block' })
page.setDefaultTimeout(10000)
const errors = [],
  writes = []
let payout,
  signer,
  order,
  signatures = 0
try {
  page.on('pageerror', (error) => errors.push(error.message))
  await page.routeWebSocket('**/*', (s) => s.close())
  await page.exposeFunction('fixtureSign', async ([address, payload]) => {
    assert.equal(address, account.address)
    const data = JSON.parse(payload)
    assert.equal(data.domain.chainId, 56)
    if (data.primaryType === 'Action') {
      payout = data
      assert.equal(data.message.destination, account.address)
      assert.equal(data.message['destination Chain'], 'BSC')
    } else if (signatures === 1)
      assert.match(data.message.msg, /canPerpTrade=false&canWithdraw=true&ipWhitelist=192\.0\.2\.1$/)
    else
      assert.match(data.message.msg, /canSpotTrade=false&canPerpTrade=true&canWithdraw=false&ipWhitelist=$/)
    signatures++
    return account.signTypedData(data)
  })
  await page.addInitScript((owner) => {
    window.ethereum = {
      on() {},
      removeListener() {},
      async request({ method, params }) {
        if (['eth_requestAccounts', 'eth_accounts'].includes(method)) return [owner]
        if (method === 'eth_chainId') return '0x38'
        if (method === 'eth_signTypedData_v4') return window.fixtureSign(params)
        throw Error('Unexpected wallet call ' + method)
      },
    }
  }, account.address)
  await page.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url())
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': '*',
    }
    const send = (json) => route.fulfill({ headers, json })
    try {
      if (u.origin === origin && req.method() === 'GET') return route.continue()
      if (u.origin === 'https://api.ipify.org') return send({ ip: '192.0.2.1' })
      if (u.origin === 'https://www.asterdex.com')
        return send({
          success: true,
          data: u.pathname.endsWith('/assets')
            ? [{ name: 'BNB', decimals: 18, chainId: 56, network: 'EVM' }]
            : { gasCost: 0.00023 },
        })
      assert.equal(u.origin, 'https://fapi.asterdex.com')
      if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
      const publicData = publicMarket(u)
      if (publicData && req.method() === 'GET') return send(publicData)
      const action = req.method() + ' ' + u.pathname.slice('/fapi/v3/'.length)
      const params = new URLSearchParams(req.postData() ?? u.searchParams)
      const signature = params.get('signature')
      params.delete('signature')
      const p = Object.fromEntries(params)
      const register = action === 'POST registerAndApproveAgent'
      const address = await recoverTypedDataAddress({
        domain: {
          name: 'AsterSignTransaction',
          version: '1',
          chainId: register ? 56 : 1666,
          verifyingContract: zeroAddress,
        },
        primaryType: 'Message',
        types: { Message: [{ name: 'msg', type: 'string' }] },
        message: { msg: params.toString() },
        signature,
      })
      assert.equal(p.user, account.address)
      if (register) {
        assert.equal(address, account.address)
        assert.equal(p.canWithdraw, signatures === 1 ? 'false' : 'true')
        signer = p.agentAddress
        return send({ code: 200 })
      }
      assert.equal(signer, address)
      assert.equal(p.signer, signer)
      switch (action) {
        case 'POST aster/user-withdraw-info':
          return send({ balances: { BNB: { chainBalances: { 56: { perpMaxWithdrawAmount: '2' } } } } })
        case 'POST aster/deposit-withdraw-history':
          return send([])
        case 'POST aster/user-withdraw':
          assert.equal(
            await recoverTypedDataAddress({ ...payout, signature: p.userSignature }),
            account.address,
          )
          assert.equal(p.userNonce, payout.message.nonce)
          assert.deepEqual(
            [p.chainId, p.amount, p.asset, p.receiver, p.fee],
            ['56', '1', 'BNB', account.address, '0.00023'],
          )
          writes.push(action)
          return send({ withdrawId: '123' })
        case 'GET account':
          return send({
            availableBalance: '100',
            totalMarginBalance: '100',
            totalInitialMargin: '0',
            totalMaintMargin: '0',
            canTrade: true,
          })
        case 'GET positionRisk':
          return send([
            { symbol: 'BNBUSDT', marginType: 'cross', positionSide: 'BOTH', leverage: '3', positionAmt: '0' },
          ])
        case 'GET positionSide/dual':
          return send({ dualSidePosition: false })
        case 'GET leverageBrackets':
          return send({ symbol: 'BNBUSDT', brackets: [{ initialLeverage: 10 }] })
        case 'GET openOrders':
          return send(order ? [order] : [])
        case 'GET userTrades':
          return send([])
        case 'POST order':
          assert.equal(p.symbol, 'BNBUSDT')
          assert.equal(p.quantity, '0.1')
          assert.equal(p.price, '449')
          assert.equal(p.timeInForce, 'GTC')
          writes.push(action)
          order = {
            symbol: p.symbol,
            orderId: '1234567890123456789',
            time: Date.now(),
            side: p.side,
            origQty: p.quantity,
            executedQty: '0',
            price: p.price,
            type: 'LIMIT',
            reduceOnly: false,
            clientOrderId: p.newClientOrderId,
            status: 'NEW',
          }
          return send(order)
        case 'DELETE order': {
          assert.equal(p.orderId, order.orderId)
          const cancelled = { ...order, status: 'CANCELED' }
          writes.push(action)
          order = undefined
          return send(cancelled)
        }
        default:
          throw Error('Unexpected Aster endpoint ' + action)
      }
    } catch (error) {
      errors.push(error.message)
      return route.abort()
    }
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(origin + '/perps?external')
  await button('Connect trading wallet').click()
  await button('Enable Aster trading').waitFor()
  assert.equal(signatures, 0)
  await button('Enable Aster trading').click()
  await page.getByText('100 USDT', { exact: true }).first().waitFor()
  await button('Limit').click()
  await button('Buy / Long').click()
  await page.getByLabel('Size (BNB)', { exact: true }).fill('0.1')
  await page.getByLabel('Limit price (USDT)').fill('449')
  await button('Continue to review').click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  assert.match(await dialog.innerText(), /Aster · BNB-USDT/)
  assert.deepEqual(writes, [])
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: /Sign order/ }).click()
  await page.getByText('Resting order', { exact: true }).waitFor()
  await button('Review cancellation').click()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: /Sign cancellation/ }).click()
  await page.getByText('Cancelled', { exact: true }).waitFor()
  assert.deepEqual(writes, ['POST order', 'DELETE order'])
  assert.equal(signatures, 1)
  await button('Forget trading key in this tab').click()
  await button('Enable Aster trading').waitFor()
  await page.goto(origin + '/funding?direction=return')
  await button('Connect trading wallet').click()
  await button('Load withdrawal balances').click()
  await page.getByLabel('Withdrawal amount').fill('1')
  await page.getByLabel('BNB Smart Chain recipient').fill(account.address)
  await button('Review withdrawal').click()
  await page.getByText('Withdrawal fee · 0.00023 BNB').waitFor()
  assert.equal(writes.length, 2)
  await button('Confirm withdrawal').click()
  await page.getByText('Withdrawal submitted · 123').waitFor()
  assert.equal(signatures, 3)
  assert.deepEqual(writes, ['POST order', 'DELETE order', 'POST aster/user-withdraw'])
  assert.deepEqual(errors, [])
  console.log(
    'Verified Aster trading permission, API signatures, limit review, submit, cancellation and local key removal offline.',
  )
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(-550))
  throw error
} finally {
  await browser.close()
  await host.close()
}
