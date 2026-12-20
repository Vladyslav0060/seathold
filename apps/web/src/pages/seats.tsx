import { Fragment, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { ErrorNotice, LoadingCards } from '@/components/page-feedback'
import { useRemote } from '@/hooks/use-remote'
import { ApiError, errorMessage, type Api, type Hold, type Seat, type SeatState } from '@/lib/api'
import { formatCountdown, formatDate, seatLabel } from '@/lib/format'
import { cn } from '@/lib/utils'
import { clearStoredHold, holdStorageKey, notifyHoldChanged, readHold, watchHoldChanges } from '@/lib/hold-storage'
import { holdDeadline, remainingSeconds } from '@/lib/hold-time'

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

export function Seats({ api, showId, userId }: { api: Api; showId: string; userId: string }) {
  const storageKey = holdStorageKey(userId, showId)
  const [hold, setHold] = useState(() => readHold(storageKey))
  const [selected, setSelected] = useState<string[]>([])
  const [now, setNow] = useState(() => performance.now())
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const [success, setSuccess] = useState('')
  const holdId = hold?.id
  const load = useCallback(async (signal: AbortSignal) => {
    const [layout, catalogue] = await Promise.all([api.seats(showId, signal), api.shows(undefined, signal)])
    const reservations = holdId ? await api.bookings(signal) : null
    const receivedAt = performance.now()
    const reservation = reservations?.bookings.find(item => item.holdId === holdId && item.show.id === showId)
    if (!signal.aborted && holdId && reservation?.status !== 'pending') {
      clearStoredHold(userId, showId, holdId)
      setHold(current => current?.id === holdId ? null : current)
      setSelected([])
      if (reservation?.status === 'confirmed') {
        setFailure('')
        setSuccess('Payment successful. Your seats are confirmed.')
      } else setFailure('This hold is no longer active. Check My Bookings or select new seats.')
    }
    const timing = reservations && reservation?.status === 'pending' ? {
      holdId: reservation.holdId, seatIds: reservation.seats.map(seat => seat.id), receivedAt,
      deadline: holdDeadline(reservation.expiresAt, reservations.serverNow, receivedAt),
    } : null
    return { seats: layout.seats, show: catalogue.shows.find(show => show.id === showId), timing }
  }, [api, showId, holdId, userId])
  const { data, error, loading, reload } = useRemote(load)
  const timing = data?.timing?.holdId === holdId ? data?.timing : null
  const seconds = timing ? remainingSeconds(timing.deadline, Math.max(now, timing.receivedAt)) : null
  const availableSelection = selected.filter(id => data?.seats.some(seat => seat.id === id && seat.state === 'available'))

  function saveHold(value: Hold) {
    sessionStorage.setItem(storageKey, JSON.stringify(value))
    setHold(value)
    setNow(performance.now())
  }

  function discardHold(id: string) {
    clearStoredHold(userId, showId, id)
    setHold(current => current?.id === id ? null : current)
  }

  useEffect(() => {
    function refreshOnFocus() {
      if (!pending) reload()
    }
    window.addEventListener('focus', refreshOnFocus)
    const stopWatching = watchHoldChanges(userId, changedId => {
      if (!pending && changedId === holdId) reload()
    })
    return () => {
      window.removeEventListener('focus', refreshOnFocus)
      stopWatching()
    }
  }, [holdId, pending, reload, userId])

  useEffect(() => {
    if (!timing) return
    const interval = window.setInterval(() => {
      const currentTime = performance.now()
      setNow(currentTime)
      if (!pending && currentTime >= timing.deadline) {
        window.clearInterval(interval)
        reload()
      }
    }, 250)
    return () => window.clearInterval(interval)
  }, [timing, pending, reload])

  function toggle(id: string) {
    setSelected(current => availableSelection.includes(id) ? current.filter(item => item !== id) : [...availableSelection, id])
    setFailure('')
    setSuccess('')
  }

  async function acquire() {
    if (!availableSelection.length || pending || hold) return
    setPending(true)
    setFailure('')
    setSuccess('')
    try {
      const acquired = await api.acquire(showId, availableSelection)
      saveHold(acquired)
      setSelected([])
      reload()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SEAT_UNAVAILABLE') {
        setSelected([])
        setFailure('Some of your selected seats are no longer available. The seat map has been refreshed. Please select again.')
        reload()
      } else setFailure(errorMessage(error))
    } finally { setPending(false) }
  }

  async function pay(result: 'success' | 'failure') {
    if (!hold || !timing || pending || remainingSeconds(timing.deadline, performance.now()) === 0) return
    setPending(true)
    setFailure('')
    try {
      const payment = await api.pay(hold.id, result)
      if (payment.result === 'success') {
        discardHold(hold.id)
        setFailure('')
        setSuccess('Payment successful. Your seats are confirmed.')
        reload()
      } else {
        setFailure('Payment failed. Your hold is still active; you can try again before it expires.')
        reload()
      }
    } catch (error) {
      if (error instanceof ApiError && ['HOLD_EXPIRED', 'HOLD_NOT_FOUND', 'HOLD_ALREADY_CONFIRMED', 'HOLD_CANCELLED'].includes(error.code)) {
        discardHold(hold.id)
        reload()
        setFailure(error.code === 'HOLD_EXPIRED' ? 'Your hold has expired. Select available seats to try again.' : 'This hold is no longer active. Check My Bookings or select new seats.')
      } else {
        setFailure(errorMessage(error))
        reload()
      }
    } finally {
      setPending(false)
      notifyHoldChanged(userId, hold.id)
    }
  }

  const displaySeats = timing?.seatIds ?? hold?.seatIds ?? availableSelection

  return <section className="grid gap-6">
    <Button asChild variant="ghost" className="justify-self-start"><Link to="/shows">← Back to shows</Link></Button>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-3xl font-semibold tracking-tight">{data?.show?.name ?? 'Choose your seats'}</h1>
        {data?.show && <p className="mt-1 text-muted-foreground">{data.show.city} · {formatDate(data.show.startsAt)}</p>}</div>
      <Button variant="outline" disabled={pending || loading} onClick={() => { setSelected([]); reload() }}>Refresh seats</Button>
    </div>
    {failure && <ErrorNotice message={failure} />}
    {success && <Card className="border-emerald-300 bg-emerald-50"><CardContent className="flex flex-wrap items-center justify-between gap-3 text-emerald-900" role="status">
      {success}<Button asChild><Link to="/bookings">View My Bookings</Link></Button>
    </CardContent></Card>}
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card className="min-w-0"><CardHeader><CardTitle>Seat map</CardTitle></CardHeader><CardContent className="min-w-0">
        {loading && <LoadingCards />}
        {error && <ErrorNotice message={error} retry={reload} />}
        {data && (data.seats.length ? <SeatGrid seats={data.seats} selected={availableSelection}
          disabled={pending || !!hold} toggle={toggle} /> : <p>No seats are available for this show.</p>)}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>{hold ? 'Checkout' : 'Your selection'}</CardTitle></CardHeader>
        <CardContent className="grid gap-4">
          {displaySeats.length ? <ul className="flex flex-wrap gap-2" aria-label="Selected seats">{displaySeats.map(id => {
            const seat = data?.seats.find(seat => seat.id === id)
            return <li key={id}><Badge variant="outline">{seat ? seatLabel(seat) : id}</Badge></li>
          })}</ul> : <p className="text-sm text-muted-foreground">Select one or more available seats.</p>}
          {hold ? <>
            <div className="rounded-lg bg-muted p-4"><p className="text-sm text-muted-foreground">Time remaining</p>
              {seconds === null ? <p className="mt-1 text-sm text-muted-foreground">Checking reservation…</p> :
                <p role="timer" aria-label="Hold time remaining" className="mt-1 text-3xl font-semibold tabular-nums">{formatCountdown(seconds)}</p>}</div>
            <Button disabled={pending || seconds === null || seconds === 0} onClick={() => pay('success')}>Simulate successful payment</Button>
            <Button variant="outline" disabled={pending || seconds === null || seconds === 0} onClick={() => pay('failure')}>Simulate failed payment</Button>
          </> : <Button disabled={pending || loading || !availableSelection.length} onClick={acquire}>
            {pending ? 'Reserving…' : availableSelection.length ? `Hold ${availableSelection.length} ${availableSelection.length === 1 ? 'seat' : 'seats'}` : 'Hold seats'}
          </Button>}
        </CardContent>
      </Card>
    </div>
  </section>
}
