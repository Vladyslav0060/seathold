import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Clock } from './clock.js'
import { writeTransaction } from './db/database.js'

export class HoldError extends Error {
  constructor(readonly code: 'SHOW_NOT_FOUND' | 'SEAT_UNAVAILABLE', message: string) {
    super(message)
  }
}

type TargetSeat = {
  hold_id: string | null
  booking_id: string | null
  hold_status: 'active' | 'expired' | 'confirmed' | null
  expires_at: number | null
}

export function createHolds(db: DatabaseSync, clock: Clock, holdDurationSeconds = 300) {
  const durationMs = holdDurationSeconds * 1000
  if (!Number.isSafeInteger(holdDurationSeconds) || holdDurationSeconds <= 0 ||
      !Number.isSafeInteger(durationMs) || !Number.isFinite(new Date(clock.now().getTime() + durationMs).getTime())) {
    throw new Error('HOLD_DURATION_SECONDS must be a positive integer within the supported timestamp range')
  }

  const requireShow = (showId: string) => {
    if (!db.prepare('SELECT id FROM shows WHERE id = ?').get(showId)) {
      throw new HoldError('SHOW_NOT_FOUND', 'Show not found')
    }
  }

  return {
    listSeats(showId: string, userId: string) {
      requireShow(showId)
      return db.prepare(`SELECT seats.id, seats.row_number AS rowNumber, seats.seat_number AS seatNumber,
        CASE
          WHEN show_seats.booking_id IS NOT NULL THEN 'sold'
          WHEN show_seats.hold_id IS NULL OR holds.status = 'expired'
            OR (holds.status = 'active' AND holds.expires_at <= ?) THEN 'available'
          WHEN holds.user_id = ? THEN 'held_by_me'
          ELSE 'held_by_other'
        END AS state
        FROM show_seats
        JOIN seats ON seats.id = show_seats.seat_id
        LEFT JOIN holds ON holds.id = show_seats.hold_id
        WHERE show_seats.show_id = ?
        ORDER BY seats.row_number, seats.seat_number`).all(clock.now().getTime(), userId, showId)
    },

    acquire(showId: string, seatIds: string[], userId: string) {
      const sortedSeatIds = [...seatIds].sort()
      return writeTransaction(db, () => {
        const now = clock.now().getTime()
        requireShow(showId)
        const target = db.prepare(`SELECT show_seats.hold_id, show_seats.booking_id,
          holds.status AS hold_status, holds.expires_at
          FROM show_seats LEFT JOIN holds ON holds.id = show_seats.hold_id
          WHERE show_seats.show_id = ? AND show_seats.seat_id = ?`)
        const expiredHoldIds = new Set<string>()
        for (const seatId of sortedSeatIds) {
          const seat = target.get(showId, seatId) as TargetSeat | undefined
          if (!seat) throw new HoldError('SEAT_UNAVAILABLE', 'One or more requested seats are unavailable')
          if (seat.hold_id && (seat.hold_status === 'expired' ||
              (seat.hold_status === 'active' && seat.expires_at !== null && seat.expires_at <= now))) {
            expiredHoldIds.add(seat.hold_id)
          }
        }

        const expire = db.prepare("UPDATE holds SET status = 'expired' WHERE id = ? AND status = 'active' AND expires_at <= ?")
        const release = db.prepare('UPDATE show_seats SET hold_id = NULL WHERE hold_id = ?')
        for (const holdId of expiredHoldIds) {
          expire.run(holdId, now)
          // Expiration applies to the whole hold, including seats outside this request.
          release.run(holdId)
        }

        for (const seatId of sortedSeatIds) {
          const seat = target.get(showId, seatId) as TargetSeat
          if (seat.hold_id !== null || seat.booking_id !== null) {
            throw new HoldError('SEAT_UNAVAILABLE', 'One or more requested seats are unavailable')
          }
        }

        const id = randomUUID()
        const expiresAt = now + durationMs
        const expiresAtIso = new Date(expiresAt).toISOString()
        db.prepare(`INSERT INTO holds (id, user_id, show_id, status, created_at, expires_at)
          VALUES (?, ?, ?, 'active', ?, ?)`).run(id, userId, showId, now, expiresAt)
        const assign = db.prepare(`UPDATE show_seats SET hold_id = ?
          WHERE show_id = ? AND seat_id = ? AND hold_id IS NULL AND booking_id IS NULL`)
        for (const seatId of sortedSeatIds) {
          if (assign.run(id, showId, seatId).changes !== 1) {
            throw new Error('Failed to assign validated seat')
          }
        }
        return { id, showId, seatIds: sortedSeatIds, expiresAt: expiresAtIso }
      })
    },
  }
}
