import { useEffect, type RefObject } from 'react'

/**
 * Close a popover when the pointer goes down outside `ref`, or on Escape.
 *
 * `pointerdown` rather than `mousedown`: it fires for touch and pen as well,
 * without relying on the browser synthesising mouse events after a tap.
 *
 * Takes several refs when the popover is rendered through a portal: its panel
 * is then not a descendant of the trigger's container, so a click inside it
 * would otherwise read as "outside" and dismiss it immediately.
 */
export function useDismiss(
  ref: RefObject<HTMLElement | null> | RefObject<HTMLElement | null>[],
  active: boolean,
  onDismiss: () => void,
) {
  useEffect(() => {
    if (!active) return
    const refs = Array.isArray(ref) ? ref : [ref]

    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (!refs.some((r) => r.current?.contains(target))) onDismiss()
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onDismiss()
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [ref, active, onDismiss])
}
