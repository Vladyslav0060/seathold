import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { ErrorNotice, LoadingCards } from '@/components/page-feedback'
import { TicketQrDialog } from '@/components/ticket-qr-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useRemote } from '@/hooks/use-remote'
import { formatCountdown, formatDate, seatLabel } from '@/lib/format'
import { clearStoredHold, notifyHoldChanged, watchHoldChanges } from '@/lib/hold-storage'
import { holdDeadline, remainingSeconds } from '@/lib/hold-time'
import { ApiError, errorMessage, type Api, type Booking, type PendingBooking } from '@/lib/api'

function ReservationDetails({ booking }: { booking: Booking | PendingBooking }) {
  return <div className="grid gap-2">
    <h3 className="text-lg font-semibold">{booking.show.name}</h3>
    <p className="text-sm text-muted-foreground">{booking.show.city} · {formatDate(booking.show.startsAt)}</p>
    <ul className="flex flex-wrap gap-2" aria-label={booking.status === 'pending' ? 'Reserved seats' : 'Booked seats'}>
      {booking.status === 'confirmed'
        ? booking.seats.map(seat => <li key={seat.id} className="flex flex-wrap items-center gap-1">
          <Badge variant="outline">{seatLabel(seat)}</Badge>
          <TicketQrDialog ticket={seat} showName={booking.show.name} />
        </li>)
        : booking.seats.map(seat => <li key={seat.id}><Badge variant="outline">{seatLabel(seat)}</Badge></li>)}
    </ul>
    <p className="text-sm text-muted-foreground">
      {booking.status === 'pending' ? `Reserved ${formatDate(booking.createdAt)}` : `Booked ${formatDate(booking.bookedAt)}`}
    </p>
  </div>
}

function CancelReservation({ booking, disabled, cancelling, onCancel }: {
  booking: PendingBooking; disabled: boolean; cancelling: boolean; onCancel: () => void
}) {
  return <AlertDialog>
    <AlertDialogTrigger asChild>
      <Button variant="outline" disabled={disabled}>{cancelling ? 'Cancelling…' : 'Cancel reservation'}</Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Cancel reservation?</AlertDialogTitle>
        <AlertDialogDescription>
          Your reserved seats for {booking.show.name} will be released and available to other buyers.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep reservation</AlertDialogCancel>
        <AlertDialogAction variant="destructive" disabled={disabled} onClick={onCancel}>Cancel reservation</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

export function Bookings({ api, userId }: { api: Api; userId: string }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await api.bookings(signal)
    return { ...result, receivedAt: performance.now() }
  }, [api])
  const { data, loading, error, reload } = useRemote(load)
  const [now, setNow] = useState(() => performance.now())
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const [failure, setFailure] = useState('')
  const [success, setSuccess] = useState('')
  const pending = data?.bookings.filter(item => item.status === 'pending')
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt) || a.holdId.localeCompare(b.holdId)) ?? []
  const confirmed = data?.bookings.filter(item => item.status === 'confirmed') ?? []
  const deadlineFor = (booking: PendingBooking) => data ? holdDeadline(booking.expiresAt, data.serverNow, data.receivedAt) : 0

  useEffect(() => {
    if (!data) return
    const expiries = data.bookings.filter(item => item.status === 'pending')
      .map(item => holdDeadline(item.expiresAt, data.serverNow, data.receivedAt))
    if (!expiries.length) return
    const nextExpiry = Math.min(...expiries)
    const interval = window.setInterval(() => {
      const currentTime = performance.now()
      setNow(currentTime)
      if (currentTime >= nextExpiry) {
        window.clearInterval(interval)
        reload()
      }
    }, 250)
    return () => window.clearInterval(interval)
  }, [data, reload])

  useEffect(() => {
    function refreshOnFocus() {
      if (!cancellingId) reload()
    }
    window.addEventListener('focus', refreshOnFocus)
    const stopWatching = watchHoldChanges(userId, refreshOnFocus)
    return () => {
      window.removeEventListener('focus', refreshOnFocus)
      stopWatching()
    }
  }, [cancellingId, reload, userId])

  async function cancel(booking: PendingBooking) {
    if (cancellingId) return
    setCancellingId(booking.holdId)
    setFailure('')
    setSuccess('')
    try {
      await api.cancelHold(booking.holdId)
      clearStoredHold(userId, booking.show.id, booking.holdId)
      setSuccess('Reservation cancelled. Your seats have been released.')
    } catch (error) {
      if (error instanceof ApiError && ['HOLD_EXPIRED', 'HOLD_NOT_FOUND', 'HOLD_ALREADY_CONFIRMED'].includes(error.code)) {
        clearStoredHold(userId, booking.show.id, booking.holdId)
      }
      setFailure(errorMessage(error))
    } finally {
      setCancellingId(null)
      notifyHoldChanged(userId, booking.holdId)
      reload()
    }
  }

  return <TooltipProvider><section className="grid gap-6">
    <div><h1 className="text-3xl font-semibold tracking-tight">My Bookings</h1>
      <p className="mt-1 text-muted-foreground">Your confirmed tickets and seat reservations.</p></div>
    {loading && <LoadingCards />}
    {error && <ErrorNotice message={error} retry={reload} />}
    {failure && <ErrorNotice message={failure} />}
    {success && <Card className="border-emerald-300 bg-emerald-50"><CardContent className="text-emerald-900" role="status">{success}</CardContent></Card>}
    {data?.bookings.length === 0 && <Card><CardContent className="grid justify-items-center gap-4 py-10 text-center">
      <p className="font-medium">You have no bookings yet.</p><Button asChild><Link to="/shows">Browse shows</Link></Button>
    </CardContent></Card>}
    {pending.length > 0 && <section className="grid gap-3" aria-label="Active reservations">
      <h2 className="text-xl font-semibold">Active reservations</h2>
      {pending.map(booking => {
        const seconds = remainingSeconds(deadlineFor(booking), Math.max(now, data?.receivedAt ?? now))
        return <Card key={booking.holdId}>
          <CardContent className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <ReservationDetails booking={booking} />
            <div className="grid content-start gap-3 sm:justify-items-end">
              <Badge className="h-fit bg-amber-100 text-amber-900" variant="secondary">Pending</Badge>
              <p className="text-sm tabular-nums" role="timer" aria-label="Hold time remaining">Expires in {formatCountdown(seconds)}</p>
              <CancelReservation booking={booking} disabled={!!cancellingId || seconds === 0}
                cancelling={cancellingId === booking.holdId} onCancel={() => void cancel(booking)} />
            </div>
          </CardContent>
        </Card>
      })}
    </section>}
    {confirmed.length > 0 && <section className="grid gap-3" aria-label="Confirmed bookings">
      <h2 className="text-xl font-semibold">Confirmed bookings</h2>
      {confirmed.map(booking => <Card key={booking.holdId}>
        <CardContent className="grid gap-4 sm:grid-cols-[1fr_auto]">
          <ReservationDetails booking={booking} />
          <Badge className="h-fit bg-emerald-100 text-emerald-800" variant="secondary">Confirmed</Badge>
        </CardContent>
      </Card>)}
    </section>}
  </section></TooltipProvider>
}
