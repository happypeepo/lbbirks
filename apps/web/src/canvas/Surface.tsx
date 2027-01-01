import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent,
  type Ref,
} from 'react'
import type { Drawing } from '../../../../packages/shared/game.ts'
import { StrokeHistory, type DrawingPoint, type DrawingStroke, type StrokeTool } from './history.ts'
import './surface.css'

type SurfaceProps = {
  ref: Ref<Drawing>
  disabled?: boolean
  roundId?: number | string
  onInkChange?: () => void
}

const brushWidths = [4, 10, 18] as const
const colors = [
  { name: 'Black', value: '#111827' },
  { name: 'Navy', value: '#1e3a8a' },
  { name: 'Forest green', value: '#166534' },
  { name: 'Burgundy', value: '#881337' },
] as const

export function Surface({ ref, disabled = false, roundId, onInkChange }: SurfaceProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const history = useRef(new StrokeHistory())
  const activePointer = useRef<number | null>(null)
  const activeStroke = useRef<DrawingStroke | null>(null)
  const previousRoundId = useRef(roundId)
  const [tool, setTool] = useState<StrokeTool>('pen')
  const [width, setWidth] = useState<number>(brushWidths[1])
  const [color, setColor] = useState<string>(colors[0].value)
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false })

  const syncHistoryState = useCallback(() => {
    setHistoryState({
      canUndo: history.current.canUndo,
      canRedo: history.current.canRedo,
    })
  }, [])

  const renderHistory = useCallback(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, 512, 512)
    for (const stroke of history.current.visibleStrokes) {
      paintStroke(context, stroke)
    }
    context.globalCompositeOperation = 'source-over'
  }, [])

  const finishStroke = useCallback(
    (pointerId: number, notify = true) => {
      if (activePointer.current !== pointerId) return false
      activePointer.current = null
      const stroke = activeStroke.current
      activeStroke.current = null
      if (!stroke || stroke.points.length === 0) return false
      history.current.add(stroke)
      renderHistory()
      syncHistoryState()
      if (notify) onInkChange?.()
      return true
    },
    [onInkChange, renderHistory, syncHistoryState],
  )

  const undo = useCallback(() => {
    if (!history.current.undo()) return
    renderHistory()
    syncHistoryState()
    onInkChange?.()
  }, [onInkChange, renderHistory, syncHistoryState])

  const redo = useCallback(() => {
    if (!history.current.redo()) return
    renderHistory()
    syncHistoryState()
    onInkChange?.()
  }, [onInkChange, renderHistory, syncHistoryState])

  useImperativeHandle(
    ref,
    () => ({
      snapshot: () => canvas.current!.getContext('2d')!.getImageData(0, 0, 512, 512),
      clear: () => {
        if (activePointer.current !== null) finishStroke(activePointer.current, false)
        if (!history.current.clear()) return
        renderHistory()
        syncHistoryState()
        onInkChange?.()
      },
    }),
    [finishStroke, onInkChange, renderHistory, ref, syncHistoryState],
  )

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
    if (disabled && activePointer.current !== null) {
      finishStroke(activePointer.current)
    }
  }, [disabled, finishStroke])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (disabled) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'z' && (event.shiftKey ? historyState.canRedo : historyState.canUndo)) {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      } else if (key === 'y' && historyState.canRedo) {
        event.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [disabled, historyState.canRedo, historyState.canUndo, redo, undo])

  function pointFromEvent(event: PointerEvent<HTMLCanvasElement>): DrawingPoint {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) * 512) / rect.width,
      y: ((event.clientY - rect.top) * 512) / rect.height,
    }
  }

  function drawSegment(stroke: DrawingStroke, from: DrawingPoint, to?: DrawingPoint) {
    const context = canvas.current!.getContext('2d')!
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
    if (disabled || activePointer.current !== null || !event.isPrimary || event.button !== 0) return
    activePointer.current = event.pointerId
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = pointFromEvent(event)
    const stroke: DrawingStroke = {
      points: [point],
      tool,
      width: tool === 'eraser' ? width * 1.5 : width,
      color,
    }
    activeStroke.current = stroke
    drawSegment(stroke, point)
  }

  function continueStroke(event: PointerEvent<HTMLCanvasElement>) {
    if (disabled || activePointer.current !== event.pointerId) return
    const stroke = activeStroke.current
    if (!stroke) return
    const point = pointFromEvent(event)
    const previousPoint = stroke.points[stroke.points.length - 1]
    stroke.points.push(point)
    drawSegment(stroke, previousPoint, point)
  }

  function changeColor(nextColor: string) {
    setColor(nextColor)
    setTool('pen')
  }

  return (
    <div className="drawing-surface">
      <div className="drawing-toolbar" role="toolbar" aria-label="Drawing tools">
        <button
          type="button"
          aria-label="Undo"
          disabled={disabled || !historyState.canUndo}
          onClick={undo}
        >
          Undo
        </button>
        <button
          type="button"
          aria-label="Redo"
          disabled={disabled || !historyState.canRedo}
          onClick={redo}
        >
          Redo
        </button>
        <div className="drawing-tool-group" role="group" aria-label="Drawing tool">
          <button
            type="button"
            aria-label="Pencil"
            aria-pressed={tool === 'pen'}
            disabled={disabled}
            onClick={() => setTool('pen')}
          >
            Pencil
          </button>
          <button
            type="button"
            aria-label="Eraser"
            aria-pressed={tool === 'eraser'}
            disabled={disabled}
            onClick={() => setTool('eraser')}
          >
            Eraser
          </button>
        </div>
        <div className="drawing-tool-group" role="group" aria-label="Brush size">
          {brushWidths.map((brushWidth, index) => (
            <button
              key={brushWidth}
              type="button"
              aria-label={`${['Small', 'Medium', 'Large'][index]} brush`}
              aria-pressed={width === brushWidth}
              disabled={disabled}
              onClick={() => setWidth(brushWidth)}
            >
              {['S', 'M', 'L'][index]}
            </button>
          ))}
        </div>
        <div className="drawing-tool-group drawing-colors" role="group" aria-label="Ink color">
          {colors.map(paletteColor => (
            <button
              key={paletteColor.value}
              type="button"
              className="drawing-color"
              aria-label={`${paletteColor.name} ink`}
              aria-pressed={color === paletteColor.value && tool === 'pen'}
              disabled={disabled}
              onClick={() => changeColor(paletteColor.value)}
              style={{ backgroundColor: paletteColor.value }}
            />
          ))}
        </div>
      </div>
      <canvas
        aria-label="Drawing area"
        aria-disabled={disabled}
        ref={canvas}
        width={512}
        height={512}
        onPointerDown={startStroke}
        onPointerMove={continueStroke}
        onPointerUp={event => finishStroke(event.pointerId)}
        onPointerCancel={event => finishStroke(event.pointerId)}
        onLostPointerCapture={event => finishStroke(event.pointerId)}
      />
    </div>
  )
}

function setStrokeStyle(context: CanvasRenderingContext2D, stroke: DrawingStroke) {
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.lineWidth = stroke.width
  context.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over'
  context.fillStyle = stroke.color
  context.strokeStyle = stroke.color
}

function paintStroke(context: CanvasRenderingContext2D, stroke: DrawingStroke) {
  const [first, ...rest] = stroke.points
  if (!first) return
  setStrokeStyle(context, stroke)
  if (rest.length === 0) {
    context.beginPath()
    context.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2)
    context.fill()
    return
  }
  context.beginPath()
  context.moveTo(first.x, first.y)
  for (const point of rest) context.lineTo(point.x, point.y)
  context.stroke()
}
