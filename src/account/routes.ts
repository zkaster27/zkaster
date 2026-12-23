export const pages = [
  '/app',
  '/shield',
  '/withdraw',
  '/send',
  '/receive',
  '/fund-perps',
  '/perps',
  '/activity',
  '/profile',
]
export function isWorkspace(url: Pick<Location, 'pathname' | 'search' | 'hash'>) {
  return (
    !new URLSearchParams(url.search).has('external') &&
    (pages.includes(url.pathname) || (url.pathname === '/private' && url.hash.startsWith('#pay=')))
  )
}
