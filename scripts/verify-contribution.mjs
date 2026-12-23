// Verify a mobile ZIP against a separate copy. Never promote a test contribution.
import assert from 'node:assert/strict'
import { readFile, writeFile, copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { unzipSync } from 'fflate'
import { inspectRound } from './ceremony.mjs'
const [candidate, archive] = process.argv.slice(2)
assert(candidate && archive, 'Provide the original round directory and the ZIP file')
assert((await stat(archive)).size < 8_000_000)
const sizes = { 'round-2.json': 4096, 'round-2.zkey': 7_251_000 }
const names = new Set()
const files = unzipSync(await readFile(archive), {
  filter: ({ name, originalSize, compression }) => {
    assert(Object.hasOwn(sizes, name) && !names.has(name) && compression === 0 && originalSize <= sizes[name])
    names.add(name)
    return true
  },
})
assert.equal(names.size, 2)
const previous = JSON.parse(
  await readFile(new URL('../src/contribute/round-1.json', import.meta.url), 'utf8'),
)
const record = JSON.parse(new TextDecoder().decode(files['round-2.json']))
assert.equal(record.contributions.length, 2)
assert.deepEqual(record.contributions[0], previous.contributions[0])
const temp = await mkdtemp(join(tmpdir(), 'stealth-verify-'))
try {
  await Promise.all(
    ['genesis.zkey', 'round-1.zkey', 'phase1.ptau', 'vault.r1cs', 'vault.wasm'].map((file) =>
      copyFile(join(candidate, file), join(temp, file)),
    ),
  )
  await writeFile(join(temp, 'round-2.zkey'), files['round-2.zkey'], { flag: 'wx' })
  const checked = await inspectRound(temp)
  assert.deepEqual(checked, record)
  console.log(
    'Verified round 2 against circuit and first contribution. No files installed.',
    checked.transcriptHash,
  )
} finally {
  await rm(temp, { recursive: true, force: true })
}
