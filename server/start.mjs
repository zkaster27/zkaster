import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createService } from './service.mjs'
import { privacyOptions } from './privacy.mjs'

process.umask(0o077)
const origin =
  process.env.STEALTH_ORIGIN ||
  (process.env.RAILWAY_PUBLIC_DOMAIN && 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN)
if (!origin || !origin.startsWith('https://') || new URL(origin).origin !== origin)
  throw Error('Set STEALTH_ORIGIN to the public HTTPS site origin.')
let service
try {
  const privacy = privacyOptions(process.env)
  delete process.env.STEALTH_PRIVACY_RELAY_KEY
  if (process.env.STEALTH_PRIVACY_RELAY_MODE === 'standby')
    console.log('Stealth relay wallet verified. Signing disabled.')
  service = await createService({
    origin,
    additionalOrigin: process.env.STEALTH_ADDITIONAL_ORIGIN || undefined,
    folder: process.env.STEALTH_STATE_DIR,
    privacyOptions: privacy,
  })
} catch {
  console.error('Stealth could not start. Check the origin, privacy configuration and state folder.')
  process.exit(1)
}
const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, service.handler)
server.listen(9090, '127.0.0.1', () => {
  const web = spawn('caddy', ['run', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'], {
    stdio: 'inherit',
    env: { PORT: process.env.PORT || '8080', PATH: process.env.PATH, HOME: '/tmp' },
  })
  const stop = () => web.kill('SIGTERM')
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  web.once('exit', (code) => {
    server.close(() => {
      service.close()
      process.exit(code ?? 1)
    })
  })
})
