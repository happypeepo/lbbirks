export type DrawingPoint = { x: number; y: number }
export type StrokeTool = 'pen' | 'eraser'
export type DrawingStroke = {
  points: DrawingPoint[]
  tool: StrokeTool
  width: number
  color: string
}

type HistoryAction =
  | { type: 'stroke'; stroke: DrawingStroke }
  | { type: 'clear'; strokes: DrawingStroke[] }

export class StrokeHistory {
  private strokes: DrawingStroke[] = []
  private actions: HistoryAction[] = []
  private cursor = 0

  get visibleStrokes(): readonly DrawingStroke[] {
    return this.strokes
  }

  get canUndo(): boolean {
    return this.cursor > 0
  }

  get canRedo(): boolean {
    return this.cursor < this.actions.length
  }

  add(stroke: DrawingStroke): void {
    this.actions.splice(this.cursor)
    const action: HistoryAction = { type: 'stroke', stroke }
    this.actions.push(action)
    this.cursor++
    this.apply(action)
  }

  clear(): boolean {
    if (this.strokes.length === 0) return false
    const action: HistoryAction = { type: 'clear', strokes: [...this.strokes] }
    this.actions.splice(this.cursor)
    this.actions.push(action)
    this.cursor++
    this.apply(action)
    return true
  }

  undo(): boolean {
    if (!this.canUndo) return false
    const action = this.actions[--this.cursor]
    if (action.type === 'stroke') {
      this.strokes.pop()
    } else {
      this.strokes = [...action.strokes]
    }
    return true
  }

  redo(): boolean {
    if (!this.canRedo) return false
    const action = this.actions[this.cursor++]
    this.apply(action)
    return true
  }

  reset(): void {
    this.strokes = []
    this.actions = []
    this.cursor = 0
  }

  private apply(action: HistoryAction): void {
    if (action.type === 'stroke') this.strokes.push(action.stroke)
    else this.strokes = []
  }
}
