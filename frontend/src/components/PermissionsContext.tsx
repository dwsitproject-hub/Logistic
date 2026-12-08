'use client'

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import api from '@/lib/api'
import { permissionsRetryDelayMs } from '@/lib/permissionsRetry'

export type PermFlags = {
  canView: boolean
  canCreate: boolean
  canEdit: boolean
  canDelete: boolean
}

type PermissionsContextValue = {
  byKey: Record<string, PermFlags>
  loaded: boolean
  /** The permissions could not be fetched yet (outage); `loaded` is false and a retry is running. Not the same as "no pages". */
  loadFailed?: boolean
  userRole?: string
}

const PermissionsContext = createContext<PermissionsContextValue>({
  byKey: {},
  loaded: false,
})

type PermissionsCache = {
  userId: string
  byKey: Record<string, PermFlags>
}

let permissionsCache: PermissionsCache | null = null

export function seedPermissionsCache(userId: string, byKey: Record<string, PermFlags>) {
  permissionsCache = { userId, byKey }
}

export function clearPermissionsCache() {
  permissionsCache = null
}

function readPermissionsCache(userId?: string): PermissionsCache | null {
  if (!userId || !permissionsCache || permissionsCache.userId !== userId) return null
  return permissionsCache
}

function permissionsCacheKey(userId?: string, userRole?: string): string | undefined {
  if (userId) return userId
  if (userRole) return `role:${userRole}`
  return undefined
}

export function PermissionsProvider({
  children,
  userRole,
  userId,
}: {
  children: ReactNode
  userRole?: string
  userId?: string
}) {
  const cacheKey = permissionsCacheKey(userId, userRole)
  const cached = readPermissionsCache(cacheKey)
  const [byKey, setByKey] = useState<Record<string, PermFlags>>(() => cached?.byKey ?? {})
  const [loaded, setLoaded] = useState(() => !!cached)
  // True while the permissions could not be fetched (502 during a node restart, network drop, slow answer) and none are cached.
  // `loaded` stays false then: an unanswered request is NOT "this user has no pages". Layout would otherwise clear the sign-in and
  // send the user to /login?error=no_access on a few seconds of outage (seen 2026-12-08, both backends down). A real sign-out (401)
  // is handled by the api interceptor, not here.
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    let retryTimer: number | undefined
    let attempt = 0

    // A request that has not answered in 12 s shows the "retrying" notice; the request itself keeps going.
    const slowTimer = window.setTimeout(() => {
      if (!cancelled && !readPermissionsCache(cacheKey)) setLoadFailed(true)
    }, 12_000)

    const load = () => {
      api
        .get('/roles/my-permissions')
        .then((res) => {
          if (cancelled) return
          const raw = (res.data?.data?.permissions ?? {}) as Record<string, Record<string, boolean | undefined>>
          const next: Record<string, PermFlags> = {}
          for (const [k, v] of Object.entries(raw)) {
            next[k] = {
              canView: !!v?.canView,
              canCreate: !!v?.canCreate,
              canEdit: !!v?.canEdit,
              canDelete: !!v?.canDelete,
            }
          }
          setByKey(next)
          const cacheKey = userId ?? (userRole ? `role:${userRole}` : null)
          if (cacheKey) {
            permissionsCache = { userId: cacheKey, byKey: next }
          }
          setLoadFailed(false)
          setLoaded(true)
        })
        .catch(() => {
          if (cancelled) return
          // Cached permissions (a previous successful load in this tab) stay in force. Without them, keep waiting and try again.
          if (readPermissionsCache(cacheKey)) {
            setLoaded(true)
            return
          }
          setLoadFailed(true)
          retryTimer = window.setTimeout(load, permissionsRetryDelayMs(attempt))
          attempt += 1
        })
    }

    load()
    return () => {
      cancelled = true
      window.clearTimeout(slowTimer)
      if (retryTimer !== undefined) window.clearTimeout(retryTimer)
    }
  }, [userId, userRole])

  const value = useMemo(() => ({ byKey, loaded, loadFailed, userRole }), [byKey, loaded, loadFailed, userRole])
  return <PermissionsContext.Provider value={value}>{children}</PermissionsContext.Provider>
}

export function usePermissions() {
  return useContext(PermissionsContext)
}

export function isAdminRole(role?: string) {
  return role === 'ADMIN'
}

export function canViewPermission(ctx: PermissionsContextValue, key: string): boolean {
  if (!ctx.loaded) return false
  return !!ctx.byKey[key]?.canView
}

/**
 * null = permissions still loading.
 * Explicit deny: perf key present with canView false (e.g. LOGISTICS Staff scoped row).
 * Legacy fallback: perf key absent (pre-migration) → use operational page permission.
 */
export function canViewContractPerformancePage(ctx: PermissionsContextValue): boolean | null {
  if (!ctx.loaded) return null
  const perfKey = 'page.contract_performance'
  const legacyKey = 'page.contracts'
  if (ctx.byKey[perfKey]?.canView) return true
  if (perfKey in ctx.byKey) return false
  return !!ctx.byKey[legacyKey]?.canView
}

/** null = permissions still loading. New page: no legacy fallback. */
export function canViewCommercialDashboardPage(ctx: PermissionsContextValue): boolean | null {
  if (!ctx.loaded) return null
  return !!ctx.byKey['page.commercial_dashboard']?.canView
}

/** null = permissions still loading — see canViewContractPerformancePage */
export function canViewShippingPerformancePage(ctx: PermissionsContextValue): boolean | null {
  if (!ctx.loaded) return null
  const perfKey = 'page.shipping_performance'
  const legacyKey = 'page.shipments'
  if (ctx.byKey[perfKey]?.canView) return true
  if (perfKey in ctx.byKey) return false
  return !!ctx.byKey[legacyKey]?.canView
}

export function canCreatePermission(ctx: PermissionsContextValue, key: string): boolean {
  if (!ctx.loaded) return false
  return !!ctx.byKey[key]?.canCreate
}

export function canEditPermission(ctx: PermissionsContextValue, key: string): boolean {
  if (!ctx.loaded) return false
  return !!ctx.byKey[key]?.canEdit
}

export function canDeletePermission(ctx: PermissionsContextValue, key: string): boolean {
  if (!ctx.loaded) return false
  return !!ctx.byKey[key]?.canDelete
}
