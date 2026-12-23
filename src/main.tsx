import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/manrope'
import './style.css'
import './brand.css'
import { Entry } from './account/Entry'
import { isWorkspace } from './account/routes'

const root = createRoot(document.getElementById('root')!)
const simulator = import.meta.env.DEV && import.meta.env.MODE === 'simulator'
const legacyLink =
  location.pathname === '/pay' || (location.pathname === '/verify' && !!(location.hash || location.search))
if (location.pathname === '/contribute') {
  void import('./contribute/Contribute').then(({ default: Contribute }) => root.render(<Contribute />))
} else if (simulator) {
  void import('./App').then(({ default: Simulator }) => root.render(<Simulator />))
} else if (
  !legacyLink &&
  isWorkspace(location) &&
  (location.pathname !== '/private' || import.meta.env.STEALTH_PRIVATE)
) {
  root.render(<Entry />)
} else {
  // Never pass an earlier payment request or proof into an actual wallet flow.
  if (legacyLink) history.replaceState(null, '', location.pathname)
  void import('./live/Site').then(({ default: Site }) => root.render(<Site retired={legacyLink} />))
}
