/**
 * How wide someone has dragged Deliberation's side columns, in pixels, saved
 * per browser. A column missing here has its usual width.
 *
 * What is saved is only what was asked for. `.deliberation-columns` in index.css
 * shrinks it to fit a smaller window, so a width set on a big screen can never
 * squeeze out the candidate in the middle.
 */
export interface DraggedWidths {
  list?: number
  side?: number
}

const KEY = 'tbg_deliberation_columns'

/** The narrowest each column can be dragged. The same numbers are in index.css. */
export const NARROWEST = { list: 208, side: 176, middle: 352 }

export function parseColumnWidths(saved: string | null): DraggedWidths {
  try {
    const { list, side } = (JSON.parse(saved ?? '{}') ?? {}) as Record<string, unknown>
    const width = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined)
    return { list: width(list), side: width(side) }
  } catch {
    return {}
  }
}

export function readColumnWidths(): DraggedWidths {
  try {
    return parseColumnWidths(localStorage.getItem(KEY))
  } catch {
    return {}
  }
}

export function saveColumnWidths(widths: DraggedWidths) {
  try {
    localStorage.setItem(KEY, JSON.stringify(widths))
  } catch {
    // The widths still hold for this visit.
  }
}

/** The width a drag asks for, kept between the column's narrowest and what the middle one can give up. */
export function draggedWidth(column: 'list' | 'side', from: { width: number; middle: number }, moved: number): number {
  // The list grows to the right, the side panel to the left.
  const wanted = from.width + (column === 'list' ? moved : -moved)
  const widest = from.width + Math.max(0, from.middle - NARROWEST.middle)
  return Math.round(Math.min(widest, Math.max(NARROWEST[column], wanted)))
}
