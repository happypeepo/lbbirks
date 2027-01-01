#!/usr/bin/env node
// Plays whole Classic matches over real sockets and measures what they cost the server.
// How to run it and how to read it: docs/multiplayer-scale.md
import { fork, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import os from 'node:os'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createClient } from 'redis'
import { createApp } from '../apps/server/src/app.ts'
import { RoomStore } from '../apps/web/src/networking/roomStore.ts'
import { categories, tickMs } from '../packages/shared/game.ts'
import { MAX_PLAYERS } from '../packages/shared/state.ts'

const REDIS_PORT = 6490
const REDIS_SERVERS = 2
const CLIENT_PROCESSES = 6
const LAG_RESOLUTION_MS = 10
// A drawing for the results gallery: 12 strokes of 12 points, about 1 KB.
const SKETCH = Array.from({ length: 12 }, (_, s) => ({
  tool: 'pen', width: 10, color: '#111827', points: Array.from({ length: 24 }, (_, i) => (s * 37 + i * 19) % 512),
}))
// Upstash does not bill these: https://upstash.com/pricing/redis
const UNBILLED = new Set(['auth', 'hello', 'select', 'command', 'config', 'info', 'ping', 'reset', 'quit'])

const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0
const sum = values => values.reduce((a, b) => a + b, 0)
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i)

/** Event-loop lag. Node records the whole gap between two timer ticks, so the planned gap is taken off. */
function lagMeter() {
  const histogram = monitorEventLoopDelay({ resolution: LAG_RESOLUTION_MS })
  histogram.enable()
  const ms = ns => Math.max(0, ns / 1e6 - LAG_RESOLUTION_MS)
  return {
    reset: () => histogram.reset(),
    read: () => ({ p50: ms(histogram.percentile(50)), p99: ms(histogram.percentile(99)), max: ms(histogram.max) }),
  }
}

// ---- Server process: one game server, as in production ----

async function runServer(redis) {
  const app = createApp(redis ? { redis } : {})
  let sockets = new Set()
  app.server.on('connection', socket => sockets.add(socket))
  const lag = lagMeter()
  let before, peak, busy

  const memory = () => {
    const { rss, heapUsed } = process.memoryUsage()
    return { rss, heapUsed }
  }
  setInterval(() => {
    const now = memory()
    if (peak) peak = { rss: Math.max(peak.rss, now.rss), heapUsed: Math.max(peak.heapUsed, now.heapUsed) }
  }, 100)

  process.on('message', async message => {
    if (message === 'reset') {
      sockets = new Set()
      global.gc()
      before = peak = memory()
      busy = performance.eventLoopUtilization()
      lag.reset()
      process.send('ready')
    }
    if (message === 'stats') {
      const stats = { lag: lag.read(), busy: performance.eventLoopUtilization(busy).utilization }
      global.gc()
      process.send({
        ...stats,
        memory: { before, peak, after: memory() },
        sent: sum([...sockets].map(s => s.bytesWritten)),
        received: sum([...sockets].map(s => s.bytesRead)),
      })
    }
    if (message === 'stop') {
      await app.close()
      process.exit()
    }
  })
  process.send(await app.listen({ host: '127.0.0.1', port: 0 }))
}

// ---- Client process: some of the players, using the web app's own RoomStore ----

function until(store, what, check, timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    const look = () => {
      if (!check(store.getSnapshot())) return
      clearTimeout(timer)
      stop()
      resolve(store.getSnapshot())
    }
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`Timed out waiting until ${what}`))
    }, timeoutMs)
    const stop = store.subscribe(look)
    look()
  })
}

/** Players solve one after another from tick 10 to `lastSolve`. In every second round one in eight never does. */
function solveTick(seat, round, players, lastSolve) {
  const order = (seat + round * 7) % players
  if (round % 2 === 0 && order >= players - Math.floor(players / 8)) return Infinity
  return 10 + Math.round(((lastSolve - 10) * order) / players)
}

async function runClients({ seats, players, rounds, quiet, lastSolve }) {
  const latency = { join: [], word: [], guess: [], gallery: [] }
  const problems = {}
  const note = what => (problems[what] = (problems[what] ?? 0) + 1)
  const lag = lagMeter()

  async function timed(kind, work) {
    const start = performance.now()
    const res = await work
    latency[kind].push(performance.now() - start)
    if (!res.ok) note(res.message.startsWith('Timed out') ? `${kind}: no ack in 5 s` : `${kind}: ${res.code}`)
    return res
  }

  const codes = new Promise(resolve => {
    process.on('message', message => message.codes && resolve(message.codes))
  })

  async function play({ room, seat, url }) {
    const store = new RoomStore({ url, storage: null, socketOptions: { forceNew: true } })
    await store.connect()
    let dropped = false
    store.subscribe(() => {
      const now = store.getSnapshot().connection === 'reconnecting'
      if (now && !dropped) note('connection dropped')
      dropped = now
    })
    if (seat === 0) {
      const created = await store.createRoom('P0', { roundCount: rounds })
      process.send({ room, code: created.room.code })
    } else {
      await timed('join', store.joinRoom((await codes)[room], `P${seat}`))
    }
    await store.setModelReady(true)
    if (seat === 0) {
      await until(store, 'all are ready', s => s.room.players.filter(p => p.modelReady).length === players)
      const started = await store.startMatch()
      if (!started.ok) throw new Error(started.message)
    }

    for (const round of range(1, rounds + 1)) {
      const { privateState } = await until(store, `round ${round} offers`, s =>
        s.room.phase === 'WORD_SELECTION' && s.privateState?.round === round && s.privateState.offers)
      await sleep(1_000 + Math.random() * 3_000)
      const word = privateState.offers[0].id
      await timed('word', store.selectWord(word, round))
      const drawing = () => {
        const { room } = store.getSnapshot()
        return room.phase === 'DRAWING' && room.round === round
      }
      const { room: { roundStartAt, totalTicks } } = await until(store, `round ${round} is drawing`, drawing)

      const solveAt = solveTick(seat, round, players, lastSolve)
      let solved = false
      let solving = false
      for (const tick of range(1, totalTicks + 1)) {
        // The web client notices a new tick by polling every 100 ms.
        await sleep(Math.max(0, roundStartAt + (tick - 1) * tickMs + Math.random() * 100 - store.getServerNow()))
        if (solved || !drawing()) break
        const right = tick >= solveAt
        if (right ? solving : quiet) continue
        solving = right
        const guess = { round, tick, categoryId: right ? word : (word + 1) % categories.length, confidence: 0.9 }
        // Like the web client, do not wait for the answer: a slow server must not slow the players down.
        timed('guess', store.submitGuess(guess)).then(res => {
          if (!right) return
          solved = res.ok && res.solved
          solving = false
          if (solved) void store.submitDrawing(round, word, SKETCH)
        })
      }
      await until(store, `round ${round} is over`, () => !drawing())
      if (!solved) void store.submitDrawing(round, word, SKETCH)
      await timed('gallery', store.loadDrawings())
    }

    const { room: end } = await until(store, 'the match is over', s => s.room.phase === 'GAME_RESULTS')
    const expected = range(1, rounds + 1).filter(r => solveTick(seat, r, players, lastSolve) < Infinity).length
    const me = end.players.find(p => p.id === store.getSnapshot().playerId)
    if (me.solvedCount !== expected) note('solve missing from the final score')
    return store
  }

  const stores = await Promise.all(seats.map(play))
  const clientLag = lag.read().p99
  for (const store of stores) store.dispose()
  process.send({ latency, problems, clientLag })
}

// ---- Parent process: starts everything and adds it up ----

async function startRedis() {
  if (process.env.REDIS_URL) return { url: process.env.REDIS_URL, stop() {} }
  const redis = spawn('redis-server', ['--port', String(REDIS_PORT), '--save', '', '--appendonly', 'no'])
  process.once('exit', () => redis.kill())
  let log = ''
  for await (const line of redis.stdout) if ((log += line).includes('Ready to accept')) break
  if (!log.includes('Ready to accept')) throw new Error(`redis-server did not start:\n${log}`)
  redis.stdout.resume()
  return { url: `redis://127.0.0.1:${REDIS_PORT}`, stop: () => redis.kill() }
}

async function redisCounters(client) {
  const calls = {}
  for (const [, name, n] of (await client.info('commandstats')).matchAll(/cmdstat_([^:]+):calls=(\d+)/g)) {
    calls[name] = Number(n)
  }
  const stats = await client.info('stats')
  const bytes = sum([...stats.matchAll(/total_net_(?:in|out)put_bytes:(\d+)/g)].map(m => Number(m[1])))
  return {
    billed: sum(Object.entries(calls).filter(([name]) => !UNBILLED.has(name)).map(([, n]) => n)),
    // Only a successful save publishes, so every other script call lost a race and was tried again.
    saves: calls.publish ?? 0,
    retries: (calls.eval ?? 0) - (calls.publish ?? 0),
    bytes,
  }
}

function child(role, args, options) {
  return fork(import.meta.filename, [role, JSON.stringify(args)], options).once('exit', code => {
    if (code) throw new Error(`A ${role} process failed`)
  })
}

async function ask(target, message) {
  const answer = once(target, 'message')
  target.send(message)
  return (await answer)[0]
}

async function playMatches(urls, { total, ...match }) {
  const rooms = Math.ceil(total / MAX_PLAYERS)
  const players = total / rooms
  const seats = range(0, total).map(i => ({
    room: Math.floor(i / players),
    seat: i % players,
    url: urls[i % urls.length],
  }))
  const processes = range(0, Math.min(CLIENT_PROCESSES, total)).map(n =>
    child('clients', { seats: seats.filter((_, i) => i % CLIENT_PROCESSES === n), players, ...match }))
  const codes = []
  return Promise.all(processes.map(p => new Promise(resolve => {
    p.on('message', message => {
      if (message.latency) {
        p.disconnect()
        return resolve(message)
      }
      codes[message.room] = message.code
      if (Object.keys(codes).length === rooms) for (const each of processes) each.send({ codes })
    })
  })))
}

async function measure(mode, redisUrl, load) {
  const redis = mode === 'redis' ? { url: redisUrl, prefix: `bench:${randomUUID()}` } : null
  const servers = range(0, redis ? REDIS_SERVERS : 1).map(() => child('server', redis, { execArgv: ['--expose-gc'] }))
  const urls = (await Promise.all(servers.map(s => once(s, 'message')))).map(([url]) => url)
  await playMatches(urls, { total: 32, rounds: 1, quiet: false, lastSolve: 10 }) // Warm-up: let Node compile the hot code.
  await sleep(500)

  const admin = redis && (await createClient({ url: redisUrl }).connect())
  const before = admin && (await redisCounters(admin))
  await Promise.all(servers.map(s => ask(s, 'reset')))
  const start = performance.now()
  const clients = await playMatches(urls, load)
  const minutes = (performance.now() - start) / 60_000
  await sleep(500) // Players leaving is part of the cost.
  const stats = await Promise.all(servers.map(s => ask(s, 'stats')))
  const after = admin && (await redisCounters(admin))
  await admin?.close()
  await Promise.all(servers.map(s => (s.send('stop'), once(s, 'exit'))))

  const worst = pick => Math.max(...stats.map(pick))
  const row = { minutes, 'machine load average': os.loadavg()[0] }
  for (const kind of ['join', 'word', 'guess', 'gallery']) {
    const sorted = clients.flatMap(c => c.latency[kind]).sort((a, b) => a - b)
    row[`${kind} acks`] = sorted.length
    for (const p of [50, 95, 99]) row[`${kind} P${p} ms`] = percentile(sorted, p)
    row[`${kind} max ms`] = percentile(sorted, 100)
  }
  const mb = bytes => bytes / 1024 ** 2
  Object.assign(row, {
    'server lag P50 ms': worst(s => s.lag.p50),
    'server lag P99 ms': worst(s => s.lag.p99),
    'server lag max ms': worst(s => s.lag.max),
    'server busy %': worst(s => s.busy) * 100,
    'client lag P99 ms': Math.max(...clients.map(c => c.clientLag)),
    'RSS before MB': worst(s => mb(s.memory.before.rss)),
    'RSS peak delta MB': worst(s => mb(s.memory.peak.rss - s.memory.before.rss)),
    'heap before MB': worst(s => mb(s.memory.before.heapUsed)),
    'heap peak delta MB': worst(s => mb(s.memory.peak.heapUsed - s.memory.before.heapUsed)),
    'heap after delta MB': worst(s => mb(s.memory.after.heapUsed - s.memory.before.heapUsed)),
    'down KB/s per player': sum(stats.map(s => s.sent)) / 1024 / load.total / minutes / 60,
    'up KB/s per player': sum(stats.map(s => s.received)) / 1024 / load.total / minutes / 60,
  })
  if (admin) {
    const billed = after.billed - before.billed
    Object.assign(row, {
      'Redis commands': billed,
      'Redis commands per player per min': billed / load.total / minutes,
      'Redis commands per match': billed / Math.ceil(load.total / MAX_PLAYERS),
      'Redis MB per match': mb(after.bytes - before.bytes) / Math.ceil(load.total / MAX_PLAYERS),
      'Redis saves': after.saves - before.saves,
      'Redis retries': after.retries - before.retries,
    })
  }
  const problems = {}
  for (const c of clients) for (const [what, n] of Object.entries(c.problems)) problems[what] = (problems[what] ?? 0) + n
  return { row, problems }
}

async function main() {
  const { values } = parseArgs({
    options: {
      sizes: { type: 'string', default: '24,32,96' },
      modes: { type: 'string', default: 'memory,redis' },
      runs: { type: 'string', default: '3' },
      rounds: { type: 'string', default: '2' },
      quiet: { type: 'boolean', default: false },
    },
  })
  const rounds = Number(values.rounds)
  const modes = values.modes.split(',')
  console.log(`${os.cpus()[0].model}, ${os.cpus().length} cores, ${os.totalmem() / 1024 ** 3} GB, ` +
    `${os.type()} ${os.release()}, Node ${process.version}, load average ${os.loadavg()[0].toFixed(1)}`)
  console.log(`${values.runs} runs, ${rounds} rounds, ` +
    (values.quiet ? 'each player sends only the right guess' : 'every unsolved player guesses on every tick'))

  const redis = modes.includes('redis') ? await startRedis() : null
  for (const mode of modes) {
    for (const total of values.sizes.split(',').map(Number)) {
      const results = []
      for (let run = 0; run < Number(values.runs); run++) {
        results.push(await measure(mode, redis?.url, { total, rounds, quiet: values.quiet, lastSolve: 100 }))
      }
      console.log(`\n## ${total} players, ${mode}`)
      for (const name of Object.keys(results[0].row)) {
        console.log(`${name.padEnd(34)} ${results.map(r => r.row[name].toFixed(2).padStart(10)).join(' ')}`)
      }
      console.log(`problems: ${JSON.stringify(results.map(r => r.problems))}`)
    }
  }
  redis?.stop()
}

const [role, args] = process.argv.slice(2)
// Children stop with the parent, however it ends.
process.once('disconnect', () => process.exit())
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1))
if (role === 'server') await runServer(JSON.parse(args))
else if (role === 'clients') await runClients(JSON.parse(args))
else await main()
