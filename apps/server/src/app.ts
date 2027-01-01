import Fastify from 'fastify'
import { Server } from 'socket.io'
import { categories, tickMs } from '../../../packages/shared/game.ts'

export function createApp() {
  const app = Fastify()
  const io = new Server(app.server, { serveClient: false })
  const config = { categories: categories.length, tickMs }
  app.get('/health', async () => ({ ok: true, ...config }))
  io.on('connection', socket => socket.emit('config', config))
  app.addHook('preClose', async () => { io.disconnectSockets(true) })
  app.addHook('onClose', async () => { await io.close() })
  return app
}
