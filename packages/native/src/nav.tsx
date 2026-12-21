import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BackHandler, type StyleProp, type TextStyle } from 'react-native'
import { T } from './ui'

/**
 * Path-based navigation with the web app's URLs ("/", "/together", "/taste",
 * "/taste/imports/3", "/settings/profile", "/settings/imports/import-ratings"),
 * so screens ported from the web keep their links. Android's back button walks back.
 */
interface Nav {
  path: string
  navigate: (to: string, options?: { replace?: boolean }) => void
  back: () => boolean
}

const NavContext = createContext<Nav | null>(null)

export function NavProvider({ children, initialPath = '/' }: { children: ReactNode; initialPath?: string }) {
  const [stack, setStack] = useState<string[]>([initialPath])
  const stackRef = useRef(stack)
  stackRef.current = stack

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const path = normalise(to)
    setStack((prev) => {
      if (prev[prev.length - 1] === path) return prev
      return options?.replace ? [...prev.slice(0, -1), path] : [...prev, path]
    })
  }, [])
  const back = useCallback(() => {
    if (stackRef.current.length <= 1) return false
    setStack((prev) => prev.slice(0, -1))
    return true
  }, [])

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', back)
    return () => sub.remove()
  }, [back])

  const value = useMemo(() => ({ path: stack[stack.length - 1], navigate, back }), [stack, navigate, back])
  return <NavContext.Provider value={value}>{children}</NavContext.Provider>
}

function normalise(to: string) {
  const path = to.split(/[?#]/)[0].replace(/\/+$/, '')
  return path === '' ? '/' : path
}

export function useNav(): Nav {
  const nav = useContext(NavContext)
  if (!nav) throw new Error('useNav must be used inside NavProvider')
  return nav
}

/** Same as react-router's useNavigate. */
export function useNavigate() {
  return useNav().navigate
}

/** Params of the current path for a pattern such as "/settings/:section/:subsection". */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split('/').filter(Boolean)
  const have = path.split('/').filter(Boolean)
  if (want.length !== have.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < want.length; i++) {
    if (want[i].startsWith(':')) params[want[i].slice(1)] = decodeURIComponent(have[i])
    else if (want[i] !== have[i]) return null
  }
  return params
}

/** Same as react-router's useParams, for the app's route patterns. */
export function useParams(): Record<string, string | undefined> {
  const { path } = useNav()
  for (const pattern of ['/settings/:section/:subsection', '/settings/:section', '/taste/imports/:jobId']) {
    const params = matchPath(pattern, path)
    if (params) return params
  }
  return {}
}

/** An inline text link to another screen, like react-router's Link. */
export function Link({
  to,
  children,
  style,
  onPress,
}: {
  to: string
  children: ReactNode
  style?: StyleProp<TextStyle>
  onPress?: () => void
}) {
  const { navigate } = useNav()
  return (
    <T
      accessibilityRole="link"
      style={style}
      onPress={() => {
        onPress?.()
        navigate(to)
      }}
    >
      {children}
    </T>
  )
}
