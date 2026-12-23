import { webkit, chromium } from 'playwright'
import { preview } from 'vite'
import { mkdir, readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { keccak256 } from 'viem'
import assert from 'node:assert/strict'
import { hostedOrigin } from './hosted-origin.mjs'
const hosted = process.argv.includes('--hosted')
const origin = hosted ? hostedOrigin() : 'http://127.0.0.1:5283'
const server = hosted ? null : await preview({ preview: { host: '127.0.0.1', port: 5283, strictPort: true } })
const folder = 'output/contribution-tests/' + (hosted ? 'hosted' : 'local')
await mkdir(folder, { recursive: true })
const seen = new Set()
try {
  for (const engine of [webkit, chromium]) {
    const browser = await engine
      .launch(engine === chromium ? { channel: 'chrome' } : {})
      .catch(() => engine.launch())
    try {
      const p = await browser.newPage({
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
        acceptDownloads: true,
      })
      const path = folder + '/' + engine.name()
      const unexpected = []
      p.on('request', (req) => {
        if (req.method() !== 'GET' || (!req.url().startsWith(origin + '/') && !req.url().startsWith('blob:')))
          unexpected.push(req.method())
      })
      p.on('pageerror', (err) => console.log(err.message))
      await p.goto(origin + '/contribute')
      p.setDefaultTimeout(45000)
      const status = p.locator('[role=status]')
      await p
        .getByText(/Round 1 verified|Contribution interrupted/)
        .first()
        .waitFor()
      assert.equal(await status.innerText(), 'Round 1 verified')
      await p.screenshot({ path: path + '.png', fullPage: true })
      await p.context().setOffline(true)
      await p.getByRole('button', { name: 'Contribute', exact: true }).click()
      await p
        .getByText(/Contribution ready|Contribution interrupted/)
        .first()
        .waitFor()
      assert.equal(await status.innerText(), 'Contribution ready')
      await p.screenshot({ path: path + '-done.png', fullPage: true })
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 375)
      const [file] = await Promise.all([p.waitForEvent('download'), p.getByText(/Download ZIP/).click()])
      await file.saveAs(path + '.zip')
      const zip = unzipSync(await readFile(path + '.zip'))
      assert.deepEqual(Object.keys(zip).sort(), ['round-2.json', 'round-2.zkey'])
      const record = JSON.parse(new TextDecoder().decode(zip['round-2.json']))
      assert.equal(record.transcriptHash, keccak256(zip['round-2.zkey']))
      assert.equal(record.contributions.length, 2)
      assert(!seen.has(record.transcriptHash))
      seen.add(record.transcriptHash)
      assert.deepEqual(unexpected, [])
      console.log(engine.name(), 'offline contribution downloaded and checked')
    } finally {
      await browser.close()
    }
  }
} finally {
  await server?.close()
}
