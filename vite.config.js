import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolveRedditShareUrl } from './api/resolve-link.js'
import { fetchMediaProxy } from './api/proxy-media.js'

function localApiDevPlugin() {
  return {
    name: 'rosint0x-local-api',
    configureServer(server) {
      server.middlewares.use('/api/resolve-link', async (req, res) => {
        const parsed = new URL(req.url || '/', 'http://localhost')
        const result = await resolveRedditShareUrl(parsed.searchParams.get('url'))
        res.statusCode = result.status
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify(result.body))
      })
      server.middlewares.use('/api/proxy-media', async (req, res) => {
        const parsed = new URL(req.url || '/', 'http://localhost')
        const result = await fetchMediaProxy(parsed.searchParams.get('url'))
        res.statusCode = result.status
        res.setHeader('Content-Type', result.contentType)
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Cache-Control', result.status === 200 ? 'public, max-age=86400' : 'no-store')
        res.end(result.body)
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), localApiDevPlugin()],
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
})
