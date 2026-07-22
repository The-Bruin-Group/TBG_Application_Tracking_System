import { createContext, useContext, useEffect, type DependencyList, type ReactNode } from 'react'

/**
 * Lets a screen put controls in the app's top bar.
 *
 * The grading screen needs its view toggle and queue counter up there next to
 * the cycle pills, which is above it in the tree — so the layout hands down a
 * setter and the screen pushes into it.
 */
export const TopBarContext = createContext<(node: ReactNode) => void>(() => {})

export function useTopBarActions(render: () => ReactNode, deps: DependencyList) {
  const setActions = useContext(TopBarContext)

  useEffect(() => {
    setActions(render())
    return () => setActions(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}
