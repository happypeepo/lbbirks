import type { Look } from '../../../../packages/shared/avatar.ts'
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { thresholdForTick } from '../../../../packages/shared/scoring.ts'
import type { Choice, Offers } from '../../../../packages/shared/game.ts'
import type { AckResult, ChatMessageEvent, ChatSendAck } from '../../../../packages/shared/protocol.ts'
import type {
  LeaderboardEntry,
  MatchSettings,
  PublicPlayerState,
  SkribblRoomState,
} from '../../../../packages/shared/state.ts'
import type { SharedStroke } from '../../../../packages/shared/strokes.ts'
import { RoomStore, type RoomStoreOptions, type RoomStoreSnapshot, type StoredSession } from './roomStore.ts'

const EMPTY_STROKES: readonly SharedStroke[] = []

const RoomStoreContext = createContext<RoomStore | null>(null)

export type RoomProviderProps = {
  store?: RoomStore
  options?: RoomStoreOptions
  children: ReactNode
}

export function RoomProvider({ store, options, children }: RoomProviderProps) {
  const ownedRef = useRef<RoomStore | null>(null)
  const [, forceRender] = useState(0)

  if (!store && (!ownedRef.current || ownedRef.current.isDisposed())) {
    ownedRef.current = new RoomStore(options)
  }
  const activeStore = store ?? ownedRef.current!

  useEffect(() => {
    if (store) {
      if (ownedRef.current && !ownedRef.current.isDisposed()) {
        ownedRef.current.dispose()
        ownedRef.current = null
      }
      return
    }
    if (!ownedRef.current || ownedRef.current.isDisposed()) {
      ownedRef.current = new RoomStore(options)
      forceRender(n => n + 1)
    }
    const owned = ownedRef.current
    return () => {
      owned.dispose()
      if (ownedRef.current === owned) ownedRef.current = null
    }
  }, [store])

  return createElement(RoomStoreContext.Provider, { value: activeStore }, children)
}

export function useRoomStore(): RoomStore {
  const store = useContext(RoomStoreContext)
  if (!store) {
    throw new Error('Room hooks must be used inside a <RoomProvider>')
  }
  return store
}

export function useRoomSnapshot(): RoomStoreSnapshot {
  const store = useRoomStore()
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}

export function useRoom() {
  const store = useRoomStore()
  const snap = useRoomSnapshot()
  const room = snap.room
  const myPlayer: PublicPlayerState | null =
    room && snap.playerId ? room.players.find(p => p.id === snap.playerId) ?? null : null
  const isHost = Boolean(room && snap.playerId && room.hostId === snap.playerId)

  const createRoom = useCallback(
    (name: string, settings?: Partial<MatchSettings>, look?: Look) => store.createRoom(name, settings, look),
    [store]
  )
  const joinRoom = useCallback((code: string, name: string, look?: Look) => store.joinRoom(code, name, look), [store])
  const reconnect = useCallback((session?: StoredSession) => store.reconnect(session), [store])
  const leaveRoom = useCallback(() => store.leaveRoom(), [store])
  const updateSettings = useCallback(
    (settings: Partial<MatchSettings>) => store.updateSettings(settings),
    [store]
  )
  const setReady = useCallback((ready: boolean) => store.setReady(ready), [store])
  const setModelReady = useCallback((modelReady: boolean) => store.setModelReady(modelReady), [store])
  const startMatch = useCallback(() => store.startMatch(), [store])
  const skipWord = useCallback((round?: number) => store.skipWord(round), [store])
  const rematch = useCallback(() => store.rematch(), [store])
  const syncClock = useCallback(() => store.syncClock(), [store])
  const clearError = useCallback(() => store.clearError(), [store])

  return {
    connection: snap.connection,
    config: snap.config,
    room,
    code: room?.code ?? null,
    mode: room?.settings.mode ?? 'classic',
    players: room?.players ?? [],
    hostId: room?.hostId ?? null,
    playerId: snap.playerId,
    isHost,
    myPlayer,
    lastError: snap.lastError,
    clock: snap.clock,
    storedSession: snap.storedSession,
    createRoom,
    joinRoom,
    reconnect,
    leaveRoom,
    updateSettings,
    setReady,
    setModelReady,
    startMatch,
    skipWord,
    rematch,
    syncClock,
    clearError,
  }
}

export function useGameState() {
  const snap = useRoomSnapshot()
  const room = snap.room
  const myPlayer: PublicPlayerState | null =
    room && snap.playerId ? room.players.find(p => p.id === snap.playerId) ?? null : null
  const isHost = Boolean(room && snap.playerId && room.hostId === snap.playerId)
  const priv = snap.privateState
  const skribbl = room?.skribbl ?? null
  const isDrawer = Boolean(skribbl && snap.playerId && skribbl.drawerId === snap.playerId)
  const sameTurn = Boolean(
    room && priv && priv.round === room.round && (!room.skribbl || priv.turn === room.skribbl.turn)
  )
  const selectedWord: Choice | null = sameTurn ? priv!.selectedWord ?? null : null
  const aliveCount = room ? room.players.filter(p => !p.eliminated).length : 0

  return {
    phase: room?.phase ?? null,
    mode: room?.settings.mode ?? 'classic',
    round: room?.round ?? 0,
    totalRounds: room?.totalRounds ?? 0,
    totalTicks: room?.totalTicks ?? 0,
    phaseEndsAt: room?.phaseEndsAt ?? null,
    roundStartAt: room?.roundStartAt ?? null,
    roundSummary: room?.roundSummary ?? null,
    skribbl,
    isDrawer,
    isHost,
    myPlayer,
    selectedWord,
    solved: myPlayer?.solved ?? false,
    solvedTick: myPlayer?.solvedTick ?? null,
    solvedCount: myPlayer?.solvedCount ?? 0,
    roundPoints: myPlayer?.roundPoints ?? 0,
    eliminated: myPlayer?.eliminated ?? false,
    eliminatedRound: myPlayer?.eliminatedRound ?? null,
    aliveCount,
    lastSolved: snap.lastSolved,
  }
}

export function useRoundTimer(refreshMs = 100) {
  const store = useRoomStore()
  const snap = useRoomSnapshot()
  const room = snap.room
  const [, setPulse] = useState(0)

  const active = Boolean(room && (room.phaseEndsAt !== null || room.phase === 'DRAWING'))

  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setPulse(n => n + 1), Math.max(50, refreshMs))
    return () => clearInterval(id)
  }, [active, refreshMs])

  const serverNow = store.getServerNow()
  const remainingMs = room ? store.getRemainingMs(room.phaseEndsAt) : 0
  const phaseRemainingSec = Math.ceil(remainingMs / 1000)
  const totalTicks = room?.totalTicks ?? 0
  const currentTick = room && room.phase === 'DRAWING' ? store.getLogicalTick() : 0
  const threshold = totalTicks > 0 ? thresholdForTick(Math.max(1, currentTick), totalTicks) : 0.70

  return {
    remainingMs,
    phaseRemainingSec,
    currentTick,
    totalTicks,
    threshold,
    serverNow,
  }
}

export function useWordSelection(refreshMs = 100) {
  const store = useRoomStore()
  const snap = useRoomSnapshot()
  const timer = useRoundTimer(refreshMs)
  const room = snap.room
  const priv = snap.privateState
  const round = room?.round ?? 0
  const sameTurn =
    room !== null &&
    priv !== null &&
    priv.round === round &&
    (!room.skribbl || priv.turn === room.skribbl.turn)

  const offers: Offers | null = sameTurn && priv.offers ? priv.offers : null
  const selectedWord: Choice | null = sameTurn && priv.selectedWord ? priv.selectedWord : null
  const myPlayer = room && snap.playerId ? room.players.find(p => p.id === snap.playerId) ?? null : null
  const hasSelected = Boolean(myPlayer?.wordSelected || selectedWord)

  const selectWord = useCallback(
    (categoryId: number) => store.selectWord(categoryId, round),
    [store, round]
  )

  return {
    round,
    offers,
    selectedWord,
    hasSelected,
    selectWord,
    remainingMs: room?.phase === 'WORD_SELECTION' ? timer.remainingMs : 0,
    remainingSec: room?.phase === 'WORD_SELECTION' ? timer.phaseRemainingSec : 0,
  }
}

export function useLeaderboard() {
  const snap = useRoomSnapshot()
  const room = snap.room
  const leaderboard: LeaderboardEntry[] = room?.leaderboard ?? []
  const myEntry = snap.playerId ? leaderboard.find(e => e.id === snap.playerId) ?? null : null
  const winners = useMemo(
    () => leaderboard.filter(entry => entry.rank === 1),
    [leaderboard]
  )

  return {
    leaderboard,
    roundSummary: room?.roundSummary ?? null,
    myEntry,
    myRank: myEntry?.rank ?? null,
    winner: winners[0] ?? null,
    winners,
  }
}

export function useSkribbl(): {
  skribbl: SkribblRoomState | null
  isDrawer: boolean
  drawer: PublicPlayerState | null
  nextDrawer: PublicPlayerState | null
  liveStrokes: readonly SharedStroke[]
  chatMessages: readonly ChatMessageEvent[]
  sendChat: (text: string) => Promise<AckResult<ChatSendAck>>
} {
  const store = useRoomStore()
  const snap = useRoomSnapshot()
  const room = snap.room
  const skribbl = room?.skribbl ?? null
  const isDrawer = Boolean(skribbl && snap.playerId && skribbl.drawerId === snap.playerId)
  const drawer = skribbl?.drawerId
    ? room?.players.find(p => p.id === skribbl.drawerId) ?? null
    : null
  const nextDrawer = skribbl?.nextDrawerId
    ? room?.players.find(p => p.id === skribbl.nextDrawerId) ?? null
    : null
  const liveStrokes =
    room?.phase === 'DRAWING' &&
    skribbl?.drawerId &&
    snap.liveDrawing?.round === room.round &&
    snap.liveDrawing.playerId === skribbl.drawerId
      ? snap.liveDrawing.strokes
      : EMPTY_STROKES
  const sendChat = useCallback((text: string) => store.sendChat(text), [store])

  return {
    skribbl,
    isDrawer,
    drawer,
    nextDrawer,
    liveStrokes,
    chatMessages: snap.chatMessages,
    sendChat,
  }
}
