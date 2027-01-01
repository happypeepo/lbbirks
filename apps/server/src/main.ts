import { createApp } from './app.ts'

const redisUrl = process.env.REDIS_URL
const app = createApp(redisUrl ? { redis: { url: redisUrl, prefix: 'lbbirks:local' } } : {})
const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 3001)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().finally(() => process.exit(0))
  })
}

console.log(await app.listen({ host, port }))
