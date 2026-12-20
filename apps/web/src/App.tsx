import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useLocation, useParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Login } from '@/pages/login'
import { Shows } from '@/pages/shows'
import { Seats } from '@/pages/seats'
import { Bookings } from '@/pages/bookings'
import { createApi, type Api, type Session } from '@/lib/api'

const sessionKey = 'seathold.session'

function readSession(): Session | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Session | null
    return stored?.token && stored.user?.id && stored.user.email ? stored : null
  } catch { return null }
}

function SeatRoute({ api, userId }: { api: Api; userId: string }) {
  const { showId } = useParams()
  return showId ? <Seats key={`${userId}:${showId}`} api={api} showId={showId} userId={userId} /> : <Navigate to="/shows" replace />
}

function App() {
  const location = useLocation()
  const returnTo = location.state?.returnTo
  const resumePath = typeof returnTo === 'string' && /^\/shows\/[^/?#]+(?:\?.*)?$/.test(returnTo) ? returnTo : '/shows'
  const [session, setSession] = useState(readSession)
  const token = session?.token
  const api = useMemo(() => createApi(token, () => {
    setSession(current => current?.token === token ? null : current)
  }), [token])

  useEffect(() => {
    if (session) sessionStorage.setItem(sessionKey, JSON.stringify(session))
    else sessionStorage.removeItem(sessionKey)
  }, [session])

  useEffect(() => {
    if (!token) return
    const controller = new AbortController()
    api.me(controller.signal).then(user => {
      if (!controller.signal.aborted) setSession(current => current?.token === token ? { ...current, user } : current)
    }).catch(() => { /* API errors are displayed by page requests; 401 clears the session. */ })
    return () => controller.abort()
  }, [api, token])

  return <div className="min-h-screen bg-muted/30">
    <header className="border-b bg-background">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4 sm:px-6">
        <Link to="/" className="text-xl font-bold tracking-tight">SeatHold Lite</Link>
        {session && <>
          <nav aria-label="Main navigation" className="flex gap-4 text-sm font-medium">
            <NavLink to="/shows" className={({ isActive }) => isActive ? 'text-foreground underline underline-offset-4' : 'text-muted-foreground hover:text-foreground'}>Shows</NavLink>
            <NavLink to="/bookings" className={({ isActive }) => isActive ? 'text-foreground underline underline-offset-4' : 'text-muted-foreground hover:text-foreground'}>My Bookings</NavLink>
          </nav>
          <div className="flex flex-wrap items-center gap-3"><span className="text-xs text-muted-foreground">{session.user.email}</span>
            <Button variant="outline" onClick={() => setSession(null)}>Sign out</Button></div>
        </>}
      </div>
    </header>
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <Routes key={token ?? 'anonymous'}>
        <Route path="/" element={<Navigate to={session ? '/shows' : '/login'} replace />} />
        <Route path="/login" element={session ? <Navigate to={resumePath} replace /> : <Login onLogin={setSession} />} />
        <Route path="/shows" element={session ? <Shows api={api} /> : <Navigate to="/login" replace />} />
        <Route path="/shows/:showId" element={session ? <SeatRoute api={api} userId={session.user.id} /> : <Navigate to="/login" state={{ returnTo: location.pathname + location.search }} replace />} />
        <Route path="/bookings" element={session ? <Bookings api={api} userId={session.user.id} /> : <Navigate to="/login" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </main>
  </div>
}

export default App
