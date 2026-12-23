// Never accepts credentials. The only network operation is reading BNB Smart Chain with audit.
import { readFileSync } from 'node:fs'
import { openRevenueJournal, prepareClaim } from '../server/revenue-claims.mjs'
import { auditRevenue } from '../server/revenue-audit.mjs'
process.umask(0o077)
const json = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw Error('Could not read a required JSON input.')
  }
}
const [command, configPath, inputPath, journalPath, ...extra] = process.argv.slice(2)
const print = (result) =>
  console.log(JSON.stringify(result, (_, value) => (typeof value === 'bigint' ? value.toString() : value), 2))
let journal
try {
  if (
    !configPath ||
    !inputPath ||
    extra.length ||
    !['init', 'prepare', 'record', 'audit'].includes(command) ||
    (['prepare', 'init'].includes(command)
      ? journalPath !== undefined
      : !journalPath || journalPath === ':memory:') ||
    (command === 'init' && inputPath === ':memory:')
  ) {
    throw Error(
      'Use init CONFIG JOURNAL, prepare CONFIG CLAIM, record CONFIG CLAIM JOURNAL, or audit CONFIG CHECKPOINT JOURNAL.',
    )
  }
  const config = json(configPath)
  const input = command === 'init' ? null : json(inputPath)
  if (command === 'init') {
    journal = openRevenueJournal(config, inputPath)
    print({ scope: journal.scope, recorded: journal.list().length })
  } else if (command === 'prepare') print(prepareClaim(config, input))
  else {
    journal = openRevenueJournal(config, journalPath, command === 'audit')
    print(command === 'record' ? journal.record(input) : await auditRevenue(config, journal.list(), input))
  }
} catch (err) {
  console.error(err.shortMessage ?? err.message)
  process.exitCode = 1
} finally {
  journal?.close()
}
