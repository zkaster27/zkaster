import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { parseManifest } from './src/privacy/manifest.ts'

const manifest = parseManifest(JSON.parse(readFileSync('src/privacy/config.json', 'utf8')))

const pages = new Set([
  '/',
  '/app',
  '/profile',
  '/contribute',
  '/wallet',
  '/activity',
  '/perps',
  '/verify',
  '/pay',
  '/settlement',
  '/funding',
])

function pageRoutes(server: ViteDevServer | PreviewServer) {
  server.middlewares.use((req, res, next) => {
    const path = req.url?.split('?')[0] ?? '/'
    const query = req.url?.slice(path.length) ?? ''
    if (path === '/app/' || (path === '/' && new URLSearchParams(query).has('external'))) {
      res.writeHead(308, { Location: '/app' + query }).end()
      return
    }
    if (path === '/' && server.config.mode !== 'simulator') req.url = '/landing.html' + query
    if (path === '/profile/') {
      res.writeHead(308, { Location: '/profile' }).end()
      return
    }
    if (path === '/mainnet' || path === '/mainnet/' || path === '/funding/' || path === '/settlement/') {
      res.writeHead(308, { Location: path === '/settlement/' ? '/settlement' : '/funding' }).end()
      return
    }
    if (
      path.startsWith('/output/') ||
      (!pages.has(path) && !path.includes('.') && !/^\/(?:@|api\/stealth\/)/.test(path))
    ) {
      res.writeHead(404).end()
      return
    }
    next()
  })
}
export default defineConfig(({ mode, command }) => {
  const enabled = !!manifest.vaults.length || (mode === 'rehearsal' && command === 'serve')
  for (const path of ['/private', '/shield', '/send', '/receive', '/withdraw', '/fund-perps']) pages.add(path)
  return {
    define: { 'import.meta.env.STEALTH_PRIVATE': JSON.stringify(enabled) },
    plugins: [
      react(),
      {
        name: 'vault-availability',
        transformIndexHtml(html) {
          if (!enabled) return html
          return html.replace(
            'Private payments are coming to BNB Smart Chain. Current transfers are public.',
            'Shield BNB and pay privately. Deposits and withdrawals are public.',
          )
        },
      },
      {
        name: 'stealth-public-assets',
        apply: 'build',
        generateBundle(_, bundle) {
          for (const part of Object.values(bundle)) {
            if (part.type !== 'chunk') continue
            if (
              Object.keys(part.modules).some((file) =>
                /\/src\/(App\.tsx|storage\.ts|ledger\.ts|Wallet\.tsx|Payments\.tsx|Perps\.tsx|proof\/.*)$/.test(
                  file,
                ),
              ) ||
              /demo wallet|local demo|paper trading|opening demo deposit|simulated settlement|13,325\.31|testnet-rpc\./i.test(
                part.code,
              )
            )
              this.error('The public build included a development module or fixture.')
          }

          this.emitFile({
            type: 'asset',
            fileName: 'blindside.svg',
            source: readFileSync('public/blindside.svg'),
          })
          const round = readFileSync('public/ceremony/round-1.zkey')
          if (
            createHash('sha256').update(round).digest('hex') !==
            'ebc1bfa1fa32ff19aa8327d8820791a87718310ad0359a53ac917a885a59fe4c'
          )
            this.error('Unexpected contribution input')
          this.emitFile({ type: 'asset', fileName: 'ceremony/round-1.zkey', source: round })
          if (manifest.artifacts) {
            const files = [
              ['wasm', 'vault.wasm'],
              ['zkey', 'vault.zkey'],
              ['vkey', 'verification-key.json'],
            ] as const
            for (const [type, name] of files) {
              const pin = manifest.artifacts[type]
              const source = readFileSync('public/privacy-assets/' + name)
              if (
                source.length !== pin.bytes ||
                createHash('sha256').update(source).digest('hex') !== pin.sha256
              )
                this.error('Unexpected privacy proof file: ' + name)
              this.emitFile({ type: 'asset', fileName: 'privacy-assets/' + name, source })
              // Caddy makes only /assets/* immutable. Keep the legacy path
              // revalidated for clients which are already open during rollout.
              this.emitFile({ type: 'asset', fileName: 'assets/proofs/' + pin.sha256 + '/' + name, source })
            }
          }
        },
      },
      { name: 'stealth-pages', configureServer: pageRoutes, configurePreviewServer: pageRoutes },
    ],
    build: { copyPublicDir: false, rolldownOptions: { input: ['index.html', 'landing.html'] } },
    worker: { format: 'es' },
    server: { host: '127.0.0.1' },
    preview: { host: '127.0.0.1' },
  }
})
