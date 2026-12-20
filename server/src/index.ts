import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import express from 'express'
import helmet from 'helmet'
import { Server } from 'socket.io'
import type { FromClient, FromServer } from '../../shared/signaling.js'
import { configuration } from './config.js'
import { registerSessions } from './sessions.js'

export function createApp(env = process.env) {
  const config = configuration(env)
  const app = express()
  app.disable('x-powered-by')
  if (config.trustProxy) app.set('trust proxy', 1)
  app.use(
    helmet({
      strictTransportSecurity: config.production,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: [
            "'self'",
            ...config.origins.map((origin) => origin.replace(/^http/, 'ws')),
          ],
          upgradeInsecureRequests: config.production ? [] : null,
        },
      },
    }),
  )
  app.use((req, res, next) => {
    if (config.production && !req.secure) {
      res.status(400).send('HTTPS required')
      return
    }
    next()
  })
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))
  app.get('/robots.txt', (_req, res) => {
    res
      .type('text')
      .send(
        `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /socket.io/\n${config.publicOrigin ? `Sitemap: ${config.publicOrigin}/sitemap.xml\n` : ''}`,
      )
  })
  const pages = ['/', '/how', '/features', '/privacy', '/faq', '/contact']
  app.get('/sitemap.xml', (_req, res) => {
    if (!config.publicOrigin) return res.sendStatus(404)
    res
      .type('xml')
      .send(
        `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((page) => `<url><loc>${config.publicOrigin}${page}</loc></url>`).join('')}</urlset>`,
      )
  })
  const client = resolve('dist/client')
  if (existsSync(resolve(client, 'index.html'))) {
    app.use(express.static(client, { index: false }))
    app.get(pages, (_req, res) => res.sendFile(resolve(client, 'index.html')))
  }

  const server = createServer(app)
  const io = new Server<FromClient, FromServer>(server, {
    serveClient: false,
    transports: ['websocket'],
    maxHttpBufferSize: 64 * 1024,
    perMessageDeflate: false,
    allowRequest: (req, callback) => {
      const origin = req.headers.origin
      const secure =
        config.trustProxy && req.headers['x-forwarded-proto'] === 'https'
      callback(
        null,
        !!origin &&
          config.origins.includes(origin) &&
          (!config.production || secure),
      )
    },
  })
  registerSessions(io, config)
  return { server, io, config }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { server, config } = createApp()
  server.listen(config.port, config.bindHost, () =>
    console.log(`z-drop signaling listening on port ${config.port}`),
  )
}
