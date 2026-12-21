import type { Me } from '@iwanttowatch/api-client'
import { useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { useServerSettings } from './api'
import HeaderSearch from './Search'
import Sidebar, { MenuIcon } from './Sidebar'
import { JustWatchCredit } from './Streaming'
import { Logo } from './ui'

const COLLAPSED_KEY = 'iwanttowatch.sidebar-collapsed'
const isWide = () => window.matchMedia('(min-width: 768px)').matches

export default function Shell({ me }: { me: Me }) {
  const location = useLocation()
  const navigate = useNavigate()
  const isDiscover = location.pathname === '/'
  const settings = useServerSettings()
  // Wide screens show the sidebar as a rail unless collapsed to ☰; phones open it as a drawer.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1')
  const [drawerOpen, setDrawerOpen] = useState(false)

  const setRail = (next: boolean) => {
    setCollapsed(next)
    localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
  }

  useEffect(() => {
    if (!drawerOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen])

  const iconButton =
    'grid size-[34px] shrink-0 place-items-center rounded-full bg-white/[0.07] text-white/85 transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none'

  return (
    <div className="min-h-screen md:flex">
      {!collapsed && (
        <aside className="sticky top-0 hidden h-screen w-[272px] shrink-0 border-r border-white/10 md:block">
          <Sidebar
            me={me}
            onNavigate={(to) => void navigate(to)}
            headerAction={
              <button type="button" onClick={() => setRail(true)} aria-label="Collapse menu" title="Collapse menu" className={iconButton}>
                <MenuIcon />
              </button>
            }
          />
        </aside>
      )}
      {drawerOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setDrawerOpen(false)} aria-hidden />
          <aside className="relative h-full w-full max-w-sm animate-[drawer-in_.2s_ease-out] border-r border-white/10 bg-[#0b0d12] shadow-2xl shadow-black">
            <Sidebar
              me={me}
              onNavigate={(to) => {
                setDrawerOpen(false)
                void navigate(to)
              }}
              drillOpensPage={false}
              headerAction={
                <button type="button" onClick={() => setDrawerOpen(false)} aria-label="Close menu" className={iconButton}>
                  ✕
                </button>
              }
            />
          </aside>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <header className={`flex-wrap items-center gap-3 px-4 pt-4 sm:px-6 ${collapsed || !isDiscover ? 'flex' : 'flex md:hidden'}`}>
          <button
            type="button"
            onClick={() => (isWide() ? setRail(false) : setDrawerOpen(true))}
            aria-label="Open menu"
            title="Open menu"
            className={`${iconButton} ${collapsed ? '' : 'md:hidden'}`}
          >
            <MenuIcon />
          </button>
          <div className={collapsed ? '' : 'md:hidden'}>
            <Logo />
          </div>
          {!isDiscover && <HeaderSearch className="order-last w-full sm:order-none sm:ml-auto sm:w-80 lg:w-96" />}
        </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <Outlet />
      </main>
      <footer className="mx-auto max-w-5xl px-4 pb-8 text-xs text-white/35 sm:px-6">
        {settings.data && (
          <p className="mb-2">
            <a
              href="https://github.com/sinoop/iwanttowatch/releases"
              target="_blank"
              rel="noreferrer"
              className="underline-offset-2 hover:underline"
            >
              iWantToWatch v{settings.data.version}
            </a>
          </p>
        )}
        This product uses the TMDB API but is not endorsed or certified by TMDB.{' '}
        <JustWatchCredit />
        {settings.data?.imdb.enabled && (
          <>
            {' '}
            Ratings: information courtesy of{' '}
            <a href="https://www.imdb.com" target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
              IMDb
            </a>
            . Used with permission.
          </>
        )}
        </footer>
      </div>
    </div>
  )
}
