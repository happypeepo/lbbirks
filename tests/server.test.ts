import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { io } from 'socket.io-client'
import { SOCKET_PATH } from '../packages/shared/protocol.ts'
import { createApp } from '../apps/server/src/app.ts'

test('health and simultaneous clients agree on game configuration', {timeout:8000}, async t => {
  const server = createApp()
  const url = await server.listen({port:0,host:'127.0.0.1'})
  const clients = [0,1].map(() => io(url,{forceNew:true,path:SOCKET_PATH,transports:['websocket'], autoConnect:false}))
  t.after(async () => {
    clients.forEach(c => c.close())
    await server.close()
  })
  const expected = {categories:345,tickMs:500}
  assert.deepEqual((await server.inject('/health')).json(),{ok:true,...expected})
  await Promise.all(clients.map(async c => {
    const config = new Promise(resolve => c.once('config', resolve))
    c.connect()
    assert.deepEqual(await config,expected)
  }))
})

test('Vercel sends the address Socket.IO connects to, trailing slash included, to the room server', () => {
  const { rewrites } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  const rule = rewrites.find((r: { destination: string }) => r.destination === '/api/socket-io')
  assert.match(`${SOCKET_PATH}/`, new RegExp(`^${rule.source}$`))
})
