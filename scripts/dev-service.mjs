import { createServer } from 'vite'
import { createService } from '../server/service.mjs'
const origin = 'http://127.0.0.1:5173'
const service = createService({ origin })
const server = await createServer({
  mode: process.argv.includes('--wallet-demo') ? 'simulator' : 'development',
  plugins: [
    {
      name: 'stealth-api',
      configureServer(s) {
        s.middlewares.use(service.handler)
      },
    },
  ],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
})
await server.listen()
server.printUrls()
