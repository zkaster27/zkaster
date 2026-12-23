import { api } from './api.mjs'
import { createPrivacy } from './privacy.mjs'
import { createMarketFeed } from './markets.mjs'

export function createService({ origin, additionalOrigin, folder, privacyOptions }) {
  if (additionalOrigin !== undefined) {
    for (const value of [origin, additionalOrigin]) {
      if (
        typeof value !== 'string' ||
        !/^https:\/\/[a-z0-9.-]+$/.test(value) ||
        new URL(value).origin !== value ||
        value.endsWith('.')
      )
        throw Error('Expected exact HTTPS site origins.')
    }
    if (origin === additionalOrigin) throw Error('Expected distinct site origins.')
  }
  const privacy = privacyOptions ? createPrivacy({ ...privacyOptions, origin, folder }) : undefined
  return {
    handler: api({ origin, additionalOrigin, privacy, markets: createMarketFeed() }),
    close() {
      privacy?.close()
    },
  }
}
