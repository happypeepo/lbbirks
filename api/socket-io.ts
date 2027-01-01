import { createApp } from '../apps/server/src/app.ts'

// Vercel spreads one room's players over several instances, so memory-only rooms would silently split.
const url = process.env.REDIS_URL
if (!url) throw new Error('REDIS_URL is missing. Connect a Redis database to this Vercel project.')

// Previews must never touch live rooms, even if both are given the same database.
const app = createApp({ redis: { url, prefix: `lbbirks:${process.env.VERCEL_ENV ?? 'development'}` } })
await app.ready()

export default app.server
