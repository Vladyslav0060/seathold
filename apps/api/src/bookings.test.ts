import type { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.js'
import { FakeClock } from './clock.js'
import { openDatabase } from './db/database.js'
import { migrate } from './db/schema.js'
import { seed } from './db/seed.js'

const showId = 'show-01'
const initialTime = '2026-01-01T12:00:00.000Z'
let db: DatabaseSync
let clock: FakeClock
let app: ReturnType<typeof createApp>
let alice: string
let bob: string

beforeEach(async () => {
  db = openDatabase(':memory:')
  clock = new FakeClock(new Date(initialTime))
  migrate(db)
  seed(db, clock)
  app = createApp({ db, clock })
  const [first, second] = await Promise.all([
    request(app).post('/auth/login').send({ email: 'alice@example.com', password: 'AliceDemo123!' }),
    request(app).post('/auth/login').send({ email: 'bob@example.com', password: 'BobDemo123!' }),
  ])
  expect(first.status).toBe(200)
  expect(second.status).toBe(200)
  alice = first.body.token
  bob = second.body.token
})
afterEach(() => db.close())

async function hold(seatIds = ['seat-1-2', 'seat-1-1'], token = alice) {
  const response = await request(app).post('/holds').auth(token, { type: 'bearer' }).send({ showId, seatIds })
  expect(response.status).toBe(201)
  return response.body.id as string
}
const pay = (id: string, result = 'success', token = alice) =>
  request(app).post(`/holds/${id}/pay`).auth(token, { type: 'bearer' }).send({ result })
const cancel = (id: string, token = alice) =>
  request(app).post(`/holds/${id}/cancel`).auth(token, { type: 'bearer' })
const bookings = (token = alice) => request(app).get('/me/bookings').auth(token, { type: 'bearer' })
const bookingRows = () => db.prepare('SELECT * FROM bookings ORDER BY id').all()
const holdRow = (id: string) => db.prepare('SELECT * FROM holds WHERE id = ?').get(id)
const assigned = () => db.prepare(`SELECT seat_id, hold_id, booking_id FROM show_seats
  WHERE show_id = ? AND (hold_id IS NOT NULL OR booking_id IS NOT NULL) ORDER BY seat_id`).all(showId)
const issuedTokens = () => db.prepare('SELECT ticket_token FROM show_seats WHERE ticket_token IS NOT NULL ORDER BY show_id, seat_id')
  .all().map(row => row.ticket_token)
const payloadPattern = /^seathold:v1:[A-Za-z0-9_-]{43}$/

describe('checkout and bookings API', () => {
  it('confirms all held seats and returns the booking with show, seats and server time', async () => {
    const id = await hold()
    clock.advance(299_999)
    const response = await pay(id)
    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const booking = response.body.booking
    expect(response.body).toEqual({ result: 'success', booking: {
      id: expect.any(String), holdId: id, status: 'confirmed', bookedAt: clock.now().toISOString(),
      show: { id: showId, name: expect.any(String), type: expect.any(String), city: expect.any(String), startsAt: expect.any(String) },
      seats: [
        { id: 'seat-1-1', rowNumber: 1, seatNumber: 1, qrPayload: expect.stringMatching(payloadPattern) },
        { id: 'seat-1-2', rowNumber: 1, seatNumber: 2, qrPayload: expect.stringMatching(payloadPattern) },
      ],
    } })
    expect(new Set(issuedTokens()).size).toBe(2)
    expect(booking.seats.map((seat: { qrPayload: string }) => seat.qrPayload))
      .toEqual(issuedTokens().map(token => `seathold:v1:${token}`))
    const catalogue = await request(app).get('/shows')
    expect(booking.show).toEqual(catalogue.body.shows.find((show: { id: string }) => show.id === showId))
    expect(bookingRows()).toEqual([{ id: booking.id, hold_id: id, user_id: 'user-alice', show_id: showId,
      status: 'confirmed', booked_at: clock.now().getTime() }])
    expect(holdRow(id)?.status).toBe('confirmed')
    expect(assigned()).toEqual(['seat-1-1', 'seat-1-2'].map(seat_id => ({ seat_id, hold_id: null, booking_id: booking.id })))
    for (const token of [alice, bob]) {
      const layout = await request(app).get(`/shows/${showId}/seats`).auth(token, { type: 'bearer' })
      expect(layout.body.seats.slice(0, 2).map((seat: { state: string }) => seat.state)).toEqual(['sold', 'sold'])
      expect(JSON.stringify(layout.body)).not.toContain('seathold:v1:')
      expect(JSON.stringify(layout.body)).not.toContain('ticket_token')
    }
    expect((await bookings()).body.bookings).toEqual([booking])
    expect((await bookings(bob)).body.bookings).toEqual([])
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('leaves a failed payment unchanged and allows a later successful retry', async () => {
    const id = await hold()
    const before = holdRow(id)
    const seatsBefore = assigned()
    clock.advance(1000)
    const failure = await pay(id, 'failure')
    expect(failure.status).toBe(200)
    expect(failure.body).toEqual({ result: 'failure' })
    expect(holdRow(id)).toEqual(before)
    expect(assigned()).toEqual(seatsBefore)
    expect(bookingRows()).toEqual([])
    expect(issuedTokens()).toEqual([])
    expect((await bookings()).body.bookings).toEqual([expect.objectContaining({ holdId: id, status: 'pending', expiresAt: new Date(Number(before?.expires_at)).toISOString() })])
    expect((await pay(id)).status).toBe(200)
    expect(bookingRows()).toHaveLength(1)
  })

  it('rejects payment at the exact expiration boundary, before and after the seats are reclaimed', async () => {
    const id = await hold()
    await pay(id, 'failure')
    clock.advance(300_000)
    for (const result of ['success', 'failure']) {
      const late = await pay(id, result)
      expect(late.status).toBe(409)
      expect(late.body.error.code).toBe('HOLD_EXPIRED')
    }
    expect(bookingRows()).toEqual([])
    expect(issuedTokens()).toEqual([])
    const replacement = await hold(['seat-1-1'], bob)
    const before = assigned()
    const late = await pay(id)
    expect(late.status).toBe(409)
    expect(late.body.error.code).toBe('HOLD_EXPIRED')
    expect(assigned()).toEqual(before)
    expect(holdRow(replacement)?.status).toBe('active')
    expect(bookingRows()).toEqual([])
    const purchased = await pay(replacement, 'success', bob)
    expect(purchased.status).toBe(200)
    expect((await pay(id)).body.error.code).toBe('HOLD_EXPIRED')
    expect(bookingRows()).toHaveLength(1)
    expect((await bookings()).body.bookings).toEqual([])
    expect((await bookings(bob)).body.bookings).toEqual([purchased.body.booking])
  })

  it('returns the original booking for simultaneous success requests and retries after expiration', async () => {
    const id = await hold()
    const [first, second] = await Promise.all([pay(id), pay(id)])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(second.body).toEqual(first.body)
    clock.advance(300_000)
    const retry = await pay(id)
    expect(retry.status).toBe(200)
    expect(retry.body).toEqual(first.body)
    expect(bookingRows()).toHaveLength(1)
    const failure = await pay(id, 'failure')
    expect(failure.status).toBe(409)
    expect(failure.body.error.code).toBe('HOLD_ALREADY_CONFIRMED')
    expect((await bookings()).body.bookings).toEqual([first.body.booking])
  })

  it('scopes payment and listing to the authenticated user', async () => {
    const aliceHold = await hold(['seat-1-1'])
    for (const id of [aliceHold, 'unknown-hold']) {
      for (const result of ['success', 'failure']) {
        const denied = await pay(id, result, bob)
        expect(denied.status).toBe(404)
        expect(denied.body.error.code).toBe('HOLD_NOT_FOUND')
      }
    }
    const first = await pay(aliceHold)
    expect(first.status).toBe(200)
    expect((await pay(aliceHold, 'success', bob)).status).toBe(404)
    const bobHold = await hold(['seat-1-2'], bob)
    const second = await pay(bobHold, 'success', bob)
    expect(second.status).toBe(200)
    clock.advance(1000)
    const third = await pay(await hold(['seat-1-3']))
    expect(third.status).toBe(200)
    expect((await bookings()).body.bookings).toEqual([third.body.booking, first.body.booking])
    const other = await bookings(bob)
    expect(other.headers['cache-control']).toBe('no-store')
    expect(other.body.bookings).toEqual([second.body.booking])
    expect(issuedTokens()).toHaveLength(3)
    expect(new Set(issuedTokens()).size).toBe(3)
    expect(JSON.stringify(other.body)).not.toContain(first.body.booking.seats[0].qrPayload)
    expect(JSON.stringify(other.body)).not.toContain(third.body.booking.seats[0].qrPayload)
  })

  it('requires authentication and rejects malformed inputs or injected identity', async () => {
    const id = await hold()
    expect((await request(app).post(`/holds/${id}/pay`).send({ result: 'success' })).status).toBe(401)
    expect((await request(app).get('/me/bookings')).status).toBe(401)
    expect((await pay(id, 'success', 'invalid')).status).toBe(401)
    expect((await bookings('invalid')).status).toBe(401)
    for (const body of [{}, { result: 'pending' }, { result: true }, { result: 'success', userId: 'user-bob' }]) {
      const response = await request(app).post(`/holds/${id}/pay`).auth(alice, { type: 'bearer' }).send(body)
      expect(response.status).toBe(400)
      expect(response.body.error.code).toBe('INVALID_INPUT')
    }
    expect((await pay(id).query({ userId: 'user-bob' })).status).toBe(400)
    expect((await bookings().query({ userId: 'user-bob' })).status).toBe(400)
    expect((await bookings().send({ userId: 'user-bob' })).status).toBe(400)
    expect(holdRow(id)?.status).toBe('active')
    expect(bookingRows()).toEqual([])
    expect(issuedTokens()).toEqual([])
  })

  it('lists pending and confirmed reservations in one owner-scoped response with server timestamps', async () => {
    const confirmed = (await pay(await hold(['seat-1-3']))).body.booking
    clock.advance(1000)
    const id = await hold()
    const foreign = await hold(['seat-1-4'], bob)
    const pending = {
      id, holdId: id, status: 'pending', createdAt: clock.now().toISOString(),
      expiresAt: new Date(clock.now().getTime() + 300_000).toISOString(), show: confirmed.show,
      seats: [{ id: 'seat-1-1', rowNumber: 1, seatNumber: 1 }, { id: 'seat-1-2', rowNumber: 1, seatNumber: 2 }],
    }
    expect((await bookings()).body).toEqual({ bookings: [pending, confirmed], serverNow: clock.now().toISOString() })
    expect((await bookings(bob)).body.bookings).toEqual([expect.objectContaining({ holdId: foreign, status: 'pending' })])
    clock.advance(299_999)
    expect((await bookings()).body.bookings).toEqual([pending, confirmed])
    clock.advance(1)
    expect((await bookings()).body).toEqual({ bookings: [confirmed], serverNow: clock.now().toISOString() })
    expect(holdRow(id)?.status).toBe('active')
    const expired = await cancel(id)
    expect(expired.status).toBe(409)
    expect(expired.body.error.code).toBe('HOLD_EXPIRED')
    expect(holdRow(id)?.status).toBe('active')
    const replacement = await hold(['seat-1-1'], bob)
    const after = assigned()
    expect((await cancel(id)).body.error.code).toBe('HOLD_EXPIRED')
    expect(assigned()).toEqual(after)
    expect(holdRow(replacement)?.status).toBe('active')
  })

  it('cancels the whole hold atomically, releases seats, rejects payment and safely retries after reacquisition', async () => {
    const id = await hold()
    const other = await hold(['seat-1-3'])
    const cancelled = await cancel(id)
    expect(cancelled.status).toBe(200)
    expect(cancelled.headers['cache-control']).toBe('no-store')
    expect(cancelled.body).toEqual({ holdId: id, status: 'cancelled' })
    expect(holdRow(id)?.status).toBe('cancelled')
    expect(assigned()).toEqual([{ seat_id: 'seat-1-3', hold_id: other, booking_id: null }])
    expect((await bookings()).body.bookings).toEqual([expect.objectContaining({ holdId: other, status: 'pending' })])
    const layout = await request(app).get(`/shows/${showId}/seats`).auth(bob, { type: 'bearer' })
    expect(layout.body.seats.slice(0, 3).map((seat: { state: string }) => seat.state)).toEqual(['available', 'available', 'held_by_other'])
    const replacement = await hold(['seat-1-1', 'seat-1-2'], bob)
    const before = assigned()
    for (const result of ['success', 'failure']) {
      const denied = await pay(id, result)
      expect(denied.status).toBe(409)
      expect(denied.body.error.code).toBe('HOLD_CANCELLED')
    }
    expect((await cancel(id)).body).toEqual(cancelled.body)
    clock.advance(300_000)
    expect((await cancel(id)).body).toEqual(cancelled.body)
    expect(assigned()).toEqual(before)
    expect(holdRow(replacement)?.status).toBe('active')
    expect(bookingRows()).toEqual([])
    expect(issuedTokens()).toEqual([])
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('validates cancellation authentication, ownership, input and confirmed state', async () => {
    const id = await hold()
    expect((await request(app).post(`/holds/${id}/cancel`)).status).toBe(401)
    expect((await cancel(id, 'invalid')).status).toBe(401)
    for (const denied of [await cancel(id, bob), await cancel('unknown')]) {
      expect(denied.status).toBe(404)
      expect(denied.body.error.code).toBe('HOLD_NOT_FOUND')
    }
    expect((await cancel(id).query({ userId: 'user-bob' })).status).toBe(400)
    expect((await cancel(id).send({ userId: 'user-bob' })).status).toBe(400)
    expect((await cancel(' bad ')).status).toBe(400)
    expect(holdRow(id)?.status).toBe('active')
    const purchase = await pay(id)
    expect(purchase.status).toBe(200)
    const before = assigned()
    const denied = await cancel(id)
    expect(denied.status).toBe(409)
    expect(denied.body.error.code).toBe('HOLD_ALREADY_CONFIRMED')
    expect(assigned()).toEqual(before)
    expect((await pay(id)).body).toEqual(purchase.body)
  })

  it('rejects nonempty unsupported cancellation bodies without releasing seats', async () => {
    const id = await hold()
    const before = assigned()
    for (const mediaType of ['text/plain', 'application/x-www-form-urlencoded', 'application/octet-stream']) {
      const denied = await cancel(id).set('Content-Type', mediaType).send('userId=user-bob')
      expect(denied.status).toBe(400)
      expect(denied.body.error.code).toBe('INVALID_INPUT')
      expect(holdRow(id)?.status).toBe('active')
      expect(assigned()).toEqual(before)
    }
    expect((await cancel(id).send({})).status).toBe(200)
  })

  it('rolls back the cancellation status and all seats when releasing a seat fails', async () => {
    const id = await hold()
    const before = assigned()
    db.exec(`CREATE TRIGGER reject_release BEFORE UPDATE OF hold_id ON show_seats
      WHEN OLD.seat_id = 'seat-1-2' AND NEW.hold_id IS NULL
      BEGIN SELECT RAISE(ABORT, 'test release failure'); END`)
    const logging = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const response = await cancel(id)
      expect(response.status).toBe(500)
      expect(response.body.error.code).toBe('INTERNAL_ERROR')
      expect(holdRow(id)?.status).toBe('active')
      expect(assigned()).toEqual(before)
      db.exec('DROP TRIGGER reject_release')
      expect((await cancel(id)).status).toBe(200)
      expect(assigned()).toEqual([])
    } finally { logging.mockRestore() }
  })

  it('rolls back booking and seat changes when confirmation fails and supports retry', async () => {
    const id = await hold()
    const before = assigned()
    db.exec(`CREATE TRIGGER reject_confirmation BEFORE UPDATE OF status ON holds
      WHEN NEW.status = 'confirmed'
      BEGIN SELECT RAISE(ABORT, 'test confirmation failure'); END`)
    const logging = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const response = await pay(id)
      expect(response.status).toBe(500)
      expect(response.body.error.code).toBe('INTERNAL_ERROR')
      expect(logging).toHaveBeenCalled()
      expect(holdRow(id)?.status).toBe('active')
      expect(bookingRows()).toEqual([])
      expect(issuedTokens()).toEqual([])
      expect(assigned()).toEqual(before)
      db.exec('DROP TRIGGER reject_confirmation')
      expect((await pay(id)).status).toBe(200)
      expect(bookingRows()).toHaveLength(1)
    } finally {
      logging.mockRestore()
    }
  })
})
