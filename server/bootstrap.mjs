// Railway mounts /data as root. Initialize only our own state subdirectory
// before importing application code, then drop all supplementary groups.
import { chmodSync, chownSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'

process.umask(0o077)
const state = process.env.STEALTH_STATE_DIR
if (process.env.RAILWAY_ENVIRONMENT_ID && state) {
  const mounted = readFileSync('/proc/self/mountinfo', 'utf8')
    .split('\n')
    .some((line) => line.split(' ')[4] === '/data')
  if (state !== '/data/stealth' || process.env.RAILWAY_VOLUME_MOUNT_PATH !== '/data' || !mounted)
    throw Error('Expected the persistent data volume at /data.')
}
if (process.getuid?.() === 0) {
  if (state) {
    if (state !== '/data/stealth' || !lstatSync('/data').isDirectory())
      throw Error('Unexpected container storage path.')
    mkdirSync(state, { recursive: true, mode: 0o700 })
    if (!lstatSync(state).isDirectory()) throw Error('Invalid state directory.')
    chownSync(state, 1000, 1000)
    chmodSync(state, 0o700)
  }
  process.setgroups([])
  process.setgid('node')
  process.setuid('node')
  if (process.getuid() !== 1000 || process.getgid() !== 1000) throw Error('Unexpected app user.')
}
await import('./start.mjs')
