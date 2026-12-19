import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Clock } from './clock.js'
import { writeTransaction } from './db/database.js'

export class CheckoutError extends Error {
  constructor(readonly code: 'HOLD_NOT_FOUND' | 'HOLD_EXPIRED' | 'HOLD_ALREADY_CONFIRMED', message: string) {
    super(message)
  }
}

type Hold = {
  show_id: string
  status: 'active' | 'expired' | 'confirmed'
  expires_at: number
}

type Booking = {
  id: string
  holdId: string
  status: 'confirmed'
  bookedAt: string
  show: { id: string; name: string; type: string; city: string; startsAt: string }
  seats: { id: string; rowNumber: number; seatNumber: number }[]
}

type BookingRow = {
  id: string
  hold_id: string
  status: 'confirmed'
  booked_at: number
  show_id: string
  name: string
  type: string
  city: string
  starts_at: number
  seat_id: string
  row_number: number
  seat_number: number
}

export function createBookings(db: DatabaseSync, clock: Clock) {
  function list(userId: string, holdId?: string): Booking[] {
    const rows = db.prepare(`SELECT bookings.id, bookings.hold_id, bookings.status, bookings.booked_at,
      bookings.show_id, shows.name, shows.type, shows.city, shows.starts_at,
      seats.id AS seat_id, seats.row_number, seats.seat_number
      FROM bookings JOIN shows ON shows.id = bookings.show_id
      JOIN show_seats ON show_seats.booking_id = bookings.id AND show_seats.show_id = bookings.show_id
      JOIN seats ON seats.id = show_seats.seat_id
      WHERE bookings.user_id = ? ${holdId === undefined ? '' : 'AND bookings.hold_id = ?'}
      ORDER BY bookings.booked_at DESC, bookings.id, seats.row_number, seats.seat_number`)
      .all(...(holdId === undefined ? [userId] : [userId, holdId])) as BookingRow[]
    const bookings = new Map<string, Booking>()
    for (const row of rows) {
      let booking = bookings.get(row.id)
      if (!booking) {
        booking = {
          id: row.id, holdId: row.hold_id, status: row.status,
          bookedAt: new Date(row.booked_at).toISOString(),
          show: { id: row.show_id, name: row.name, type: row.type, city: row.city,
            startsAt: new Date(row.starts_at).toISOString() },
          seats: [],
        }
        bookings.set(row.id, booking)
      }
      booking.seats.push({ id: row.seat_id, rowNumber: row.row_number, seatNumber: row.seat_number })
    }
    return [...bookings.values()]
  }

  function confirmedBooking(userId: string, holdId: string): Booking {
    const [booking] = list(userId, holdId)
    if (!booking) throw new Error('Confirmed hold has no booking with seats')
    return booking
  }

  return {
    list(userId: string) {
      return list(userId)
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
        const sell = db.prepare(`UPDATE show_seats SET hold_id = NULL, booking_id = ?
          WHERE show_id = ? AND seat_id = ? AND hold_id = ? AND booking_id IS NULL`)
        for (const seat of seats) {
          if (sell.run(bookingId, hold.show_id, seat.seat_id, holdId).changes !== 1) {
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
