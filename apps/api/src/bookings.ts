import { randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Clock } from './clock.js'
import { writeTransaction } from './db/database.js'
import type { HoldStatus } from './holds.js'

export class CheckoutError extends Error {
  constructor(readonly code: 'HOLD_NOT_FOUND' | 'HOLD_EXPIRED' | 'HOLD_ALREADY_CONFIRMED' | 'HOLD_CANCELLED', message: string) {
    super(message)
  }
}

type Hold = {
  show_id: string
  status: HoldStatus
  expires_at: number
}

type Reservation = {
  id: string
  holdId: string
  show: { id: string; name: string; type: string; city: string; startsAt: string }
}

type SeatPosition = { id: string; rowNumber: number; seatNumber: number }
type Booking = Reservation & { status: 'confirmed'; bookedAt: string; seats: (SeatPosition & { qrPayload: string | null })[] }
type PendingBooking = Reservation & { status: 'pending'; createdAt: string; expiresAt: string; seats: SeatPosition[] }

type BookingRow = {
  id: string
  hold_id: string
  activity_at: number
  show_id: string
  name: string
  type: string
  city: string
  starts_at: number
  seat_id: string
  row_number: number
  seat_number: number
  ticket_token: string | null
} & ({ status: 'confirmed'; expires_at: null } | { status: 'pending'; expires_at: number })

export function createBookings(db: DatabaseSync, clock: Clock) {
  function list(userId: string, activeAt: number | null, holdId: string | null = null) {
    // One SQLite statement sees either the active hold or its confirmed booking.
    const rows = db.prepare(`WITH reservation_seats AS (
      SELECT bookings.id, bookings.hold_id, bookings.status, bookings.booked_at AS activity_at,
        NULL AS expires_at, bookings.show_id, show_seats.seat_id, show_seats.ticket_token
      FROM bookings
      JOIN show_seats ON show_seats.booking_id = bookings.id AND show_seats.show_id = bookings.show_id
      WHERE bookings.user_id = ? AND (? IS NULL OR bookings.hold_id = ?)
      UNION ALL
      SELECT holds.id, holds.id, 'pending', holds.created_at, holds.expires_at, holds.show_id, show_seats.seat_id, NULL
      FROM holds
      JOIN show_seats ON show_seats.hold_id = holds.id AND show_seats.show_id = holds.show_id
      WHERE holds.user_id = ? AND holds.status = 'active' AND holds.expires_at > ?
    )
      SELECT reservation_seats.*, shows.name, shows.type, shows.city, shows.starts_at,
        seats.row_number, seats.seat_number
      FROM reservation_seats
      JOIN shows ON shows.id = reservation_seats.show_id
      JOIN seats ON seats.id = reservation_seats.seat_id
      ORDER BY activity_at DESC, reservation_seats.id, seats.row_number, seats.seat_number`)
      .all(userId, holdId, holdId, userId, activeAt) as BookingRow[]
    const bookings = new Map<string, Booking | PendingBooking>()
    for (const row of rows) {
      let booking = bookings.get(row.hold_id)
      if (!booking) {
        const reservation: Reservation = {
          id: row.id, holdId: row.hold_id,
          show: { id: row.show_id, name: row.name, type: row.type, city: row.city,
            startsAt: new Date(row.starts_at).toISOString() },
        }
        booking = row.status === 'confirmed'
          ? { ...reservation, status: 'confirmed', bookedAt: new Date(row.activity_at).toISOString(), seats: [] }
          : { ...reservation, status: 'pending', createdAt: new Date(row.activity_at).toISOString(),
            expiresAt: new Date(row.expires_at).toISOString(), seats: [] }
        bookings.set(row.hold_id, booking)
      }
      const seat = { id: row.seat_id, rowNumber: row.row_number, seatNumber: row.seat_number }
      if (booking.status === 'confirmed') {
        booking.seats.push({ ...seat, qrPayload: row.ticket_token ? `seathold:v1:${row.ticket_token}` : null })
      } else {
        booking.seats.push(seat)
      }
    }
    return [...bookings.values()]
  }

  function confirmedBooking(userId: string, holdId: string): Booking {
    const [booking] = list(userId, null, holdId)
    if (!booking || booking.status !== 'confirmed') throw new Error('Confirmed hold has no booking with seats')
    return booking
  }

  return {
    list(userId: string) {
      const now = clock.now().getTime()
      return { bookings: list(userId, now), serverNow: new Date(now).toISOString() }
    },

    pay(holdId: string, userId: string, result: 'success' | 'failure') {
      return writeTransaction(db, () => {
        const hold = db.prepare('SELECT show_id, status, expires_at FROM holds WHERE id = ? AND user_id = ?')
          .get(holdId, userId) as Hold | undefined
        if (!hold) throw new CheckoutError('HOLD_NOT_FOUND', 'Hold not found')

        // A successful retry returns the committed booking even after the original hold expires.
        if (hold.status === 'confirmed') {
          if (result === 'failure') throw new CheckoutError('HOLD_ALREADY_CONFIRMED', 'Hold already confirmed')
          return { result, booking: confirmedBooking(userId, holdId) }
        }

        if (hold.status === 'cancelled') throw new CheckoutError('HOLD_CANCELLED', 'Hold has been cancelled')
        const now = clock.now().getTime()
        if (hold.status === 'expired' || hold.expires_at <= now) {
          throw new CheckoutError('HOLD_EXPIRED', 'Hold has expired')
        }
        if (result === 'failure') return { result }

        const seats = db.prepare('SELECT seat_id FROM show_seats WHERE hold_id = ? ORDER BY seat_id')
          .all(holdId) as { seat_id: string }[]
        if (seats.length === 0) throw new Error('Active hold has no seats')

        const bookingId = randomUUID()
        db.prepare(`INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
          VALUES (?, ?, ?, ?, ?)`).run(bookingId, holdId, userId, hold.show_id, now)
        const sell = db.prepare(`UPDATE show_seats SET hold_id = NULL, booking_id = ?, ticket_token = ?
          WHERE show_id = ? AND seat_id = ? AND hold_id = ? AND booking_id IS NULL`)
        for (const seat of seats) {
          if (sell.run(bookingId, randomBytes(32).toString('base64url'), hold.show_id, seat.seat_id, holdId).changes !== 1) {
            throw new Error('Failed to sell held seat')
          }
        }
        if (db.prepare("UPDATE holds SET status = 'confirmed' WHERE id = ? AND status = 'active'")
          .run(holdId).changes !== 1) {
          throw new Error('Failed to confirm hold')
        }
        return { result, booking: confirmedBooking(userId, holdId) }
      })
    },
  }
}
