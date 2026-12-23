import config from './config.json'
import { parseManifest } from './manifest'
export const rehearsal =
  import.meta.env.DEV &&
  import.meta.env.MODE === 'rehearsal' &&
  typeof location !== 'undefined' &&
  location.protocol === 'http:' &&
  location.hostname === '127.0.0.1'
export const manifest = parseManifest(config, rehearsal)
export const enabled = manifest.vaults.length > 0
