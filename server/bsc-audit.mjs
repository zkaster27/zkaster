// Operator-only reads. No browser, relay or transaction preparation uses the archive setting.
import { createPublicClient, http } from 'viem'
import { bscTransport } from '../src/privacy/rpc.ts'

export function auditClient(archive = process.env.BSC_ARCHIVE_RPC_URL) {
  const options = {
    retryCount: 0,
    timeout: 20000,
    fetchOptions: {
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    },
  }
  if (archive) {
    const url = URL.parse(archive)
    if (url?.protocol !== 'https:' || url.username || url.password || url.hash)
      throw Error('Use an HTTPS BSC archive RPC URL without user info or a fragment.')
  }
  return createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: archive ? http(archive, options) : bscTransport(options),
  })
}
