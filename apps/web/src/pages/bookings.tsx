import { useCallback } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { ErrorNotice, LoadingCards } from '@/components/page-feedback'
import { useRemote } from '@/hooks/use-remote'
import { formatDate, seatLabel } from '@/lib/format'
import type { Api } from '@/lib/api'

export function Bookings({ api }: { api: Api }) {
  const load = useCallback((signal: AbortSignal) => api.bookings(signal), [api])
  const { data, loading, error, reload } = useRemote(load)
  return <section className="grid gap-6">
    <div><h1 className="text-3xl font-semibold tracking-tight">My Bookings</h1>
      <p className="mt-1 text-muted-foreground">Your confirmed tickets and seat reservations.</p></div>
    {loading && <LoadingCards />}
    {error && <ErrorNotice message={error} retry={reload} />}
    {data?.bookings.length === 0 && <Card><CardContent className="grid justify-items-center gap-4 py-10 text-center">
      <p className="font-medium">You have no bookings yet.</p><Button asChild><Link to="/shows">Browse shows</Link></Button>
    </CardContent></Card>}
    {data?.bookings.map(booking => <Card key={booking.id}>
      <CardContent className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <div className="grid gap-2"><h2 className="text-lg font-semibold">{booking.show.name}</h2>
          <p className="text-sm text-muted-foreground">{booking.show.city} · {formatDate(booking.show.startsAt)}</p>
          <ul className="flex flex-wrap gap-2" aria-label="Booked seats">{booking.seats.map(seat => <li key={seat.id}><Badge variant="outline">{seatLabel(seat)}</Badge></li>)}</ul>
          <p className="text-sm text-muted-foreground">Booked {formatDate(booking.bookedAt)}</p></div>
        <Badge className="h-fit bg-emerald-100 text-emerald-800" variant="secondary">Confirmed</Badge>
      </CardContent>
    </Card>)}
  </section>
}
