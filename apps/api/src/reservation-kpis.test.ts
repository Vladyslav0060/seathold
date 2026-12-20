import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.js'
import { FakeClock } from './clock.js'
import { openDatabase, writeTransaction } from './db/database.js'
import { migrate } from './db/schema.js'

const initialTime = Date.parse('2026-01-01T12:00:00.000Z')
const showId = 'test-show'
const buyers = Array.from({ length: 50 }, (_, index) => ({
  id: `buyer-${index + 1}`,
  token: (index + 1).toString(16).padStart(64, '0'),
}))

let directory: string
let path: string
let db: DatabaseSync
let clock: FakeClock
let app: ReturnType<typeof createApp>

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'seathold-kpis-'))
  path = join(directory, 'test.sqlite')
  db = openDatabase(path)
  clock = new FakeClock(new Date(initialTime))
  migrate(db)
  writeTransaction(db, () => {
    db.exec(`
      INSERT INTO venues (id, name) VALUES ('test-venue', 'Test Venue');
      INSERT INTO seats (id, venue_id, row_number, seat_number) VALUES
        ('seat-1', 'test-venue', 1, 1), ('seat-2', 'test-venue', 1, 2);
    `)
    db.prepare(`INSERT INTO shows (id, venue_id, name, type, city, starts_at)
      VALUES (?, 'test-venue', 'Test Show', 'concert', 'Test City', ?)`)
      .run(showId, initialTime + 86_400_000)
    db.prepare(`INSERT INTO show_seats (show_id, seat_id, venue_id)
      SELECT ?, id, venue_id FROM seats`).run(showId)

    const user = db.prepare('INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)')
    const session = db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
      VALUES (?, ?, ?, ?)`)
    for (const buyer of buyers) {
      user.run(buyer.id, `${buyer.id}@example.com`, 'unused-in-session-tests')
      session.run(createHash('sha256').update(buyer.token).digest('hex'), buyer.id,
        initialTime, initialTime + 86_400_000)
    }
  })
  app = createApp({ db, clock })
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const acquire = (token: string, seatIds: string[]) =>
  request(app).post('/holds').auth(token, { type: 'bearer' }).send({ showId, seatIds })
const layout = (token: string) =>
  request(app).get(`/shows/${showId}/seats`).auth(token, { type: 'bearer' })
const holds = () => db.prepare('SELECT id, user_id, status, expires_at FROM holds ORDER BY created_at, id').all()
const seats = () => db.prepare('SELECT seat_id, hold_id, booking_id FROM show_seats ORDER BY seat_id').all()

async function startContendingServers(workerCount: number, workers: Worker[]) {
  const barrier = new Int32Array(new SharedArrayBuffer(8))
  // Separate event loops and database connections exercise SQLite write contention.
  // The first HTTP request on each server waits until every server has a contender.
  return Promise.all(Array.from({ length: workerCount }, () => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads')
      const { createServer } = require('node:http')
      async function start() {
        const { tsImport } = await import('tsx/esm/api')
        const { openDatabase } = await tsImport(workerData.database, workerData.database)
        const { createApp } = await tsImport(workerData.app, workerData.app)
        const db = openDatabase(workerData.path)
        const app = createApp({ db, clock: { now: () => new Date(workerData.now) } })
        let firstRequest = true
        const server = createServer((request, response) => {
          if (firstRequest) {
            firstRequest = false
            if (Atomics.add(workerData.barrier, 0, 1) + 1 === workerData.workerCount) {
              Atomics.store(workerData.barrier, 1, 1)
              Atomics.notify(workerData.barrier, 1)
            } else {
              Atomics.wait(workerData.barrier, 1, 0)
            }
          }
          app(request, response)
        })
        server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port))
      }
      start()
    `, {
      eval: true,
      execArgv: [],
      workerData: {
        database: new URL('./db/database.ts', import.meta.url).href,
        app: new URL('./app.ts', import.meta.url).href,
        path, now: initialTime, barrier, workerCount,
      },
    })
    workers.push(worker)
    return once(worker, 'message').then(([port]) => port as number)
  }))
}

describe('required reservation KPIs', () => {
  it('allows exactly one of 50 competing buyers to hold the same seat', async () => {
    const workerCount = 5
    const workers: Worker[] = []
    try {
      const ports = await startContendingServers(workerCount, workers)

      const results = await Promise.all(buyers.map(async (buyer, index) => {
        const response = await fetch(`http://127.0.0.1:${ports[index % workerCount]}/holds`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${buyer.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ showId, seatIds: ['seat-1'] }),
          signal: AbortSignal.timeout(15_000),
        })
        return { buyer, status: response.status, body: await response.json() }
      }))
      const winners = results.filter(result => result.status === 201)
      const conflicts = results.filter(result => result.status === 409)
      expect(winners).toHaveLength(1)
      expect(conflicts).toHaveLength(49)
      for (const conflict of conflicts) {
        expect(conflict.body.error.code).toBe('SEAT_UNAVAILABLE')
      }
      const winner = winners[0]
      expect(winner.body).toEqual({
        id: expect.any(String), showId, seatIds: ['seat-1'],
        expiresAt: new Date(initialTime + 300_000).toISOString(),
      })
      expect(holds()).toEqual([{
        id: winner.body.id, user_id: winner.buyer.id, status: 'active', expires_at: initialTime + 300_000,
      }])
      expect(seats()).toEqual([
        { seat_id: 'seat-1', hold_id: winner.body.id, booking_id: null },
        { seat_id: 'seat-2', hold_id: null, booking_id: null },
      ])
      expect(db.prepare('SELECT * FROM bookings').all()).toEqual([])
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      await Promise.all(workers.map(worker => worker.terminate()))
    }
  }, 30_000)

  it('makes a held seat available at expiry and persists its new owner after reacquisition', async () => {
    const [first, second] = buyers
    const original = await acquire(first.token, ['seat-1'])
    expect(original.status).toBe(201)
    clock.advance(299_999)
    const before = await layout(second.token)
    expect(before.status).toBe(200)
    expect(before.body.seats[0]).toMatchObject({ id: 'seat-1', state: 'held_by_other' })
    expect((await acquire(second.token, ['seat-1'])).status).toBe(409)

    clock.advance(1)
    const expired = await layout(second.token)
    expect(expired.status).toBe(200)
    expect(expired.body.seats[0]).toMatchObject({ id: 'seat-1', state: 'available' })
    const replacement = await acquire(second.token, ['seat-1'])
    expect(replacement.status).toBe(201)
    expect(holds()).toEqual([
      { id: original.body.id, user_id: first.id, status: 'expired', expires_at: initialTime + 300_000 },
      { id: replacement.body.id, user_id: second.id, status: 'active', expires_at: initialTime + 600_000 },
    ])
    expect(seats()).toEqual([
      { seat_id: 'seat-1', hold_id: replacement.body.id, booking_id: null },
      { seat_id: 'seat-2', hold_id: null, booking_id: null },
    ])
  })

  it('leaves every seat unchanged when any seat in a multi-seat request is unavailable', async () => {
    const [first, second] = buyers
    const original = await acquire(first.token, ['seat-2'])
    expect(original.status).toBe(201)
    const conflict = await acquire(second.token, ['seat-1', 'seat-2'])
    expect(conflict.status).toBe(409)
    expect(conflict.body.error.code).toBe('SEAT_UNAVAILABLE')
    expect(holds()).toEqual([{
      id: original.body.id, user_id: first.id, status: 'active', expires_at: initialTime + 300_000,
    }])
    expect(seats()).toEqual([
      { seat_id: 'seat-1', hold_id: null, booking_id: null },
      { seat_id: 'seat-2', hold_id: original.body.id, booking_id: null },
    ])
    const available = await layout(second.token)
    expect(available.status).toBe(200)
    expect(available.body.seats[0]).toMatchObject({ id: 'seat-1', state: 'available' })
  })
})


it('returns the same ticket tokens for concurrent successful payments across independent connections', async () => {
  const [buyer] = buyers
  const held = await acquire(buyer.token, ['seat-1', 'seat-2'])
  expect(held.status).toBe(201)
  const holdId = held.body.id as string
  const workers: Worker[] = []
  try {
    const ports = await startContendingServers(2, workers)
    const responses = await Promise.all(ports.map(port => fetch(`http://127.0.0.1:${port}/holds/${holdId}/pay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${buyer.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ result: 'success' }),
      signal: AbortSignal.timeout(15_000),
    })))
    expect(responses.map(response => response.status)).toEqual([200, 200])
    const [first, second] = await Promise.all(responses.map(response => response.json()))
    expect(second).toEqual(first)
    expect(db.prepare('SELECT id FROM bookings').all()).toEqual([{ id: first.booking.id }])
    const tokens = db.prepare('SELECT ticket_token FROM show_seats ORDER BY seat_id').all().map(row => row.ticket_token)
    expect(tokens).toEqual([expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)])
    expect(new Set(tokens).size).toBe(2)
    expect(first.booking.seats.map((seat: { qrPayload: string }) => seat.qrPayload))
      .toEqual(tokens.map(token => `seathold:v1:${token}`))
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()))
  }
}, 30_000)

it('serializes cancellation and payment across independent SQLite connections', async () => {
  const [buyer, nextBuyer] = buyers
  const held = await acquire(buyer.token, ['seat-1', 'seat-2'])
  expect(held.status).toBe(201)
  const holdId = held.body.id as string
  const workers: Worker[] = []
  try {
    const [cancelPort, payPort] = await startContendingServers(2, workers)
    const headers = { Authorization: `Bearer ${buyer.token}`, 'Content-Type': 'application/json' }
    const [cancelled, paid] = await Promise.all([
      fetch(`http://127.0.0.1:${cancelPort}/holds/${holdId}/cancel`, {
        method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(15_000),
      }),
      fetch(`http://127.0.0.1:${payPort}/holds/${holdId}/pay`, {
        method: 'POST', headers, body: JSON.stringify({ result: 'success' }), signal: AbortSignal.timeout(15_000),
      }),
    ])
    expect([cancelled.status, paid.status].sort()).toEqual([200, 409])
    const [cancelBody, payBody] = await Promise.all([cancelled.json(), paid.json()])
    const bookingRows = db.prepare('SELECT * FROM bookings').all()
    const ticketTokens = db.prepare('SELECT ticket_token FROM show_seats ORDER BY seat_id').all().map(seat => seat.ticket_token)
    if (cancelled.status === 200) {
      expect(cancelBody).toEqual({ holdId, status: 'cancelled' })
      expect(payBody.error.code).toBe('HOLD_CANCELLED')
      expect(holds()).toEqual([{ id: holdId, user_id: buyer.id, status: 'cancelled', expires_at: initialTime + 300_000 }])
      expect(bookingRows).toEqual([])
      expect(ticketTokens).toEqual([null, null])
      expect(seats()).toEqual(['seat-1', 'seat-2'].map(seat_id => ({ seat_id, hold_id: null, booking_id: null })))
      expect((await acquire(nextBuyer.token, ['seat-1', 'seat-2'])).status).toBe(201)
    } else {
      expect(cancelBody.error.code).toBe('HOLD_ALREADY_CONFIRMED')
      expect(holds()).toEqual([{ id: holdId, user_id: buyer.id, status: 'confirmed', expires_at: initialTime + 300_000 }])
      expect(bookingRows).toEqual([expect.objectContaining({ id: payBody.booking.id, hold_id: holdId, user_id: buyer.id })])
      expect(seats()).toEqual(['seat-1', 'seat-2'].map(seat_id => ({ seat_id, hold_id: null, booking_id: payBody.booking.id })))
      expect(ticketTokens).toEqual([expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)])
      expect(new Set(ticketTokens).size).toBe(2)
      expect(payBody.booking.seats.map((seat: { qrPayload: string }) => seat.qrPayload))
        .toEqual(ticketTokens.map(token => `seathold:v1:${token}`))
      expect((await acquire(nextBuyer.token, ['seat-1', 'seat-2'])).status).toBe(409)
    }
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()))
  }
}, 30_000)

it('never releases another buyer’s replacement hold during concurrent cancellation and acquisition', async () => {
  const [buyer, nextBuyer] = buyers
  const held = await acquire(buyer.token, ['seat-1', 'seat-2'])
  expect(held.status).toBe(201)
  const originalId = held.body.id as string
  const workers: Worker[] = []
  try {
    const [cancelPort, acquirePort] = await startContendingServers(2, workers)
    const [cancelled, acquired] = await Promise.all([
      fetch(`http://127.0.0.1:${cancelPort}/holds/${originalId}/cancel`, {
        method: 'POST', headers: { Authorization: `Bearer ${buyer.token}` }, signal: AbortSignal.timeout(15_000),
      }),
      fetch(`http://127.0.0.1:${acquirePort}/holds`, {
        method: 'POST', headers: { Authorization: `Bearer ${nextBuyer.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ showId, seatIds: ['seat-1', 'seat-2'] }), signal: AbortSignal.timeout(15_000),
      }),
    ])
    expect(cancelled.status).toBe(200)
    expect(await cancelled.json()).toEqual({ holdId: originalId, status: 'cancelled' })
    let replacementId: string
    if (acquired.status === 201) {
      replacementId = (await acquired.json()).id
    } else {
      expect(acquired.status).toBe(409)
      expect((await acquired.json()).error.code).toBe('SEAT_UNAVAILABLE')
      const retry = await acquire(nextBuyer.token, ['seat-1', 'seat-2'])
      expect(retry.status).toBe(201)
      replacementId = retry.body.id
    }
    const repeated = await request(app).post(`/holds/${originalId}/cancel`).auth(buyer.token, { type: 'bearer' })
    expect(repeated.status).toBe(200)
    expect(repeated.body).toEqual({ holdId: originalId, status: 'cancelled' })
    expect(seats()).toEqual(['seat-1', 'seat-2'].map(seat_id => ({ seat_id, hold_id: replacementId, booking_id: null })))
    expect(holds()).toHaveLength(2)
    expect(holds()).toContainEqual({ id: originalId, user_id: buyer.id, status: 'cancelled', expires_at: initialTime + 300_000 })
    expect(holds()).toContainEqual({ id: replacementId, user_id: nextBuyer.id, status: 'active', expires_at: initialTime + 300_000 })
    expect(db.prepare('SELECT * FROM bookings').all()).toEqual([])
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally { await Promise.all(workers.map(worker => worker.terminate())) }
}, 30_000)
