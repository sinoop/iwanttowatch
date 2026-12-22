import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export function useMultiSelect(visibleIds: number[], { escapeExits = true } = {}) {
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const lastToggledRef = useRef<number | null>(null)

  const exitSelection = useCallback(() => {
    setSelecting(false)
    setSelected(new Set())
    lastToggledRef.current = null
  }, [])

  const toggleSelecting = useCallback(() => {
    setSelecting((prev) => {
      if (prev) {
        setSelected(new Set())
        lastToggledRef.current = null
        return false
      }
      return true
    })
  }, [])

  const toggleItem = useCallback(
    (tmdbId: number, shiftKey = false) => {
      setSelected((prev) => {
        const next = new Set(prev)
        if (shiftKey && lastToggledRef.current !== null) {
          const startIdx = visibleIds.indexOf(lastToggledRef.current)
          const endIdx = visibleIds.indexOf(tmdbId)
          if (startIdx !== -1 && endIdx !== -1) {
            const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx]
            const shouldSelect = !prev.has(tmdbId)
            for (let i = lo; i <= hi; i += 1) {
              const id = visibleIds[i]
              if (shouldSelect) next.add(id)
              else next.delete(id)
            }
            return next
          }
        }
        if (next.has(tmdbId)) next.delete(tmdbId)
        else next.add(tmdbId)
        return next
      })
      lastToggledRef.current = tmdbId
    },
    [visibleIds],
  )

  const allVisibleSelected = useMemo(
    () => visibleIds.length > 0 && visibleIds.every((id) => selected.has(id)),
    [visibleIds, selected],
  )

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (visibleIds.length > 0 && visibleIds.every((id) => prev.has(id))) {
        const next = new Set(prev)
        for (const id of visibleIds) next.delete(id)
        return next
      }
      const next = new Set(prev)
      for (const id of visibleIds) next.add(id)
      return next
    })
  }, [visibleIds])

  const clearSelection = useCallback(() => {
    setSelected(new Set())
    lastToggledRef.current = null
  }, [])

  useEffect(() => {
    if (!selecting || !escapeExits) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        exitSelection()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selecting, escapeExits, exitSelection])

  const selectedIds = useMemo(() => Array.from(selected), [selected])

  return {
    selecting,
    selected,
    selectedIds,
    allVisibleSelected,
    toggleSelecting,
    exitSelection,
    toggleItem,
    toggleSelectAll,
    clearSelection,
  }
}

export function selectionRingClass(selecting: boolean, selected: boolean): string {
  if (!selecting) return ''
  return selected
    ? 'ring-2 ring-accent ring-offset-2 ring-offset-[#0c0e14]'
    : 'opacity-85 hover:opacity-100'
}
