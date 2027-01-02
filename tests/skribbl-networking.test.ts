import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Server as SocketIOServer } from 'socket.io'
import type { Socket } from 'socket.io-client'
import { offers } from '../packages/shared/game.ts'
import {
  SOCKET_PATH,
  type ChatMessageEvent,
  type ChatSendAck,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '../packages/shared/protocol.ts'
import {
  DEFAULT_MATCH_SETTINGS,
  type GameMode,
  type PrivatePlayerState,
  type PublicPlayerState,
  type PublicRoomState,
  type SkribblRoomState,
} from '../packages/shared/state.ts'
import type { SharedStroke } from '../packages/shared/strokes.ts'
import {
  RoomProvider,
  RoomStore,
  useDrawingInference,
  useGameState,
  useSkribbl,
  useWordSelection,
  type RoomStoreSnapshot,
} from '../apps/web/src/networking/index.ts'
import { canShareDrawing } from '../apps/web/src/networking/spectating.ts'
import { shouldEnableDrawingInference } from '../apps/web/src/networking/useDrawingInference.ts'
import { drawingSubmissionForTransition } from '../apps/web/src/networking/useRoundDrawings.ts'

const STROKE_A: SharedStroke = { tool: 'pen', width: 10, color: '#111827', points: [10, 20, 80, 90] }
const STROKE_B: SharedStroke = { tool: 'pen', width: 12, color: '#ef4444', points: [30, 40, 120, 150] }

function makePlayer(id: string, name: string, overrides: Partial<PublicPlayerState> = {}): PublicPlayerState {
  return {
    id,
    name,
    score: 0,
    connected: true,
    ready: true,
    modelReady: false,
    wordSelected: false,
    solved: false,
    solvedTick: null,
    roundPoints: 0,
    eliminated: false,
    eliminatedRound: null,
    solvedCount: 0,
    ...overrides,
  }
}

function makeRoom(overrides: Partial<PublicRoomState> = {}): PublicRoomState {
  const mode: GameMode = overrides.settings?.mode ?? 'skribbl'
  const skribbl: SkribblRoomState | undefined =
    'skribbl' in overrides
      ? overrides.skribbl
      : mode === 'skribbl'
        ? {
            drawerId: 'p1',
            turn: 1,
            totalTurns: 2,
            wordHint: '___',
            wordLengths: [3],
            nextDrawerId: 'p2',
          }
        : undefined
  return {
    code: 'SKRB',
    rev: 1,
    phase: 'DRAWING',
    hostId: 'p1',
    settings: { ...DEFAULT_MATCH_SETTINGS, mode, ...(overrides.settings ?? {}) },
    round: 1,
    totalRounds: 3,
    totalTicks: 120,
    phaseEndsAt: Date.now() + 30_000,
    roundStartAt: Date.now() - 1_000,
    players: [makePlayer('p1', 'Ari'), makePlayer('p2', 'Sam')],
    roundSummary: null,
    leaderboard: [],
    ...overrides,
    ...(skribbl !== undefined ? { skribbl } : {}),
  }
}

function makeChat(id: string, overrides: Partial<ChatMessageEvent> = {}): ChatMessageEvent {
  return {
    id,
    roomCode: 'SKRB',
    round: 1,
    turn: 1,
    kind: 'chat',
    playerId: 'p2',
    playerName: 'Sam',
    text: `msg-${id}`,
    at: 1_700_000_000_000,
    ...overrides,
  }
}

function socketOf(store: RoomStore): Socket<ServerToClientEvents, ClientToServerEvents> {
  return (store as unknown as { socket: Socket<ServerToClientEvents, ClientToServerEvents> }).socket
}

function deliver<E extends keyof ServerToClientEvents>(
  store: RoomStore,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
): void {
  const socket = socketOf(store)
  for (const fn of socket.listeners(event)) {
    ;(fn as (...a: Parameters<ServerToClientEvents[E]>) => void)(...args)
  }
}

function waitForSnapshot(
  store: RoomStore,
  predicate: (snap: RoomStoreSnapshot) => boolean,
  timeoutMs = 3_000
): Promise<RoomStoreSnapshot> {
  const current = store.getSnapshot()
  if (predicate(current)) return Promise.resolve(current)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub()
      reject(new Error('Timed out waiting for RoomStore snapshot condition'))
    }, timeoutMs)
    const unsub = store.subscribe(() => {
      const next = store.getSnapshot()
      if (predicate(next)) {
        clearTimeout(timer)
        unsub()
        resolve(next)
      }
    })
  })
}

function renderHooks<T>(store: RoomStore, read: () => T): T {
  let result!: T
  function Probe() {
    result = read()
    return null
  }
  renderToStaticMarkup(createElement(RoomProvider, { store, children: createElement(Probe) }))
  return result
}

test('RoomStore.sendChat, chat:message (public + private + dedupe + 200 cap), and resets on LOBBY / leave / new room', { timeout: 10_000 }, async t => {
  const httpServer = createServer()
  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    path: SOCKET_PATH,
    transports: ['websocket'],
  })

  const receivedChats: string[] = []
  let watchCount = 0
  let roomSeq = 0

  io.on('connection', socket => {
    socket.on('clock:sync', (payload, ack) => {
      ack?.({ ok: true, serverTime: Date.now(), clientSentAt: payload.clientSentAt })
    })
    socket.on('room:create', (_payload, ack) => {
      const code = `SKR${++roomSeq}`
      ack?.({
        ok: true,
        room: makeRoom({ code, rev: 1, phase: 'LOBBY', round: 0, skribbl: { drawerId: null, turn: 0, totalTurns: 0, wordHint: null, wordLengths: null, nextDrawerId: null } }),
        playerId: 'p1',
        reconnectToken: 'tok-1',
      })
    })
    socket.on('room:join', (payload, ack) => {
      ack?.({
        ok: true,
        room: makeRoom({ code: payload.code, rev: 1, phase: 'LOBBY', round: 0, skribbl: { drawerId: null, turn: 0, totalTurns: 0, wordHint: null, wordLengths: null, nextDrawerId: null } }),
        playerId: 'p2',
        reconnectToken: 'tok-2',
      })
    })
    socket.on('room:leave', ack => ack?.({ ok: true }))
    socket.on('match:rematch', ack => {
      ack?.({
        ok: true,
        room: makeRoom({ code: 'SKR1', rev: 20, phase: 'LOBBY', round: 0, skribbl: { drawerId: null, turn: 0, totalTurns: 0, wordHint: null, wordLengths: null, nextDrawerId: null } }),
      })
    })
    socket.on('drawing:watch', (_payload, ack) => {
      watchCount++
      ack?.({ ok: true })
    })
    socket.on('chat:send', (payload, ack) => {
      receivedChats.push(payload.text)
      if (payload.text === 'rate-limit') {
        ack?.({ ok: false, code: 'RATE_LIMITED', message: 'Too fast' })
        return
      }
      if (payload.text === 'aple') {
        const res: ChatSendAck = { outcome: 'close' }
        socket.emit('chat:message', makeChat('priv-1', { kind: 'close', text: "'aple' is close!", private: true }))
        ack?.({ ok: true, ...res })
        return
      }
      if (payload.text === 'apple') {
        const res: ChatSendAck = { outcome: 'correct', points: 420 }
        socket.emit('chat:message', makeChat('corr-1', { kind: 'correct', text: 'Sam guessed the word!', points: 420 }))
        ack?.({ ok: true, ...res })
        return
      }
      socket.emit('chat:message', makeChat(`pub-${receivedChats.length}`, { text: payload.text }))
      ack?.({ ok: true, outcome: 'chat' })
    })
  })

  await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', () => resolve()))
  const addr = httpServer.address()
  assert.ok(addr && typeof addr === 'object')
  const url = `http://127.0.0.1:${addr.port}`

  const store = new RoomStore({
    url,
    storage: null,
    syncIntervalMs: 0,
    syncBurstCount: 1,
    socketOptions: { transports: ['websocket'] },
  })
  t.after(async () => {
    store.dispose()
    await new Promise<void>(resolve => io.close(() => resolve()))
  })

  assert.deepEqual(store.getSnapshot().chatMessages, [])
  assert.equal((await store.createRoom('Ari', { mode: 'skribbl' })).ok, true)

  // Move to DRAWING turn 1
  deliver(store, 'room:state', makeRoom({ code: 'SKR1', rev: 2, phase: 'DRAWING' }))

  // Send public, private close, correct, and rate-limited chat
  const r1 = await store.sendChat('hello everyone')
  assert.deepEqual(r1, { ok: true, outcome: 'chat' })
  const r2 = await store.sendChat('aple')
  assert.deepEqual(r2, { ok: true, outcome: 'close' })
  const r3 = await store.sendChat('apple')
  assert.deepEqual(r3, { ok: true, outcome: 'correct', points: 420 })
  const r4 = await store.sendChat('rate-limit')
  assert.equal(r4.ok, false)
  assert.equal(store.getSnapshot().lastError, null, 'chat errors do not hijack global room lastError')

  await waitForSnapshot(store, s => s.chatMessages.length === 3)
  assert.deepEqual(
    store.getSnapshot().chatMessages.map(m => [m.id, m.kind, Boolean(m.private), m.points]),
    [
      ['pub-1', 'chat', false, undefined],
      ['priv-1', 'close', true, undefined],
      ['corr-1', 'correct', false, 420],
    ]
  )

  // Dedupe by event.id without changing snapshot reference
  const snapBeforeDup = store.getSnapshot()
  deliver(store, 'chat:message', makeChat('priv-1', { kind: 'close', text: 'duplicate', private: true }))
  assert.equal(store.getSnapshot(), snapBeforeDup)
  assert.equal(store.getSnapshot().chatMessages.length, 3)

  // Advancing from Turn 1 to Turn 2 keeps chat history across turns of the same match
  deliver(
    store,
    'room:state',
    makeRoom({
      code: 'SKR1',
      rev: 3,
      phase: 'DRAWING',
      skribbl: { drawerId: 'p2', turn: 2, totalTurns: 2, wordHint: '____', wordLengths: [4], nextDrawerId: null },
    })
  )
  assert.equal(store.getSnapshot().chatMessages.length, 3)

  // Cap at last 200 messages
  for (let i = 1; i <= 205; i++) {
    deliver(store, 'chat:message', makeChat(`bulk-${i}`, { text: `m${i}` }))
  }
  const capped = store.getSnapshot().chatMessages
  assert.equal(capped.length, 200)
  assert.equal(capped[0].id, 'bulk-6')
  assert.equal(capped[199].id, 'bulk-205')

  // Transitioning into LOBBY (e.g. rematch) clears chatMessages
  assert.equal((await store.rematch()).ok, true)
  assert.deepEqual(store.getSnapshot().chatMessages, [])

  // Receiving a message in LOBBY survives another LOBBY room:state update, then clears on leaveRoom
  deliver(store, 'chat:message', makeChat('lobby-1'))
  deliver(
    store,
    'room:state',
    makeRoom({
      code: 'SKR1',
      rev: 21,
      phase: 'LOBBY',
      round: 0,
      skribbl: { drawerId: null, turn: 0, totalTurns: 0, wordHint: null, wordLengths: null, nextDrawerId: null },
    })
  )
  assert.equal(store.getSnapshot().chatMessages.length, 1)

  assert.equal((await store.leaveRoom()).ok, true)
  assert.deepEqual(store.getSnapshot().chatMessages, [])

  // Joining a new room also starts with empty chatMessages
  deliver(store, 'chat:message', makeChat('stray-before-join'))
  assert.equal(store.getSnapshot().chatMessages.length, 1)
  assert.equal((await store.joinRoom('SKR2', 'Sam')).ok, true)
  assert.deepEqual(store.getSnapshot().chatMessages, [])
  assert.equal(watchCount, 0)
})

test('RoomStore resets liveDrawing on turn/drawer/round/phase boundaries, but preserves it on mid-turn hint reveals', () => {
  const store = new RoomStore({ storage: null, autoConnect: false, syncIntervalMs: 0 })

  const turn1 = makeRoom({
    rev: 1,
    phase: 'DRAWING',
    round: 1,
    skribbl: { drawerId: 'p1', turn: 1, totalTurns: 2, wordHint: '_____', wordLengths: [5], nextDrawerId: 'p2' },
  })
  deliver(store, 'room:state', turn1)
  deliver(store, 'drawing:live', { round: 1, playerId: 'p1', strokes: [STROKE_A] })
  assert.deepEqual(store.getSnapshot().liveDrawing?.strokes, [STROKE_A])

  // Mid-turn hint reveal updates wordHint without changing turn/drawer/round/phase -> keep liveDrawing
  deliver(store, 'room:state', {
    ...turn1,
    rev: 2,
    skribbl: { ...turn1.skribbl!, wordHint: 'a____' },
  })
  assert.deepEqual(store.getSnapshot().liveDrawing?.strokes, [STROKE_A])

  // Turn changes 1 -> 2 (even staying in DRAWING) -> liveDrawing must reset immediately
  const turn2 = {
    ...turn1,
    rev: 3,
    skribbl: { drawerId: 'p2', turn: 2, totalTurns: 2, wordHint: '___', wordLengths: [3], nextDrawerId: null },
  }
  deliver(store, 'room:state', turn2)
  assert.equal(store.getSnapshot().liveDrawing, null)

  // Drawer changes even with same turn number -> liveDrawing resets
  deliver(store, 'drawing:live', { round: 1, playerId: 'p2', strokes: [STROKE_B] })
  assert.deepEqual(store.getSnapshot().liveDrawing?.strokes, [STROKE_B])
  deliver(store, 'room:state', {
    ...turn2,
    rev: 4,
    skribbl: { ...turn2.skribbl!, drawerId: 'p1' },
  })
  assert.equal(store.getSnapshot().liveDrawing, null)

  // Round changes -> liveDrawing resets
  deliver(store, 'drawing:live', { round: 1, playerId: 'p1', strokes: [STROKE_A] })
  deliver(store, 'room:state', { ...turn2, rev: 5, round: 2, skribbl: { ...turn2.skribbl!, drawerId: 'p1' } })
  assert.equal(store.getSnapshot().liveDrawing, null)

  // Phase changes -> liveDrawing resets
  deliver(store, 'drawing:live', { round: 2, playerId: 'p1', strokes: [STROKE_A] })
  deliver(store, 'room:state', { ...turn2, rev: 6, round: 2, phase: 'ROUND_RESULTS', skribbl: { ...turn2.skribbl!, drawerId: 'p1' } })
  assert.equal(store.getSnapshot().liveDrawing, null)

  store.dispose()
})

test('useGameState, useWordSelection, and useSkribbl enforce privateState turn isolation and expose liveStrokes without drawing:watch', () => {
  const store = new RoomStore({ storage: null, autoConnect: false, syncIntervalMs: 0 })
  const turn1Offers = offers([0, 1, 2])
  const turn2Offers = offers([3, 4, 5])

  // Player p1 is drawer on Turn 1
  deliver(store, 'player:private', {
    roomCode: 'SKRB',
    playerId: 'p1',
    reconnectToken: 'tok-p1',
    round: 1,
    turn: 1,
    offers: turn1Offers,
    selectedWord: turn1Offers[0],
  })
  deliver(
    store,
    'room:state',
    makeRoom({
      rev: 1,
      phase: 'WORD_SELECTION',
      round: 1,
      skribbl: { drawerId: 'p1', turn: 1, totalTurns: 2, wordHint: null, wordLengths: null, nextDrawerId: 'p2' },
    })
  )

  const t1 = renderHooks(store, () => ({
    game: useGameState(),
    sel: useWordSelection(),
    sk: useSkribbl(),
  }))
  assert.equal(t1.game.isDrawer, true)
  assert.equal(t1.game.skribbl?.turn, 1)
  assert.deepEqual(t1.game.selectedWord, turn1Offers[0])
  assert.deepEqual(t1.sel.offers, turn1Offers)
  assert.deepEqual(t1.sel.selectedWord, turn1Offers[0])
  assert.equal(t1.sel.hasSelected, true)
  assert.equal(t1.sk.isDrawer, true)
  assert.equal(t1.sk.drawer?.id, 'p1')
  assert.equal(t1.sk.nextDrawer?.id, 'p2')
  assert.deepEqual(t1.sk.liveStrokes, [])

  // Turn 2 starts (p2 draws) BEFORE any new player:private arrives -> Turn 1 offers & word must NOT leak!
  deliver(
    store,
    'room:state',
    makeRoom({
      rev: 2,
      phase: 'WORD_SELECTION',
      round: 1,
      skribbl: { drawerId: 'p2', turn: 2, totalTurns: 2, wordHint: null, wordLengths: null, nextDrawerId: null },
    })
  )
  const t2BeforePriv = renderHooks(store, () => ({
    game: useGameState(),
    sel: useWordSelection(),
    sk: useSkribbl(),
  }))
  assert.equal(t2BeforePriv.game.isDrawer, false)
  assert.equal(t2BeforePriv.game.selectedWord, null)
  assert.equal(t2BeforePriv.sel.offers, null)
  assert.equal(t2BeforePriv.sel.selectedWord, null)
  assert.equal(t2BeforePriv.sel.hasSelected, false)
  assert.equal(t2BeforePriv.sk.drawer?.id, 'p2')
  assert.equal(t2BeforePriv.sk.nextDrawer, null)

  // Turn 2 enters DRAWING and receives liveDrawing from p2 (drawer) -> exposed via useSkribbl().liveStrokes
  deliver(
    store,
    'room:state',
    makeRoom({
      rev: 3,
      phase: 'DRAWING',
      round: 1,
      skribbl: { drawerId: 'p2', turn: 2, totalTurns: 2, wordHint: '____', wordLengths: [4], nextDrawerId: null },
    })
  )
  deliver(store, 'drawing:live', { round: 1, playerId: 'p2', strokes: [STROKE_B] })
  deliver(store, 'chat:message', makeChat('t2-1', { text: 'looks like a tree' }))

  const t2Drawing = renderHooks(store, () => useSkribbl())
  assert.equal(t2Drawing.isDrawer, false)
  assert.deepEqual(t2Drawing.liveStrokes, [STROKE_B])
  assert.equal(t2Drawing.chatMessages.length, 1)
  assert.equal(typeof t2Drawing.sendChat, 'function')

  // Mismatched drawerId or wrong round in liveDrawing yields empty liveStrokes
  deliver(store, 'drawing:live', { round: 1, playerId: 'p1', strokes: [STROKE_A] })
  assert.deepEqual(renderHooks(store, () => useSkribbl()).liveStrokes, [])
  deliver(store, 'drawing:live', { round: 2, playerId: 'p2', strokes: [STROKE_B] })
  assert.deepEqual(renderHooks(store, () => useSkribbl()).liveStrokes, [])

  // Turn 2 private state with matching turn=2 exposes Turn 2 offers
  deliver(store, 'player:private', {
    roomCode: 'SKRB',
    playerId: 'p1',
    reconnectToken: 'tok-p1',
    round: 1,
    turn: 2,
    offers: turn2Offers,
  })
  assert.deepEqual(renderHooks(store, () => useWordSelection()).offers, turn2Offers)

  // Non-skribbl classic mode still works with undefined turn
  deliver(
    store,
    'room:state',
    makeRoom({
      code: 'CLSC',
      rev: 1,
      phase: 'DRAWING',
      round: 1,
      settings: { ...DEFAULT_MATCH_SETTINGS, mode: 'classic' },
      skribbl: undefined,
    })
  )
  deliver(store, 'player:private', {
    roomCode: 'CLSC',
    playerId: 'p1',
    reconnectToken: 'tok-p1',
    round: 1,
    selectedWord: turn1Offers[1],
  })
  const classicView = renderHooks(store, () => ({ game: useGameState(), sk: useSkribbl() }))
  assert.deepEqual(classicView.game.selectedWord, turn1Offers[1])
  assert.equal(classicView.game.skribbl, null)
  assert.equal(classicView.game.isDrawer, false)
  assert.equal(classicView.sk.skribbl, null)
  assert.equal(classicView.sk.drawer, null)
  assert.deepEqual(classicView.sk.liveStrokes, [])

  store.dispose()
})

test('useDrawingInference skips DoodleNet in skribbl mode while respecting enabled flag', () => {
  const skribblRoom = makeRoom({ settings: { ...DEFAULT_MATCH_SETTINGS, mode: 'skribbl' } })
  const classicRoom = makeRoom({ settings: { ...DEFAULT_MATCH_SETTINGS, mode: 'classic' }, skribbl: undefined })
  const timeAttackRoom = makeRoom({ settings: { ...DEFAULT_MATCH_SETTINGS, mode: 'time_attack' }, skribbl: undefined })

  assert.equal(shouldEnableDrawingInference(skribblRoom, true), false)
  assert.equal(shouldEnableDrawingInference(skribblRoom, false), false)
  assert.equal(shouldEnableDrawingInference(classicRoom, true), true)
  assert.equal(shouldEnableDrawingInference(classicRoom, false), false)
  assert.equal(shouldEnableDrawingInference(timeAttackRoom, true), true)
  assert.equal(shouldEnableDrawingInference(null, true), true, 'solo practice uses AI when enabled')
  assert.equal(shouldEnableDrawingInference(null, false), false)

  // Rendering the hook inside a skribbl room stays idle and never errors
  const store = new RoomStore({ storage: null, autoConnect: false, syncIntervalMs: 0 })
  deliver(store, 'room:state', skribblRoom)
  const inf = renderHooks(store, () => useDrawingInference({ drawingRef: { current: null } }))
  assert.equal(inf.status, 'idle')
  assert.equal(inf.error, null)
  store.dispose()
})

test('canShareDrawing allows only the active skribbl drawer during DRAWING and blocks non-drawers or stale rounds', () => {
  const turn1Room = makeRoom({
    phase: 'DRAWING',
    round: 1,
    skribbl: { drawerId: 'p1', turn: 1, totalTurns: 2, wordHint: '___', wordLengths: [3], nextDrawerId: 'p2' },
  })
  const turn2Room = makeRoom({
    phase: 'DRAWING',
    round: 1,
    skribbl: { drawerId: 'p2', turn: 2, totalTurns: 2, wordHint: '____', wordLengths: [4], nextDrawerId: null },
  })

  // Turn 1: p1 (drawer) can share; p2 (guesser) cannot even with watched set
  assert.equal(canShareDrawing({ room: turn1Room, playerId: 'p1', watched: { round: 1, watched: true } }), true)
  assert.equal(canShareDrawing({ room: turn1Room, playerId: 'p2', watched: { round: 1, watched: true } }), false)
  assert.equal(canShareDrawing({ room: turn1Room, playerId: 'p1', watched: null }), false)

  // Turn 2 (same round): p2 can now share; p1 cannot
  assert.equal(canShareDrawing({ room: turn2Room, playerId: 'p2', watched: { round: 1, watched: true } }), true)
  assert.equal(canShareDrawing({ room: turn2Room, playerId: 'p1', watched: { round: 1, watched: true } }), false)

  // Non-DRAWING phase or stale watched.round cannot share
  assert.equal(
    canShareDrawing({ room: { ...turn1Room, phase: 'ROUND_RESULTS' }, playerId: 'p1', watched: { round: 1, watched: true } }),
    false
  )
  assert.equal(canShareDrawing({ room: turn1Room, playerId: 'p1', watched: { round: 2, watched: true } }), false)

  // Classic mode shares whenever watched matches the current round
  const classicRoom = makeRoom({ settings: { ...DEFAULT_MATCH_SETTINGS, mode: 'classic' }, skribbl: undefined })
  assert.equal(canShareDrawing({ room: classicRoom, playerId: 'p2', watched: { round: 1, watched: true } }), true)
  assert.equal(canShareDrawing({ room: classicRoom, playerId: 'p2', watched: { round: 2, watched: true } }), false)
})

test('drawingSubmissionForTransition submits only for the current skribbl drawer on matching round & turn', () => {
  const word = offers([10, 11, 12])[0]
  const drawingRoom = makeRoom({
    phase: 'DRAWING',
    round: 1,
    skribbl: { drawerId: 'p1', turn: 1, totalTurns: 2, wordHint: '___', wordLengths: [3], nextDrawerId: 'p2' },
  })
  const resultsRoom = { ...drawingRoom, rev: 2, phase: 'ROUND_RESULTS' as const }
  const drawerPriv: PrivatePlayerState = {
    roomCode: 'SKRB',
    playerId: 'p1',
    reconnectToken: 'tok-p1',
    round: 1,
    turn: 1,
    selectedWord: word,
  }

  // Drawer submits on DRAWING -> ROUND_RESULTS
  assert.deepEqual(
    drawingSubmissionForTransition(
      { room: drawingRoom, privateState: drawerPriv },
      { room: resultsRoom, playerId: 'p1' }
    ),
    { round: 1, categoryId: word.id }
  )

  // Drawer also submits on DRAWING -> GAME_RESULTS (final turn)
  assert.deepEqual(
    drawingSubmissionForTransition(
      { room: drawingRoom, privateState: drawerPriv },
      { room: { ...resultsRoom, phase: 'GAME_RESULTS' }, playerId: 'p1' }
    ),
    { round: 1, categoryId: word.id }
  )

  // Non-drawer never submits, even if they somehow held a selectedWord
  assert.equal(
    drawingSubmissionForTransition(
      { room: drawingRoom, privateState: { ...drawerPriv, playerId: 'p2' } },
      { room: resultsRoom, playerId: 'p2' }
    ),
    null
  )

  // Mismatched turn between DRAWING and ROUND_RESULTS does not submit
  assert.equal(
    drawingSubmissionForTransition(
      { room: drawingRoom, privateState: drawerPriv },
      { room: { ...resultsRoom, skribbl: { ...resultsRoom.skribbl!, turn: 2 } }, playerId: 'p1' }
    ),
    null
  )

  // Stale privateState from an earlier turn does not submit
  assert.equal(
    drawingSubmissionForTransition(
      { room: { ...drawingRoom, skribbl: { ...drawingRoom.skribbl!, turn: 2 } }, privateState: drawerPriv },
      { room: { ...resultsRoom, skribbl: { ...resultsRoom.skribbl!, turn: 2 } }, playerId: 'p1' }
    ),
    null
  )

  // Classic mode still submits for unsolved player and skips solved player
  const classicDraw = makeRoom({ settings: { ...DEFAULT_MATCH_SETTINGS, mode: 'classic' }, skribbl: undefined })
  const classicResults = { ...classicDraw, rev: 2, phase: 'ROUND_RESULTS' as const }
  const classicPriv: PrivatePlayerState = { roomCode: 'SKRB', playerId: 'p1', reconnectToken: 't', round: 1, selectedWord: word }
  assert.deepEqual(
    drawingSubmissionForTransition(
      { room: classicDraw, privateState: classicPriv },
      { room: classicResults, playerId: 'p1' }
    ),
    { round: 1, categoryId: word.id }
  )
  assert.equal(
    drawingSubmissionForTransition(
      { room: classicDraw, privateState: classicPriv },
      {
        room: { ...classicResults, players: [makePlayer('p1', 'Ari', { solved: true }), makePlayer('p2', 'Sam')] },
        playerId: 'p1',
      }
    ),
    null
  )
})
