import { useRef, type PointerEvent } from 'react'
import { type DraggedWidths, draggedWidth } from '../../lib/columnWidths'

/**
 * The gap beside one of Deliberation's side columns, dragged to resize it.
 *
 * While dragging it sets the width on the grid directly, so the whole page does
 * not render again for every pixel. `onResize` gets the widths once, at the end.
 *
 * Both columns' widths are set, starting from what is on screen. A small window
 * shows them narrower than they were saved, and measuring one column against the
 * other's saved width would make it stick or jump.
 * Mouse and touch only, so assistive tech is not told about it.
 */
export function ColumnDivider({ column, onResize }: { column: 'list' | 'side'; onResize: (widths: DraggedWidths) => void }) {
  const drag = useRef<{ x: number; shown: DraggedWidths; middle: number; now: DraggedWidths | null } | null>(null)

  function start(event: PointerEvent<HTMLDivElement>) {
    const grid = event.currentTarget.parentElement
    if (event.button !== 0 || !grid) return
    // Stops the drag from selecting text.
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    // No third column when the side panel is hidden or under the list.
    const [list, middle, side] = getComputedStyle(grid)
      .gridTemplateColumns.split(' ')
      .map((width) => Math.floor(parseFloat(width)))
    drag.current = { x: event.clientX, shown: side ? { list, side } : { list }, middle, now: null }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    const { x, shown, middle } = drag.current
    const now = { ...shown, [column]: draggedWidth(column, { width: shown[column] ?? 0, middle }, event.clientX - x) }
    drag.current.now = now
    for (const [name, width] of Object.entries(now)) {
      event.currentTarget.parentElement?.style.setProperty(`--${name}-width`, `${width}px`)
    }
  }

  function end() {
    const widths = drag.current?.now
    drag.current = null
    if (widths) onResize(widths)
  }

  return (
    <div
      aria-hidden="true"
      title="Drag to resize"
      data-column-divider={column}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      className={`group absolute inset-y-0 hidden w-6 cursor-col-resize touch-none items-start justify-center select-none ${
        column === 'list' ? 'left-(--list) lg:flex' : 'right-(--side) xl:flex'
      }`}
    >
      <span className="sticky top-[50dvh] h-12 w-1 rounded-full bg-slate-300 transition-colors duration-150 group-hover:bg-bruin-500 group-active:bg-bruin-500" />
    </div>
  )
}
