// Use exactly the same BN254 round parameters as the browser's poseidon-lite 0.3.0 (MIT).
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const base = dirname(require.resolve('poseidon-lite'))
const constants = require(join(base, 'constants/2.js')).default
const hex = (x) => Buffer.from(x, 'base64').toString('hex').padStart(64, '0')
assert.equal(constants.C.length, 65 * 3)
assert.equal(constants.M.flat().length, 9)
const values = constants.M.map((row, i) =>
  row.map((entry, j) => '    uint256 internal constant M' + i + j + ' = 0x' + hex(entry) + ';').join('\n'),
).join('\n')
const path = fileURLToPath(new URL('../src/generated/PoseidonConstants.sol', import.meta.url))
writeFileSync(
  path,
  `// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Generated from the BN254 parameters supplied by poseidon-lite. See build-poseidon.mjs.
library PoseidonConstants {
    bytes internal constant ROUNDS = hex"${constants.C.map(hex).join('')}";
${values}
}
`,
)
