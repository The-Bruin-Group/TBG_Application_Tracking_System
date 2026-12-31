import { useRef, type PointerEvent } from 'react'
import { draggedWidth } from '../../lib/columnWidths'

/**
 * The gap beside one of Deliberation's side columns, dragged to resize it.
 *
 * While dragging it sets the width on the grid directly, so the whole page does
 * not render again for every pixel. `onResize` gets the width once, at the end.
 * Mouse and touch only, so assistive tech is not told about it.
 */
export function ColumnDivider({ column, onResize }: { column: 'list' | 'side'; onResize: (width: number) => void }) {
  const drag = useRef<{ x: number; width: number; middle: number; now: number | null } | null>(null)

  function start(event: PointerEvent<HTMLDivElement>) {
    const grid = event.currentTarget.parentElement
    if (event.button !== 0 || !grid) return
    // Stops the drag from selecting text.
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    // What is on screen, which a small window can make narrower than what was saved.
    const [list, middle, side] = getComputedStyle(grid).gridTemplateColumns.split(' ').map(parseFloat)
    drag.current = { x: event.clientX, width: column === 'list' ? list : side, middle, now: null }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    drag.current.now = draggedWidth(column, drag.current, event.clientX - drag.current.x)
    event.currentTarget.parentElement?.style.setProperty(`--${column}-width`, `${drag.current.now}px`)
  }

  function end() {
    const width = drag.current?.now
    drag.current = null
    if (width) onResize(width)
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
