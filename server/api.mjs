import { SettlementError } from './service-error.mjs'

const prefix = '/api/stealth/'
const MAX = 4600
function limiter(limit, windowMs) {
  let calls = 0,
    last = Date.now()
  return () => {
    if (Date.now() - last >= windowMs) {
      calls = 0
      last = Date.now()
    }
    if (++calls > limit) throw new SettlementError(429, 'Service busy. Try again in a minute.')
  }
}
async function read(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new SettlementError(415, 'Expected JSON.')
  if (Number(req.headers['content-length']) > MAX) throw new SettlementError(413, 'Request too large.')
  const parts = []
  let n = 0
  for await (const chunk of req) {
    n += chunk.length
    if (n > MAX) throw new SettlementError(413, 'Request too large.')
    parts.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw new SettlementError(400, 'Invalid request.')
  }
}
export function api({ origin, additionalOrigin, privacy, markets }) {
  if (!origin || new URL(origin).origin !== origin) throw Error('Invalid service configuration.')
  // Caddy passes through the original Host. Choose only configured names and never
  // take a signature domain from the body, forwarded headers or an arbitrary Origin.
  const hosts = additionalOrigin
    ? new Map([origin, additionalOrigin].map((value) => [new URL(value).host, value]))
    : undefined
  const directoryLimit = limiter(180, 60000)
  const relayLimit = limiter(45, 60000)
  return async (req, res, next) => {
    if (!req.url?.startsWith(prefix) && next) return next()
    res.setHeader('cache-control', 'no-store')
    res.setHeader('content-type', 'application/json')
    res.setHeader('x-content-type-options', 'nosniff')
    const send = (code, data) => {
      res.statusCode = code
      res.end(JSON.stringify(data))
    }
    try {
      if (!req.url?.startsWith(prefix)) return send(404, { error: 'Service unavailable.' })
      const route = req.url.slice(prefix.length)
      const site = hosts ? hosts.get(req.headers.host?.toLowerCase()) : origin
      if (req.headers.origin && req.headers.origin !== site)
        throw new SettlementError(403, 'Unexpected origin.')
      if (req.method === 'GET' && markets) {
        if (route === 'markets/tickers') return send(200, await markets.tickers())
        if (route === 'markets/trends') return send(200, await markets.trends())
      }
      if (req.method === 'GET' && route === 'health') {
        return send(200, { ok: true, venue: 'aster', chainId: 56 })
      }
      if (privacy && route.startsWith('privacy/')) {
        if (req.method === 'GET' && route === 'privacy/status') return send(200, await privacy.availability())
        if (req.method === 'POST') {
          if (!site || req.headers.origin !== site)
            throw new SettlementError(403, 'Same-origin submission required.')
          if (route === 'privacy/relay') relayLimit()
          else directoryLimit()
          return send(200, await privacy.request(route.slice(8), await read(req), site))
        }
      }
      return send(404, { error: 'Service unavailable.' })
    } catch (e) {
      if (e instanceof SettlementError) {
        if (e.retryAfterMs) res.setHeader('retry-after', String(Math.ceil(e.retryAfterMs / 1000)))
        return send(e.status, { error: e.message, retryAfterMs: e.retryAfterMs })
      }
      return send(503, { error: 'Service unavailable.' })
    }
  }
}
