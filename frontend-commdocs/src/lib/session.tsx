'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { accessFor, type Access } from './access'
import { apiData, apiJson, getToken, setToken, setUnauthorizedHandler } from './api'
import { hubIdentify, hubReset } from './hubSdk'
import { isTransientLoadError, sessionRetryDelayMs } from './sessionRetry'
import type { PermissionMap, SessionUser } from './types'

type Status = 'loading' | 'signedIn' | 'signedOut'

type Session = {
  status: Status
  /** True while the session could not be read because the server did not answer (a transient failure). The user is still signed in; the load is retried by itself. */
  loadFailed: boolean
  user: SessionUser | null
  access: Access
  /** Signs in and loads permissions. Resolves to whether the user must set a new password first. */
  signIn: (email: string, password: string) => Promise<{ requirePasswordChange: boolean }>
  signOut: (reason?: 'expired') => Promise<void>
  /** Re-reads the user (after changing the password, is_first_login flips). */
  refresh: () => Promise<void>
}

const NO_ACCESS = accessFor(null, {})
const SessionContext = createContext<Session | null>(null)

/** The flag shown on the login page after a forced sign-out. */
export const SIGNED_OUT_REASON_KEY = 'cd.signedOutReason'

async function loadPermissions(): Promise<PermissionMap> {
  const data = await apiData<{ permissions: PermissionMap }>('/roles/my-permissions')
  return data?.permissions || {}
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading')
  const [user, setUser] = useState<SessionUser | null>(null)
  const [permissions, setPermissions] = useState<PermissionMap>({})
  const [loadFailed, setLoadFailed] = useState(false)
  const signingOut = useRef(false)

  const clear = useCallback(() => {
    setToken(null)
    setUser(null)
    setPermissions({})
    setStatus('signedOut')
  }, [])

  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryAttempt = useRef(0)

  const load = useCallback(async () => {
    if (retryTimer.current) {
      clearTimeout(retryTimer.current)
      retryTimer.current = null
    }
    try {
      const [me, perms] = await Promise.all([apiData<SessionUser>('/auth/me'), loadPermissions()])
      retryAttempt.current = 0
      setLoadFailed(false)
      setUser(me)
      setPermissions(perms)
      setStatus('signedIn')
      hubIdentify(me)
    } catch (err) {
      if (isTransientLoadError(err)) {
        // The server could not answer right now (a node restarting behind the load balancer): the user is NOT signed out. Keep whatever is already loaded, keep the
        // token, say so, and ask again with a growing pause. Only a real 401 (or an application answer) ends the session below.
        setLoadFailed(true)
        retryTimer.current = setTimeout(() => void load(), sessionRetryDelayMs(retryAttempt.current++))
        return
      }
      setLoadFailed(false)
      clear()
    }
  }, [clear])

  useEffect(() => {
    // Nothing to ask the server without a token; a KLIP session cookie on the same host would still sign the user in, which is
    // the same account - accept it.
    void load()
    return () => {
      if (retryTimer.current) clearTimeout(retryTimer.current)
    }
  }, [load])

  const signOut = useCallback(
    async (reason?: 'expired') => {
      if (signingOut.current) return
      signingOut.current = true
      try {
        if (reason) sessionStorage.setItem(SIGNED_OUT_REASON_KEY, reason)
      } catch {
        /* ignore */
      }
      try {
        await apiJson('/auth/logout', { method: 'POST', expectAuthError: true })
      } catch {
        /* the local sign-out below is what matters */
      }
      clear()
      // Only a real sign-out (or an expired session) forgets the user. clear() alone also runs when the page loads with nobody signed in, and a reset
      // there would restart the Hub session on every visit to the login page.
      hubReset()
      signingOut.current = false
    },
    [clear],
  )

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (getToken() || status === 'signedIn') void signOut('expired')
    })
    return () => setUnauthorizedHandler(null)
  }, [signOut, status])

  const signIn = useCallback(async (email: string, password: string) => {
    const data = await apiData<{ user: SessionUser; token: string; requirePasswordChange: boolean }>('/auth/login', {
      method: 'POST',
      body: { email, password },
      expectAuthError: true,
    })
    setToken(data.token)
    const perms = await loadPermissions()
    setUser(data.user)
    setPermissions(perms)
    setStatus('signedIn')
    hubIdentify(data.user)
    return { requirePasswordChange: Boolean(data.requirePasswordChange) }
  }, [])

  const value = useMemo<Session>(
    () => ({
      status,
      loadFailed,
      user,
      access: user ? accessFor(user.role, permissions) : NO_ACCESS,
      signIn,
      signOut,
      refresh: load,
    }),
    [status, loadFailed, user, permissions, signIn, signOut, load],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): Session {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession outside SessionProvider')
  return ctx
}
