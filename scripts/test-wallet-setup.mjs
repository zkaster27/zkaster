import assert from 'node:assert/strict'
import { hostedOrigin } from './hosted-origin.mjs'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { preview } from 'vite'
import release from '../src/privacy/config.json' with { type: 'json' }
if (release.vaults.length) throw Error('Use the active vault browser suite for this configuration.')
const hosted = process.argv.includes('--hosted')
const origin = hosted ? hostedOrigin() : 'http://127.0.0.1:5274'
const server = hosted ? null : await preview({ preview: { host: '127.0.0.1', port: 5274, strictPort: true } })
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())
const errors = []
async function open() {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } })
  page.setDefaultTimeout(8000)
  page.on('pageerror', () => errors.push('render error'))
  await page.route('**/*', (r) => {
    const req = r.request()
    if (new URL(req.url()).origin === origin && req.method() === 'GET' && !req.url().includes('/api/'))
      return r.continue()
    errors.push('Unexpected network request')
    return r.abort()
  })
  await page.goto(origin + '/private')
  return page
}
try {
  const pass = randomUUID()
  const p = await open()
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
  const fields = p.locator('form input[type=password]')
  await fields.first().waitFor()
  for (const field of await fields.all()) await field.fill(pass)
  await click(p, 'Create backup')
  const file = p.waitForEvent('download')
  await click(p, 'Download backup')
  const backup = await (await file).path()
  await p.locator('input[type=checkbox]').first().check()
  await p.locator('input[type=password]').fill(pass)
  await click(p, 'Verify backup')
  await p.getByText('Backup verified', { exact: true }).waitFor()
  assert.equal(await p.evaluate(() => localStorage.length + sessionStorage.length), 0)
  const other = await open()
  await click(other, 'Open backup')
  await other.locator('input[type=file]').setInputFiles(backup)
  await other.locator('input[type=password]').fill(randomUUID())
  await click(other, 'Verify backup')
  await other.locator('form [role=alert]').waitFor()
  await other.locator('input[type=password]').fill(pass)
  await click(other, 'Verify backup')
  await other.getByText('Backup verified', { exact: true }).waitFor()
  for (const path of ['/shield', '/send', '/receive', '/withdraw', '/fund-perps']) {
    await p.goto(origin + path + '?external')
    await p.locator('.setup-result .pv-notice').waitFor()
    assert.equal(await p.locator('main input,main button,main form').count(), 0)
  }
  await p.goto(origin + '/private#pay=invalid')
  await p.getByText('Link unavailable', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Backup creation, verification, wrong passphrase, separate browser recovery and inactive vault routes passed.',
  )
} finally {
  await browser.close()
  await server?.close()
}
