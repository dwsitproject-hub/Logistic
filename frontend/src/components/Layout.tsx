'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import Link from 'next/link'
import Image from 'next/image'
import { Button } from './ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip'
import { AppTourProvider, useAppTour } from './AppTourProvider'
import { PageActivityFab } from './PageActivityFab'
import { ConnectionBanner } from './ConnectionBanner'
import { UserActivityTracker } from './UserActivityTracker'
import { BookOpen, Bug, ChevronLeft, ChevronRight, Loader2, LogOut } from 'lucide-react'
import { hubOpenBugReport, isHubSdkEnabled } from '@/lib/hubSdk'
import { PageHeaderBusyProvider, usePageHeaderBusyState } from '@/components/PageHeaderBusyContext'
import { resolvePageTitle } from '@/lib/resolvePageTitle'
import {
  PermissionsProvider,
  clearPermissionsCache,
  isAdminRole,
  usePermissions,
} from '@/components/PermissionsContext'
import { NAV_GROUP_LABELS, NAV_GROUP_ORDER, NAV_ITEMS, type NavItem } from '@/lib/navigationConfig'
import { filterNavigationItems, isPathAccessible } from '@/lib/navigationAccess'
import { commercialAppDestination, movedPageUrl } from '@/lib/commdocsApp'
import { clearClientDataCache } from '@/lib/clientDataCache'
import {
  fetchCurrentUser,
  logoutSession,
  clearLocalAuth,
  initialSessionUser,
  readUserLocally,
} from '@/lib/authSession'
import { prefetchNavigationPage } from '@/lib/pagePrefetch'
import { HeaderMissingEtaAlertBell } from '@/components/HeaderMissingEtaAlertBell'
import { HeaderFilterSlotProvider, HeaderFilterSlotTarget } from '@/components/HeaderFilterSlot'
import { SapImportInFlightBanner } from '@/components/SapImportInFlightBanner'
import { cn } from '@/lib/utils'

type UserLite = {
  id?: string
  full_name?: string
  role?: string
}

/** The App tour is switched off for now: no header button and no automatic start on the Dashboard. Set to true to bring both back; the tour itself is untouched. */
const SHOW_APP_TOUR_BUTTON = false

function NavGroupList({
  items,
  pathname,
  sidebarOpen,
  onNavHover,
}: {
  items: NavItem[]
  pathname: string
  sidebarOpen: boolean
  onNavHover: (href: string) => void
}) {
  return (
    <div className="space-y-0.5">
      {items.map((item) => {
        const Icon = item.icon
        const isActive = pathname === item.href
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={true}
            title={item.name}
            onMouseEnter={() => onNavHover(item.href)}
            className={`flex items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-sm font-normal leading-tight transition-colors ${
              isActive
                ? 'bg-blue-600 text-white'
                : 'text-black hover:bg-slate-100 hover:text-black'
            } ${sidebarOpen ? '' : 'justify-center px-0'}`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
            {sidebarOpen ? (
              <span className="min-w-0 line-clamp-2">{item.name}</span>
            ) : null}
          </Link>
        )
      })}
    </div>
  )
}

function LayoutChrome({
  children,
  user,
  pathname,
  filteredNavigation,
  sidebarNavigationLoading,
  sidebarOpen,
  setSidebarOpen,
  handleLogout,
  onNavHover,
}: {
  children: React.ReactNode
  user: UserLite
  pathname: string
  filteredNavigation: NavItem[]
  sidebarNavigationLoading?: boolean
  sidebarOpen: boolean
  setSidebarOpen: (v: boolean | ((p: boolean) => boolean)) => void
  handleLogout: () => void
  onNavHover: (href: string) => void
}) {
  const { startTour } = useAppTour()
  const pageTitle = resolvePageTitle(pathname)
  const { busy } = usePageHeaderBusyState()

  return (
    <HeaderFilterSlotProvider>
    <div className="flex h-screen bg-gray-100">
      <div className="relative flex shrink-0">
      <aside
        data-tour="tour-sidebar"
        className={`${
          sidebarOpen ? 'w-52' : 'w-16'
        } bg-white transition-all duration-300 ease-in-out shrink-0 flex flex-col overflow-hidden`}
      >
        <div className={`flex h-16 min-h-16 items-center gap-2 border-b border-gray-200 shrink-0 ${sidebarOpen ? 'px-3' : 'justify-center px-0'}`}>
          <Image src="/icon.svg" alt="" width={32} height={32} unoptimized className="h-8 w-8 shrink-0" />
          {sidebarOpen && <h1 className="text-xl font-bold text-primary leading-snug tracking-tight">KLIP</h1>}
        </div>
        <nav className="flex-1 overflow-y-auto p-2.5 space-y-3">
          {sidebarNavigationLoading
            ? Array.from({ length: 8 }).map((_, index) => (
                <div
                  key={`nav-skeleton-${index}`}
                  className={`rounded-lg bg-gray-100 animate-pulse ${sidebarOpen ? 'h-9' : 'h-9 w-9'}`}
                  aria-hidden
                />
              ))
            : (
              <>
                <NavGroupList
                  items={filteredNavigation.filter((item) => !item.group)}
                  pathname={pathname}
                  sidebarOpen={sidebarOpen}
                  onNavHover={onNavHover}
                />
                {NAV_GROUP_ORDER.map((group) => {
                  const items = filteredNavigation.filter((item) => item.group === group)
                  if (items.length === 0) return null
                  return (
                    <div key={group} className="space-y-0.5">
                      {sidebarOpen ? (
                        <div className="px-2 pb-1.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-400">
                          {NAV_GROUP_LABELS[group]}
                        </div>
                      ) : (
                        <div className="mx-2 border-t border-slate-200" aria-hidden />
                      )}
                      <NavGroupList
                        items={items}
                        pathname={pathname}
                        sidebarOpen={sidebarOpen}
                        onNavHover={onNavHover}
                      />
                    </div>
                  )
                })}
              </>
            )}
        </nav>
      </aside>
      {/* The collapse handle: a small round button on the sidebar edge, halfway down it, so the header holds only the logo and the title. */}
      <button
        type="button"
        onClick={() => setSidebarOpen(!sidebarOpen)}
        aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
        aria-expanded={sidebarOpen}
        title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
        className="absolute -right-3 top-1/2 z-30 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 shadow-sm transition-colors hover:bg-gray-50 hover:text-gray-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-200"
      >
        {sidebarOpen ? <ChevronLeft className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
      </button>
      </div>

      <div className="flex-1 flex flex-col overflow-hidden min-w-0 relative">
        <header
          data-tour="tour-header"
          className="flex h-16 min-h-16 shrink-0 items-center border-b border-gray-200 bg-white px-6"
        >
          <div className="flex w-full min-w-0 items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <h2 className="truncate text-xl font-semibold leading-snug text-gray-800">{pageTitle}</h2>
              {busy ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-gray-400" aria-label="Loading" />
              ) : null}
              <SapImportInFlightBanner />
            </div>
            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              {!isAdminRole(user.role) && <HeaderMissingEtaAlertBell />}
              <HeaderFilterSlotTarget className="flex items-center gap-2" />
              {SHOW_APP_TOUR_BUTTON ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => startTour()}
                      aria-label="App tour"
                      className={cn(
                        'inline-flex h-9 w-9 items-center justify-center rounded-lg border border-blue-200/90 shadow-sm transition-all',
                        'bg-gradient-to-r from-blue-50 to-indigo-50',
                        'hover:border-blue-300 hover:from-blue-100 hover:to-indigo-100',
                        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-200',
                      )}
                    >
                      <BookOpen className="h-4 w-4 text-blue-700" aria-hidden />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">App tour</TooltipContent>
                </Tooltip>
              ) : null}
              {/* Downstream Hub bug report. Absent unless the Hub SDK is configured at build time. */}
              {isHubSdkEnabled() && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => hubOpenBugReport()}
                      aria-label="Report a bug"
                      className={cn(
                        'inline-flex h-9 w-9 items-center justify-center rounded-lg border border-red-200/90 shadow-sm transition-all',
                        'bg-gradient-to-r from-red-50 to-rose-50',
                        'hover:border-red-300 hover:from-red-100 hover:to-rose-100',
                        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-400',
                      )}
                    >
                      <Bug className="h-4 w-4 text-red-700" aria-hidden />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Report a bug</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={handleLogout}
                    aria-label="Log out"
                    className={cn(
                      'inline-flex h-9 w-9 items-center justify-center rounded-lg border border-violet-200/90 shadow-sm transition-all',
                      'bg-gradient-to-r from-violet-50 to-purple-50',
                      'hover:border-violet-300 hover:from-violet-100 hover:to-purple-100',
                      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-400',
                    )}
                  >
                    <LogOut className="h-4 w-4 text-violet-700" aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Log out</TooltipContent>
              </Tooltip>
              <div className="text-right max-w-[140px] sm:max-w-none">
                <p className="text-sm font-medium text-gray-900">{user.full_name}</p>
                <p className="text-xs text-gray-500">{user.role}</p>
              </div>
            </div>
          </div>
        </header>

        <main data-tour="tour-main" className="flex-1 overflow-y-auto p-6 relative">
          {children}
        </main>

        <PageActivityFab />
        <UserActivityTracker />
      </div>
    </div>
    </HeaderFilterSlotProvider>
  )
}

function LayoutWithPermissions({
  user,
  children,
}: {
  user: UserLite
  children: React.ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const perms = usePermissions()

  const handleLogout = () => {
    void (async () => {
      clearClientDataCache()
      clearPermissionsCache()
      await logoutSession()
      router.push('/login')
    })()
  }

  const handleNavHover = (href: string) => {
    prefetchNavigationPage(href)
  }

  const filteredNavigation = useMemo(
    () => filterNavigationItems(NAV_ITEMS, user.role, perms),
    [user.role, perms.byKey, perms.loaded],
  )

  const lastSidebarNavigationRef = useRef<NavItem[]>([])
  const sidebarNavigation = useMemo(() => {
    if (filteredNavigation.length > 0) {
      lastSidebarNavigationRef.current = filteredNavigation
      return filteredNavigation
    }
    return lastSidebarNavigationRef.current
  }, [filteredNavigation])

  const sidebarNavigationLoading = !perms.loaded && sidebarNavigation.length === 0

  useEffect(() => {
    if (!perms.loaded) return

    // A Commercial page that moved to its own app: forward the old KLIP address to it.
    const moved = movedPageUrl(pathname)
    if (moved) {
      window.location.replace(moved)
      return
    }

    const allowed = filterNavigationItems(NAV_ITEMS, user.role, perms)
    if (allowed.length === 0) {
      // A document-only role has no KLIP page left once Commercial Documents is its own app: send it there.
      const elsewhere = commercialAppDestination(perms)
      if (elsewhere) {
        window.location.replace(elsewhere)
        return
      }
      // Same two keys as before, through the one function every sign-out uses, so the Hub SDK
      // forgets this user here too.
      clearLocalAuth()
      router.replace('/login?error=no_access')
      return
    }

    const firstRoute = allowed[0].href
    if (!isPathAccessible(pathname, allowed)) {
      router.replace(firstRoute)
    }
  }, [perms.loaded, perms.byKey, pathname, user.role, router])

  return (
    <TooltipProvider delayDuration={200}>
      <AppTourProvider userId={user.id ?? null} autoStart={SHOW_APP_TOUR_BUTTON}>
        {perms.loadFailed && !perms.loaded && (
          <div
            role="status"
            className="fixed inset-x-0 top-0 z-[70] border-b border-amber-300 bg-amber-50 py-1.5 text-center text-sm text-amber-900"
          >
            Can&apos;t reach the server right now. Retrying automatically; you stay signed in.
          </div>
        )}
        <ConnectionBanner suppressLost={perms.loadFailed && !perms.loaded} />
        <PageHeaderBusyProvider>
          <LayoutChrome
            user={user}
            pathname={pathname}
            filteredNavigation={sidebarNavigation}
            sidebarNavigationLoading={sidebarNavigationLoading}
            sidebarOpen={sidebarOpen}
            setSidebarOpen={setSidebarOpen}
            handleLogout={handleLogout}
            onNavHover={handleNavHover}
          >
            {children}
          </LayoutChrome>
        </PageHeaderBusyProvider>
      </AppTourProvider>
    </TooltipProvider>
  )
}

// True once the app has hydrated in this browser tab. Only written inside an effect, so it is false on the server and during the first (hydrating)
// client render, and true for every Layout that mounts on a later route change.
let layoutAppHydrated = false

export default function Layout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  // Read the cached user synchronously only on a client remount (route change), so the shell stays visible while page content shows its own spinners.
  // The hydrating render must match the server's "Loading...", or React discards the server HTML (errors #418 / #423).
  const [user, setUser] = useState<UserLite | null>(() => initialSessionUser(layoutAppHydrated))

  useEffect(() => {
    if (!layoutAppHydrated) {
      layoutAppHydrated = true
      // Show the shell at once from the cache, before /auth/me answers.
      const cached = readUserLocally()
      if (cached) setUser((prev) => prev ?? cached)
    }
    void (async () => {
      const sessionUser = await fetchCurrentUser()
      if (sessionUser) {
        setUser(sessionUser)
        return
      }
      const stored = readUserLocally()
      if (stored) {
        setUser(stored)
        return
      }
      clearLocalAuth()
      router.replace('/login')
    })()
  }, [router])

  if (!user) {
    return <div className="flex items-center justify-center min-h-screen">Loading...</div>
  }

  return (
    <PermissionsProvider userRole={user.role} userId={user.id}>
      <LayoutWithPermissions user={user}>{children}</LayoutWithPermissions>
    </PermissionsProvider>
  )
}
