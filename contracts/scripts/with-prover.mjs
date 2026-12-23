import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))

// Load the same TypeScript proof entry point as the app without listening on a port.
export async function withSsr(action) {
  const server = await createServer({
    configFile: false,
    envDir: false,
    cacheDir: 'contracts/cache/vite',
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
    appType: 'custom',
  })
  try {
    return await action(server)
  } finally {
    await server.close()
  }
}

export async function withProver(action) {
  return withSsr(async (server) => action(await server.ssrLoadModule('/src/proof/index.ts')))
}
