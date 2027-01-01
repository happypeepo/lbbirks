import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent,
  type Ref,
} from 'react'
import type { Drawing } from '../../../../packages/shared/game.ts'
import { settleStroke } from '../../../../packages/shared/strokes.ts'
import { Icon } from '../split/Art.tsx'
import { StrokeHistory, type DrawingPoint, type DrawingStroke, type StrokeTool } from './history.ts'
import { inkContext, lineArt, paintStroke, paintStrokes, setStrokeStyle, WHITE } from './paint.ts'
import './surface.css'

type SurfaceProps = {
  ref?: Ref<Drawing>
  disabled?: boolean
  /** The one stroke is used up: nothing works but the Clear button. */
  locked?: boolean
  roundId?: number | string
  /** False hides Undo, Redo and Fill, for rules that allow a single stroke. */
  undoable?: boolean
  onInkChange?: () => void
  /** Replaces what the Clear button does, for pages that reset more than the board. */
  onClear?: () => void
}

const MIN_WIDTH = 4
const MAX_WIDTH = 40
// skribbl.io's palette, each light color followed by its darker partner.
const colors = [
  ['White', WHITE], ['Black', '#000000'],
  ['Light gray', '#c1c1c1'], ['Dark gray', '#505050'],
  ['Red', '#ef130b'], ['Dark red', '#740b07'],
  ['Orange', '#ff7100'], ['Dark orange', '#c23800'],
  ['Yellow', '#ffe400'], ['Dark yellow', '#e8a200'],
  ['Green', '#00cc00'], ['Dark green', '#004619'],
  ['Mint', '#00ff91'], ['Dark mint', '#00785d'],
  ['Sky blue', '#00b2ff'], ['Dark sky blue', '#00569e'],
  ['Blue', '#231fd3'], ['Dark blue', '#0e0865'],
  ['Purple', '#a300ba'], ['Dark purple', '#550069'],
  ['Pink', '#df69a7'], ['Dark pink', '#873554'],
  ['Peach', '#ffac8e'], ['Dark peach', '#cc774d'],
  ['Brown', '#a0522d'], ['Dark brown', '#63300d'],
] as const
const tools = [
  { tool: 'pen', name: 'Pencil', icon: 'pencil', shortcut: 'B' },
  { tool: 'fill', name: 'Fill', icon: 'fill', shortcut: 'F' },
  { tool: 'eraser', name: 'Eraser', icon: 'eraser', shortcut: 'E' },
] as const

export function Surface({
  ref,
  disabled = false,
  locked = false,
  roundId,
  undoable = true,
  onInkChange,
  onClear,
}: SurfaceProps) {
  const off = disabled || locked
  const paletteId = useId()
  const palette = useRef<HTMLDivElement>(null)
  const aiCanvas = useRef<HTMLCanvasElement>(null)
  const beforeStroke = useRef<ImageData>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const history = useRef(new StrokeHistory())
  const activePointer = useRef<number | null>(null)
  const activeStroke = useRef<DrawingStroke | null>(null)
  const previousRoundId = useRef(roundId)
  const [tool, setTool] = useState<StrokeTool>('pen')
  const [width, setWidth] = useState(10)
  const [color, setColor] = useState<string>('#000000')
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false })

  const syncHistoryState = useCallback(() => {
    setHistoryState({
      canUndo: history.current.canUndo,
      canRedo: history.current.canRedo,
    })
  }, [])

  const renderHistory = useCallback(() => {
    if (canvas.current) paintStrokes(inkContext(canvas.current), history.current.visibleStrokes)
  }, [])

  const finishStroke = useCallback(
    (pointerId: number, notify = true) => {
      if (activePointer.current !== pointerId) return false
      activePointer.current = null
      if (!activeStroke.current) return false
      const stroke = settleStroke(activeStroke.current, history.current.visibleStrokes)
      activeStroke.current = null
      // Only this stroke, because replaying a board full of fills is slow on a phone.
      const context = inkContext(canvas.current!)
      context.putImageData(beforeStroke.current!, 0, 0)
      paintStroke(context, stroke)
      history.current.add(stroke)
      syncHistoryState()
      if (notify) onInkChange?.()
      return true
    },
    [onInkChange, syncHistoryState],
  )

  const undo = useCallback(() => {
    if (activePointer.current !== null || !history.current.undo()) return
    renderHistory()
    syncHistoryState()
    onInkChange?.()
  }, [onInkChange, renderHistory, syncHistoryState])

  const redo = useCallback(() => {
    if (activePointer.current !== null || !history.current.redo()) return
    renderHistory()
    syncHistoryState()
    onInkChange?.()
  }, [onInkChange, renderHistory, syncHistoryState])

  const clear = useCallback(() => {
    if (activePointer.current !== null) finishStroke(activePointer.current, false)
    if (!history.current.clear()) return
    renderHistory()
    syncHistoryState()
    onInkChange?.()
  }, [finishStroke, onInkChange, renderHistory, syncHistoryState])

  useImperativeHandle(ref, () => {
    const strokes = () => [
      ...history.current.visibleStrokes,
      ...(activeStroke.current ? [activeStroke.current] : []),
    ]
    return {
      snapshot: () => {
        aiCanvas.current ??= Object.assign(document.createElement('canvas'), { width: 512, height: 512 })
        const context = inkContext(aiCanvas.current)
        paintStrokes(context, lineArt(strokes()))
        return context.getImageData(0, 0, 512, 512)
      },
      strokes,
      clear,
    }
  }, [clear, ref])

  useEffect(() => {
    if (previousRoundId.current === roundId) return
    previousRoundId.current = roundId
    activePointer.current = null
    activeStroke.current = null
    history.current.reset()
    renderHistory()
    syncHistoryState()
    onInkChange?.()
  }, [onInkChange, renderHistory, roundId, syncHistoryState])

  useEffect(() => {
    if (off && activePointer.current !== null) {
      finishStroke(activePointer.current)
    }
  }, [off, finishStroke])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (off || event.altKey || document.querySelector('dialog[open]')) return
      const { target } = event
      // The slider and the colors are inputs too, but nobody types in them.
      const typing = 'input:not([type=range], [type=radio]), textarea, select'
      if (target instanceof HTMLElement && (target.isContentEditable || target.matches(typing))) return
      const key = event.key.toLowerCase()
      if (event.ctrlKey || event.metaKey) {
        if (!undoable) return
        if (key === 'z' && (event.shiftKey ? historyState.canRedo : historyState.canUndo)) {
          event.preventDefault()
          if (event.shiftKey) redo()
          else undo()
        } else if (key === 'y' && historyState.canRedo) {
          event.preventDefault()
          redo()
        }
        return
      }
      if (event.shiftKey) return
      if (key === 'b') setTool('pen')
      else if (key === 'e') setTool('eraser')
      else if (key === 'f' && undoable) setTool('fill')
      else if (key === 'u' && undoable) undo()
      else if (key === 'c') (onClear ?? clear)()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [clear, historyState.canRedo, historyState.canUndo, off, onClear, redo, undo, undoable])

  function pointFromEvent(event: PointerEvent<HTMLCanvasElement>): DrawingPoint {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) * 512) / rect.width,
      y: ((event.clientY - rect.top) * 512) / rect.height,
    }
  }

  function drawSegment(stroke: DrawingStroke, from: DrawingPoint, to?: DrawingPoint) {
    const context = inkContext(canvas.current!)
    setStrokeStyle(context, stroke)
    if (!to) {
      context.beginPath()
      context.arc(from.x, from.y, stroke.width / 2, 0, Math.PI * 2)
      context.fill()
      context.globalCompositeOperation = 'source-over'
      return
    }
    context.beginPath()
    context.moveTo(from.x, from.y)
    context.lineTo(to.x, to.y)
    context.stroke()
    context.globalCompositeOperation = 'source-over'
  }

  function startStroke(event: PointerEvent<HTMLCanvasElement>) {
    if (off || activePointer.current !== null || !event.isPrimary || event.button !== 0) return
    const point = pointFromEvent(event)
    const context = inkContext(event.currentTarget)
    const stroke: DrawingStroke = { points: [point], tool, width, color }
    if (tool === 'fill') {
      const pixel = (value: number) => Math.min(511, Math.max(0, Math.floor(value)))
      stroke.points = [{ x: pixel(point.x), y: pixel(point.y) }]
      if (!paintStroke(context, stroke)) return
      history.current.add(stroke)
      syncHistoryState()
      onInkChange?.()
      return
    }
    activePointer.current = event.pointerId
    event.currentTarget.setPointerCapture(event.pointerId)
    beforeStroke.current = context.getImageData(0, 0, 512, 512)
    activeStroke.current = stroke
    drawSegment(stroke, point)
  }

  function continueStroke(event: PointerEvent<HTMLCanvasElement>) {
    if (off || activePointer.current !== event.pointerId) return
    const stroke = activeStroke.current
    if (!stroke) return
    const point = pointFromEvent(event)
    const previousPoint = stroke.points[stroke.points.length - 1]
    stroke.points.push(point)
    drawSegment(stroke, previousPoint, point)
  }

  const ink = tool === 'eraser' ? WHITE : color

  return (
    <div className="drawing-surface">
      <canvas
        aria-label="Drawing area"
        aria-disabled={off}
        ref={canvas}
        width={512}
        height={512}
        onPointerDown={startStroke}
        onPointerMove={continueStroke}
        onPointerUp={event => finishStroke(event.pointerId)}
        onPointerCancel={event => finishStroke(event.pointerId)}
        onLostPointerCapture={event => finishStroke(event.pointerId)}
      />
      <div className="drawing-toolbar" role="toolbar" aria-label="Drawing tools">
        {/* Phones open the palette from this button. Wider screens show the palette in the bar instead. */}
        <button
          type="button"
          className="drawing-ink"
          aria-label={`Color: ${colors.find(([, value]) => value === color)![0]}`}
          disabled={off}
          popoverTarget={paletteId}
          style={{ backgroundColor: color }}
        />
        <div className="drawing-colors" id={paletteId} popover="auto" ref={palette} role="radiogroup" aria-label="Color">
          {colors.map(([name, value]) => (
            <input
              key={value}
              type="radio"
              name={paletteId}
              aria-label={name}
              title={name}
              checked={color === value}
              disabled={off}
              onChange={() => setColor(value)}
              onClick={event => {
                if (tool === 'eraser') setTool('pen')
                // Arrow keys click too, and must leave the palette open to move on.
                if (event.detail > 0) palette.current?.hidePopover?.()
              }}
              style={{ backgroundColor: value }}
            />
          ))}
        </div>
        <div className="drawing-size">
          <span className="drawing-dot" aria-hidden="true">
            <span data-testid="brush-preview" style={{ width, height: width, backgroundColor: ink }} />
          </span>
          <input
            type="range"
            aria-label="Brush size"
            min={MIN_WIDTH}
            max={MAX_WIDTH}
            value={width}
            disabled={off}
            onChange={event => setWidth(event.target.valueAsNumber)}
          />
        </div>
        <div className="drawing-tool-group" role="group" aria-label="Drawing tool">
          {tools
            .filter(item => undoable || item.tool !== 'fill')
            .map(item => (
              <button
                key={item.tool}
                type="button"
                aria-label={item.name}
                aria-keyshortcuts={item.shortcut}
                aria-pressed={tool === item.tool}
                title={`${item.name} (${item.shortcut})`}
                disabled={off}
                onClick={() => setTool(item.tool)}
              >
                <Icon name={item.icon} />
              </button>
            ))}
        </div>
        <div className="drawing-tool-group" role="group" aria-label="Changes">
          {undoable && (
            <>
              <button
                type="button"
                aria-label="Undo"
                aria-keyshortcuts="U"
                title="Undo (U)"
                disabled={off || !historyState.canUndo}
                onClick={undo}
              >
                <Icon name="undo" />
              </button>
              <button
                type="button"
                aria-label="Redo"
                aria-keyshortcuts="Control+Y"
                title="Redo (Ctrl+Y)"
                disabled={off || !historyState.canRedo}
                onClick={redo}
              >
                <Icon name="redo" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="Clear"
            aria-keyshortcuts="C"
            title="Clear (C)"
            disabled={disabled}
            onClick={onClear ?? clear}
          >
            <Icon name="trash" />
          </button>
        </div>
      </div>
    </div>
  )
}
