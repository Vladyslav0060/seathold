import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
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

const hold = (seatIds: string[], token = alice, show = showId) =>
  request(app).post('/holds').auth(token, { type: 'bearer' }).send({ showId: show, seatIds })
const seats = (token = alice, show = showId) =>
  request(app).get(`/shows/${show}/seats`).auth(token, { type: 'bearer' })
const state = (body: { seats: { id: string; state: string }[] }, id: string) =>
  body.seats.find(seat => seat.id === id)?.state
const assigned = () => db.prepare(`SELECT seat_id, hold_id FROM show_seats
  WHERE show_id = ? AND hold_id IS NOT NULL ORDER BY seat_id`).all(showId)
const holdCount = () => db.prepare('SELECT count(*) AS count FROM holds').get()?.count

describe('seat holds API', () => {
  it('lists the complete seat layout and acquires one or several seats for the authenticated owner', async () => {
    const initial = await seats()
    expect(initial.status).toBe(200)
    expect(initial.headers['cache-control']).toBe('no-store')
    expect(initial.body).toEqual({ show: expect.objectContaining({ id: showId, name: expect.any(String),
      type: expect.any(String), city: expect.any(String), startsAt: expect.any(String) }),
    seats: expect.any(Array), activeHolds: [], selectedHoldStatus: null, serverNow: initialTime })
    expect(initial.body.seats).toEqual(Array.from({ length: 100 }, (_, index) => {
      const rowNumber = Math.floor(index / 10) + 1
      const seatNumber = index % 10 + 1
      return { id: `seat-${rowNumber}-${seatNumber}`, rowNumber, seatNumber, state: 'available' }
    }))
    const single = await hold(['seat-1-1'])
    expect(single.status).toBe(201)
    expect(single.body).toEqual({
      id: expect.any(String), showId, seatIds: ['seat-1-1'], expiresAt: '2026-01-01T12:05:00.000Z',
    })
    const multiple = await hold(['seat-1-3', 'seat-1-2'])
    expect(multiple.status).toBe(201)
    expect(multiple.body.seatIds).toEqual(['seat-1-2', 'seat-1-3'])
    expect(assigned()).toEqual([
      { seat_id: 'seat-1-1', hold_id: single.body.id },
      { seat_id: 'seat-1-2', hold_id: multiple.body.id },
      { seat_id: 'seat-1-3', hold_id: multiple.body.id },
    ])
    expect(db.prepare('SELECT user_id, status, created_at, expires_at FROM holds WHERE id = ?').get(multiple.body.id))
      .toEqual({ user_id: 'user-alice', status: 'active', created_at: Date.parse(initialTime), expires_at: Date.parse(multiple.body.expiresAt) })
    const [mine, theirs, otherShow] = await Promise.all([seats(), seats(bob), seats(bob, 'show-02')])
    for (const id of ['seat-1-1', 'seat-1-2', 'seat-1-3']) {
      expect(state(mine.body, id)).toBe('held_by_me')
      expect(state(theirs.body, id)).toBe('held_by_other')
      expect(state(otherShow.body, id)).toBe('available')
    }
    expect(mine.body.activeHolds).toEqual(expect.arrayContaining([single.body, multiple.body]))
    expect(mine.body.activeHolds).toHaveLength(2)
    expect(theirs.body.activeHolds).toEqual([])
    expect(otherShow.body.activeHolds).toEqual([])
  })

  it('returns only the current show and owner holds, with the selected hold status', async () => {
    const mine = (await hold(['seat-1-2', 'seat-1-10', 'seat-2-2'])).body
    const another = (await hold(['seat-1-3'])).body
    const otherOwner = (await hold(['seat-1-4'], bob)).body
    const otherShow = (await hold(['seat-1-2'], alice, 'show-02')).body
    const selected = await seats().query({ holdId: mine.id })
    expect(selected.status).toBe(200)
    expect(selected.body.selectedHoldStatus).toBe('active')
    expect(selected.body.activeHolds).toHaveLength(2)
    expect(selected.body.activeHolds).toEqual(expect.arrayContaining([mine, another]))
    expect(selected.body.activeHolds).not.toContainEqual(otherOwner)
    expect(JSON.stringify(selected.body)).not.toContain(otherOwner.id)
    expect(JSON.stringify(selected.body)).not.toContain(otherShow.id)
    for (const id of ['unknown', otherOwner.id, otherShow.id]) {
      const response = await seats().query({ holdId: id })
      expect(response.status).toBe(200)
      expect(response.body.selectedHoldStatus).toBeNull()
    }
    expect((await seats(bob).query({ holdId: mine.id })).body.selectedHoldStatus).toBeNull()
    expect((await seats(alice, 'show-02').query({ holdId: mine.id })).body.selectedHoldStatus).toBeNull()
    for (const query of ['holdId=', 'holdId=+abc', 'holdId=a&holdId=b']) {
      const response = await request(app).get(`/shows/${showId}/seats?${query}`).auth(alice, { type: 'bearer' })
      expect(response.status).toBe(400)
      expect(response.body.error.code).toBe('INVALID_INPUT')
    }
  })

  it('projects selected terminal statuses without exposing tickets or booking details', async () => {
    const cancelled = (await hold(['seat-1-1'])).body.id
    const paid = (await hold(['seat-1-2'])).body.id
    const expiring = (await hold(['seat-1-3'])).body.id
    expect((await request(app).post(`/holds/${cancelled}/cancel`).auth(alice, { type: 'bearer' })).status).toBe(200)
    const purchase = await request(app).post(`/holds/${paid}/pay`).auth(alice, { type: 'bearer' })
      .send({ result: 'success' })
    expect(purchase.status).toBe(200)
    const ticket = purchase.body.booking.seats[0].qrPayload
    expect(ticket).toMatch(/^seathold:v1:/)
    clock.advance(299_999)
    const unexpired = await seats().query({ holdId: expiring })
    expect(unexpired.body.selectedHoldStatus).toBe('active')
    expect(unexpired.body.activeHolds).toHaveLength(1)
    clock.advance(1)
    for (const [id, status] of [[cancelled, 'cancelled'], [paid, 'confirmed'], [expiring, 'expired']]) {
      const response = await seats().query({ holdId: id })
      expect(response.status).toBe(200)
      expect(response.body.selectedHoldStatus).toBe(status)
      expect(response.body.serverNow).toBe('2026-01-01T12:05:00.000Z')
      expect(response.body.activeHolds).toEqual([])
      expect(JSON.stringify(response.body)).not.toContain(ticket)
      expect(response.body).not.toHaveProperty('bookings')
      expect((await seats(bob).query({ holdId: id })).body.selectedHoldStatus).toBeNull()
    }
    expect(db.prepare('SELECT status FROM holds WHERE id = ?').get(expiring)).toEqual({ status: 'active' })
    expect((await hold(['seat-1-3'], bob)).status).toBe(201)
    expect((await seats().query({ holdId: expiring })).body.selectedHoldStatus).toBe('expired')
  })

  it('rejects acquisition by either owner or another user and preserves all other seats', async () => {
    const first = await hold(['seat-1-2'])
    expect(first.status).toBe(201)
    for (const token of [bob, alice]) {
      const conflict = await hold(['seat-1-1', 'seat-1-2'], token)
      expect(conflict.status).toBe(409)
      expect(conflict.body.error.code).toBe('SEAT_UNAVAILABLE')
    }
    expect(holdCount()).toBe(1)
    expect(assigned()).toEqual([{ seat_id: 'seat-1-2', hold_id: first.body.id }])
    expect(state((await seats(bob)).body, 'seat-1-1')).toBe('available')
  })

  it('accepts a hold covering the full 100-seat layout', async () => {
    const layout = await seats()
    const response = await hold(layout.body.seats.map((seat: { id: string }) => seat.id))
    expect(response.status).toBe(201)
    expect(response.body.seatIds).toHaveLength(100)
    expect(holdCount()).toBe(1)
    expect(assigned()).toHaveLength(100)
    expect(assigned().every(seat => seat.hold_id === response.body.id)).toBe(true)
  })

  it('reports sold seats and rejects requests containing them atomically', async () => {
    const first = await hold(['seat-1-2'])
    expect(first.status).toBe(201)
    db.prepare("UPDATE holds SET status = 'confirmed' WHERE id = ?").run(first.body.id)
    db.prepare(`INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
      VALUES ('booking-1', ?, 'user-alice', ?, ?)`).run(first.body.id, showId, clock.now().getTime())
    db.prepare("UPDATE show_seats SET hold_id = NULL, booking_id = 'booking-1' WHERE hold_id = ?").run(first.body.id)
    for (const token of [alice, bob]) {
      expect(state((await seats(token)).body, 'seat-1-2')).toBe('sold')
    }
    clock.advance(300_000)
    expect((await hold(['seat-1-1', 'seat-1-2'], bob)).status).toBe(409)
    expect(holdCount()).toBe(1)
    expect(assigned()).toEqual([])
    expect(db.prepare("SELECT booking_id FROM show_seats WHERE show_id = ? AND seat_id = 'seat-1-2'").get(showId))
      .toEqual({ booking_id: 'booking-1' })
  })

  it('reclaims the entire expired hold at the exact expiry boundary', async () => {
    const first = await hold(['seat-1-1', 'seat-1-2'])
    expect(first.status).toBe(201)
    clock.advance(299_999)
    expect(state((await seats(bob)).body, 'seat-1-1')).toBe('held_by_other')
    expect((await hold(['seat-1-1'], bob)).status).toBe(409)
    clock.advance(1)
    const expired = await seats(bob)
    expect(state(expired.body, 'seat-1-1')).toBe('available')
    expect(state(expired.body, 'seat-1-2')).toBe('available')
    expect(db.prepare('SELECT status FROM holds WHERE id = ?').get(first.body.id)).toEqual({ status: 'active' })
    const replacement = await hold(['seat-1-1'], bob)
    expect(replacement.status).toBe(201)
    expect(replacement.body.expiresAt).toBe('2026-01-01T12:10:00.000Z')
    expect(assigned()).toEqual([{ seat_id: 'seat-1-1', hold_id: replacement.body.id }])
    expect(db.prepare('SELECT status FROM holds WHERE id = ?').get(first.body.id)).toEqual({ status: 'expired' })
    expect(state((await seats(bob)).body, 'seat-1-2')).toBe('available')
    expect(state((await seats(alice)).body, 'seat-1-1')).toBe('held_by_other')
  })

  it('rolls back expiration cleanup too if another target seat is unavailable', async () => {
    const expired = await hold(['seat-1-1', 'seat-1-3'])
    clock.advance(1000)
    const active = await hold(['seat-1-2'])
    clock.advance(299_000)
    const before = assigned()
    expect((await hold(['seat-1-1', 'seat-1-2'], bob)).status).toBe(409)
    expect(assigned()).toEqual(before)
    expect(holdCount()).toBe(2)
    expect(db.prepare('SELECT status FROM holds WHERE id = ?').get(expired.body.id)).toEqual({ status: 'active' })
    expect(db.prepare('SELECT status FROM holds WHERE id = ?').get(active.body.id)).toEqual({ status: 'active' })
    expect(state((await seats(bob)).body, 'seat-1-1')).toBe('available')
  })

  it('uses the configured duration', async () => {
    app = createApp({ db, clock, holdDurationSeconds: 2 })
    const first = await hold(['seat-1-1'])
    expect(first.status).toBe(201)
    expect(first.body.expiresAt).toBe('2026-01-01T12:00:02.000Z')
    clock.advance(2000)
    expect((await hold(['seat-1-1'], bob)).status).toBe(201)
  })

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])('rejects invalid hold duration %s', duration => {
    expect(() => createApp({ db, clock, holdDurationSeconds: duration })).toThrow('HOLD_DURATION_SECONDS')
  })

  it('rejects missing and invalid authentication for both endpoints', async () => {
    expect((await request(app).get(`/shows/${showId}/seats`)).status).toBe(401)
    expect((await request(app).post('/holds').send({ showId, seatIds: ['seat-1-1'] })).status).toBe(401)
    expect((await seats('invalid')).status).toBe(401)
    expect((await hold(['seat-1-1'], 'invalid')).status).toBe(401)
    expect(holdCount()).toBe(0)
  })

  it('validates request shape, unique seats, bounds and injected identity', async () => {
    for (const body of [
      {},
      { showId, seatIds: [] },
      { showId, seatIds: ['seat-1-1', 'seat-1-1'] },
      { showId, seatIds: Array.from({ length: 101 }, (_, index) => `seat-${index}`) },
      { showId, seatIds: [''] },
      { showId, seatIds: [1] },
      { showId: ' ', seatIds: ['seat-1-1'] },
      { showId, seatIds: ['seat-1-1'], userId: 'user-bob' },
    ]) {
      const invalid = await request(app).post('/holds').auth(alice, { type: 'bearer' }).send(body)
      expect(invalid.status).toBe(400)
      expect(invalid.body.error.code).toBe('INVALID_INPUT')
    }
    expect((await request(app).post('/holds?userId=user-bob').auth(alice, { type: 'bearer' })
      .send({ showId, seatIds: ['seat-1-1'] })).status).toBe(400)
    expect((await seats().query({ userId: 'user-bob' })).status).toBe(400)
    expect((await seats().send({ userId: 'user-bob' })).status).toBe(400)
    expect(holdCount()).toBe(0)
    expect(assigned()).toEqual([])
  })

  it('distinguishes an unknown show from an unavailable seat ID', async () => {
    for (const response of [await seats(alice, 'missing'), await hold(['seat-1-1'], alice, 'missing')]) {
      expect(response.status).toBe(404)
      expect(response.body.error.code).toBe('SHOW_NOT_FOUND')
    }
    const response = await hold(['seat-1-1', 'unknown-seat'])
    expect(response.status).toBe(409)
    expect(response.body.error.code).toBe('SEAT_UNAVAILABLE')
    expect(holdCount()).toBe(0)
    expect(assigned()).toEqual([])
  })

  it('rolls back a database failure during assignment and returns an internal error', async () => {
    db.exec(`CREATE TRIGGER reject_assignment BEFORE UPDATE OF hold_id ON show_seats
      WHEN NEW.hold_id IS NOT NULL AND NEW.seat_id = 'seat-1-2'
      BEGIN SELECT RAISE(ABORT, 'test assignment failure'); END`)
    const logging = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const response = await hold(['seat-1-1', 'seat-1-2'])
      expect(response.status).toBe(500)
      expect(response.body.error.code).toBe('INTERNAL_ERROR')
      expect(logging).toHaveBeenCalled()
      expect(holdCount()).toBe(0)
      expect(assigned()).toEqual([])
      db.exec('DROP TRIGGER reject_assignment')
      expect((await hold(['seat-1-1', 'seat-1-2'])).status).toBe(201)
    } finally {
      logging.mockRestore()
    }
  })
})

it('allows exactly one competing acquisition from two independent SQLite connections', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'seathold-holds-'))
  const path = join(directory, 'test.sqlite')
  const persisted = openDatabase(path)
  const workers: Worker[] = []
  try {
    migrate(persisted)
    seed(persisted, clock)
    const barrier = new Int32Array(new SharedArrayBuffer(4))
    for (const userId of ['user-alice', 'user-bob']) {
      // Each worker loads the actual service and opens its own database connection.
      workers.push(new Worker(`
        const { parentPort, workerData } = require('node:worker_threads')
        async function compete() {
          const { tsImport } = await import('tsx/esm/api')
          const { openDatabase } = await tsImport(workerData.database, workerData.database)
          const { createHolds, HoldError } = await tsImport(workerData.holds, workerData.holds)
          const db = openDatabase(workerData.path)
          try {
            const holds = createHolds(db, { now: () => new Date(workerData.now) })
            parentPort.postMessage('ready')
            Atomics.wait(workerData.barrier, 0, 0)
            try {
              const acquired = holds.acquire(workerData.showId, ['seat-1-1', 'seat-1-2'], workerData.userId)
              parentPort.postMessage({ id: acquired.id, userId: workerData.userId })
            } catch (error) {
              if (!(error instanceof HoldError)) throw error
              parentPort.postMessage({ code: error.code })
            }
          } finally {
            db.close()
          }
        }
        compete()
      `, {
        eval: true,
        execArgv: [],
        workerData: {
          database: new URL('./db/database.ts', import.meta.url).href,
          holds: new URL('./holds.ts', import.meta.url).href,
          path, userId, showId, now: initialTime, barrier,
        },
      }))
    }
    expect(await Promise.all(workers.map(worker => once(worker, 'message')))).toEqual([['ready'], ['ready']])
    const responses = Promise.all(workers.map(worker => once(worker, 'message')))
    Atomics.store(barrier, 0, 1)
    Atomics.notify(barrier, 0)
    const results = (await responses).flat()
    expect(results).toContainEqual({ code: 'SEAT_UNAVAILABLE' })
    const winner = results.find(result => 'id' in result)
    expect(winner).toBeDefined()
    expect(persisted.prepare('SELECT id, user_id, status FROM holds').all())
      .toEqual([{ id: winner.id, user_id: winner.userId, status: 'active' }])
    expect(persisted.prepare('SELECT seat_id, hold_id FROM show_seats WHERE hold_id IS NOT NULL ORDER BY seat_id').all())
      .toEqual([{ seat_id: 'seat-1-1', hold_id: winner.id }, { seat_id: 'seat-1-2', hold_id: winner.id }])
    expect(persisted.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()))
    persisted.close()
    rmSync(directory, { recursive: true, force: true })
  }
}, 15_000)
