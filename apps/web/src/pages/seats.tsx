import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { ErrorNotice, LoadingCards } from '@/components/page-feedback'
import { useRemote } from '@/hooks/use-remote'
import { ApiError, errorMessage, type Api, type Hold, type Seat, type SeatState } from '@/lib/api'
import { formatCountdown, formatDate, seatLabel } from '@/lib/format'
import { cn } from '@/lib/utils'
import { notifyHoldChanged, watchHoldChanges } from '@/lib/hold-changes'
import { useCountdown, useExpiryRefresh } from '@/hooks/use-countdown'
import { holdDeadline } from '@/lib/hold-time'

const states: Record<SeatState, { label: string; style: string; symbol: string }> = {
  available: { label: 'Available', style: 'border-emerald-500 bg-emerald-50 text-emerald-900 hover:bg-emerald-100', symbol: 'A' },
  held_by_me: { label: 'Held by you', style: 'border-blue-600 bg-blue-100 text-blue-900', symbol: 'Me' },
  held_by_other: { label: 'Held by someone else', style: 'border-amber-500 bg-amber-100 text-amber-900', symbol: 'H' },
  sold: { label: 'Sold', style: 'border-slate-400 bg-slate-200 text-slate-700', symbol: '×' },
}

function SeatGrid({ seats, selected, disabled, toggle }: {
  seats: Seat[]; selected: string[]; disabled: boolean; toggle: (id: string) => void
}) {
  return <div className="grid gap-5">
    <div className="mx-auto w-3/4 rounded-lg border-b-4 border-muted-foreground/30 bg-muted py-2 text-center text-xs tracking-widest text-muted-foreground">STAGE / SCREEN</div>
    <div className="overflow-x-auto pb-2">
      <div className="mx-auto grid min-w-72 max-w-lg grid-cols-[auto_repeat(10,minmax(0,1fr))] items-center gap-1 sm:gap-2" aria-label="Seating layout">
        {Array.from(new Set(seats.map(seat => seat.rowNumber))).map(row => <Fragment key={row}>
          <span className="pr-1 text-center text-xs text-muted-foreground" aria-label={`Row ${row}`}>{row}</span>
          {seats.filter(seat => seat.rowNumber === row).map(seat => {
          const chosen = selected.includes(seat.id)
          const state = states[seat.state]
          return <Button key={seat.id} type="button" variant="outline"
            aria-label={`${seatLabel(seat)}, ${state.label}${chosen ? ', selected' : ''}`}
            aria-pressed={chosen} disabled={disabled || seat.state !== 'available'}
            onClick={() => toggle(seat.id)}
            className={cn('h-auto aspect-square min-w-0 p-0 text-xs disabled:opacity-100', state.style,
              chosen && 'border-violet-700 bg-violet-700 text-white hover:bg-violet-800')}>
            {seat.state === 'available' ? seat.seatNumber : state.symbol}
          </Button>
          })}
        </Fragment>)}
      </div>
    </div>
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs" aria-label="Seat legend">
      {Object.values(states).map(state => <li key={state.label} className="flex items-center gap-1.5"><span aria-hidden="true" className={cn('size-4 rounded border', state.style)} />{state.label}</li>)}
      <li className="flex items-center gap-1.5"><span aria-hidden="true" className="size-4 rounded bg-violet-700" />Selected</li>
    </ul>
  </div>
}

function CheckoutControls({ deadline, pending, pay }: {
  deadline: number; pending: boolean; pay: (result: 'success' | 'failure') => void
}) {
  const seconds = useCountdown(deadline)
  const disabled = pending || seconds === 0
  return <>
    <div className="rounded-lg bg-muted p-4"><p className="text-sm text-muted-foreground">Time remaining</p>
      <p role="timer" aria-label="Hold time remaining" className="mt-1 text-3xl font-semibold tabular-nums">{formatCountdown(seconds)}</p>
    </div>
    <Button disabled={disabled} onClick={() => pay('success')}>Simulate successful payment</Button>
    <Button variant="outline" disabled={disabled} onClick={() => pay('failure')}>Simulate failed payment</Button>
  </>
}

function holdMessage(status: Awaited<ReturnType<Api['seats']>>['selectedHoldStatus']) {
  switch (status) {
    case 'expired': return 'Your hold has expired. Select available seats to try again.'
    case 'cancelled': return 'Reservation cancelled. Select available seats to try again.'
    case null: return 'This reservation is unavailable. Check My Bookings or select new seats.'
    default: return ''
  }
}

type SeatLayout = Awaited<ReturnType<Api['seats']>> & { receivedAt: number }

export function Seats({ api, showId, userId }: { api: Api; showId: string; userId: string }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedHoldId = searchParams.get('holdId')
  const validHoldId = requestedHoldId && requestedHoldId.length <= 200 && requestedHoldId.trim() === requestedHoldId
    ? requestedHoldId : undefined
  const [selected, setSelected] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<{ message: string; acquisition: boolean; requestedHoldId: string | null } | null>(null)
  const [confirmedId, setConfirmedId] = useState<string | null>(null)
  const adoptedLayout = useRef<{ holdId: string; layout: SeatLayout } | null>(null)
  const currentRoute = useRef<object | null>(null)

  useLayoutEffect(() => {
    currentRoute.current = {}
    return () => { currentRoute.current = null }
  }, [requestedHoldId])

  const load = useCallback(async (signal: AbortSignal) => {
    // Canonicalizing a sole active hold already present in the server snapshot needs no second request.
    const adopted = adoptedLayout.current
    adoptedLayout.current = null
    if (adopted && adopted.holdId === requestedHoldId) return adopted.layout
    const result = await api.seats(showId, signal, validHoldId)
    return { ...result, receivedAt: performance.now() }
  }, [api, showId, requestedHoldId, validHoldId])
  const { data, error, loading, reload: refresh } = useRemote(load)
  const reload = useCallback(() => {
    adoptedLayout.current = null
    refresh()
  }, [refresh])
  const activeHolds = data?.activeHolds ?? []
  const soleHold = requestedHoldId === null && activeHolds.length === 1 ? activeHolds[0] : null
  const hold = activeHolds.find(item => item.id === requestedHoldId) ?? soleHold
  const availableSelection = selected.filter(id => data?.seats.some(seat => seat.id === id && seat.state === 'available'))
  const deadlineFor = (item: Hold) => data ? holdDeadline(item.expiresAt, data.serverNow, data.receivedAt) : 0
  const nextExpiry = activeHolds.length ? Math.min(...activeHolds.map(deadlineFor)) : null
  const successful = requestedHoldId !== null && (requestedHoldId === confirmedId || data?.selectedHoldStatus === 'confirmed')
  const terminalMessage = data && requestedHoldId !== null && !hold ? holdMessage(data.selectedHoldStatus) : ''

  useEffect(() => {
    if (!soleHold || !data) return
    adoptedLayout.current = { holdId: soleHold.id, layout: { ...data, selectedHoldStatus: 'active' } }
    setSearchParams({ holdId: soleHold.id }, { replace: true })
  }, [soleHold, data, setSearchParams])

  useEffect(() => {
    function refreshOnFocus() {
      if (!pending) reload()
    }
    window.addEventListener('focus', refreshOnFocus)
    const stopWatching = watchHoldChanges(userId, changedShowId => {
      if (changedShowId === showId) refreshOnFocus()
    })
    return () => {
      window.removeEventListener('focus', refreshOnFocus)
      stopWatching()
    }
  }, [showId, pending, reload, userId])

  useExpiryRefresh(nextExpiry, pending, reload)

  function toggle(id: string) {
    setSelected(current => availableSelection.includes(id) ? current.filter(item => item !== id) : [...availableSelection, id])
    setFailure(null)
  }

  function chooseHold(id: string) {
    setFailure(null)
    setSelected([])
    setSearchParams({ holdId: id }, { replace: true })
  }

  async function acquire() {
    if (!availableSelection.length || pending || loading || activeHolds.length) return
    const route = currentRoute.current
    setPending(true)
    setFailure(null)
    try {
      const acquired = await api.acquire(showId, availableSelection)
      if (route && currentRoute.current === route) chooseHold(acquired.id)
      else reload()
    } catch (error) {
      const message = error instanceof ApiError && error.code === 'SEAT_UNAVAILABLE'
        ? 'Some of your selected seats are no longer available. The seat map has been refreshed. Please select again.'
        : errorMessage(error)
      if (route && currentRoute.current === route) {
        setSelected([])
        setFailure({ message, acquisition: true, requestedHoldId })
      }
      // A transport failure can follow a committed acquisition. Recover it from the server.
      reload()
    } finally {
      setPending(false)
      notifyHoldChanged(userId, showId)
    }
  }

  async function pay(result: 'success' | 'failure') {
    if (!hold || pending || loading) return
    if (performance.now() >= deadlineFor(hold)) {
      reload()
      return
    }
    const route = currentRoute.current
    setPending(true)
    setFailure(null)
    try {
      const payment = await api.pay(hold.id, result)
      if (route && currentRoute.current === route) {
        if (payment.result === 'success') setConfirmedId(hold.id)
        else setFailure({ message: 'Payment failed. Your hold is still active; you can try again before it expires.', acquisition: false, requestedHoldId })
      }
    } catch (error) {
      if (route && currentRoute.current === route) setFailure({ message: errorMessage(error), acquisition: false, requestedHoldId })
    } finally {
      setPending(false)
      notifyHoldChanged(userId, showId)
      reload()
    }
  }

  const displaySeats = hold?.seatIds ?? availableSelection
  const needsChoice = activeHolds.length > 0 && !hold
  const currentFailure = failure?.requestedHoldId === requestedHoldId ? failure : null
  const acquisitionNotice = currentFailure?.acquisition && activeHolds.length === 0 ? currentFailure.message : ''
  const showSuccess = successful && availableSelection.length === 0 && !acquisitionNotice
  const paymentNotice = currentFailure && !currentFailure.acquisition ? currentFailure.message : ''
  const notice = showSuccess ? '' : acquisitionNotice || (availableSelection.length === 0 ? terminalMessage : '') || paymentNotice

  return <section className="grid gap-6">
    <Button asChild variant="ghost" className="justify-self-start"><Link to="/shows">← Back to shows</Link></Button>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-3xl font-semibold tracking-tight">{data?.show.name ?? 'Choose your seats'}</h1>
        {data?.show && <p className="mt-1 text-muted-foreground">{data.show.city} · {formatDate(data.show.startsAt)}</p>}</div>
      <Button variant="outline" disabled={pending || loading} onClick={() => { setSelected([]); reload() }}>Refresh seats</Button>
    </div>
    {notice && <ErrorNotice message={notice} />}
    {showSuccess && <Card className="border-emerald-300 bg-emerald-50"><CardContent className="flex flex-wrap items-center justify-between gap-3 text-emerald-900" role="status">
      Payment successful. Your seats are confirmed.<Button asChild><Link to="/bookings">View My Bookings</Link></Button>
    </CardContent></Card>}
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card className="min-w-0"><CardHeader><CardTitle>Seat map</CardTitle></CardHeader><CardContent className="min-w-0">
        {loading && <LoadingCards />}
        {error && <ErrorNotice message={error} retry={reload} />}
        {data && (data.seats.length ? <SeatGrid seats={data.seats} selected={availableSelection}
          disabled={pending || activeHolds.length > 0} toggle={toggle} /> : <p>No seats are available for this show.</p>)}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>{hold ? 'Checkout' : needsChoice ? 'Active reservations' : 'Your selection'}</CardTitle></CardHeader>
        <CardContent className="grid gap-4">
          {needsChoice ? <p className="text-sm text-muted-foreground">Choose a reservation to resume checkout.</p> : displaySeats.length ? <ul className="flex flex-wrap gap-2" aria-label="Selected seats">{displaySeats.map(id => {
            const seat = data?.seats.find(seat => seat.id === id)
            return <li key={id}><Badge variant="outline">{seat ? seatLabel(seat) : id}</Badge></li>
          })}</ul> : <p className="text-sm text-muted-foreground">Select one or more available seats.</p>}
          {hold ? <CheckoutControls key={hold.id} deadline={deadlineFor(hold)} pending={pending || requestedHoldId === null} pay={pay} /> : !needsChoice && <Button disabled={pending || loading || !availableSelection.length} onClick={acquire}>
            {pending ? 'Reserving…' : availableSelection.length ? `Hold ${availableSelection.length} ${availableSelection.length === 1 ? 'seat' : 'seats'}` : 'Hold seats'}
          </Button>}
          {activeHolds.filter(item => item.id !== hold?.id).map(item => <div key={item.id} className="grid gap-2 rounded-lg border p-3">
            <ul id={`reservation-${item.id}`} className="flex flex-wrap gap-2" aria-label="Reserved seats">{item.seatIds.map(id => {
              const seat = data?.seats.find(seat => seat.id === id)
              return <li key={id}><Badge variant="outline">{seat ? seatLabel(seat) : id}</Badge></li>
            })}</ul>
            <Button variant="outline" disabled={pending} aria-describedby={`reservation-${item.id}`} onClick={() => chooseHold(item.id)}>Resume checkout</Button>
          </div>)}
        </CardContent>
      </Card>
    </div>
  </section>
}
