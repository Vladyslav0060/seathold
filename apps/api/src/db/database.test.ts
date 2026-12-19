import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scryptSync } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeClock } from '../clock.js'
import { openDatabase } from './database.js'
import { migrate } from './schema.js'
import { seed } from './seed.js'

describe('database initialization', () => {
  let directory: string
  let db: DatabaseSync
  let clock: FakeClock

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'seathold-'))
    db = openDatabase(join(directory, 'test.sqlite'))
    clock = new FakeClock(new Date('2030-01-01T23:59:00Z'))
    migrate(db)
    seed(db, clock)
  })

  afterEach(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it('persists 2 usable credentials, 50 shows and a complete 10 by 10 layout per show', () => {
    db.close()
    db = openDatabase(join(directory, 'test.sqlite'))
    const users = db.prepare('SELECT email, password_hash FROM users ORDER BY email').all()
    expect(users).toHaveLength(2)
    for (const [index, password] of ['AliceDemo123!', 'BobDemo123!'].entries()) {
      const [algorithm, salt, hash] = String(users[index].password_hash).split(':')
      expect(algorithm).toBe('scrypt')
      expect(scryptSync(password, salt, 64).toString('hex')).toBe(hash)
    }
    expect(users.map(user => user.email)).toEqual(['alice@example.com', 'bob@example.com'])
    expect(db.prepare('SELECT COUNT(*) AS count FROM venues').get()?.count).toBe(1)
    expect(db.prepare('SELECT COUNT(*) AS count FROM seats').get()?.count).toBe(100)
    const layouts = db.prepare('SELECT show_id, COUNT(*) AS count FROM show_seats GROUP BY show_id').all()
    expect(layouts).toHaveLength(50)
    expect(layouts.every(layout => layout.count === 100)).toBe(true)
    for (let row = 1; row <= 10; row++) {
      expect(db.prepare('SELECT seat_number FROM seats WHERE row_number = ? ORDER BY seat_number').all(row)
        .map(seat => seat.seat_number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    }
    expect(db.prepare('SELECT MIN(starts_at) AS first, MAX(starts_at) AS last FROM shows').get())
      .toEqual({ first: Date.parse('2030-01-02T19:00:00Z'), last: Date.parse('2030-01-31T19:00:00Z') })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('preserves all data and dates after migration and seed are run again with a later clock', () => {
    const snapshot = () => ['users', 'venues', 'seats', 'shows', 'show_seats', 'migrations', 'seed_runs']
      .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
    const before = snapshot()
    clock.advance(90 * 86_400_000)
    migrate(db)
    seed(db, clock)
    expect(snapshot()).toEqual(before)
  })

  it('enforces seat identity, references, hold dates and exclusive ownership', () => {
    expect(() => db.prepare("INSERT INTO users VALUES ('other', 'ALICE@example.com', 'hash')").run()).toThrow()
    expect(() => db.prepare("INSERT INTO seats VALUES ('other', 'venue-1', 1, 1)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO seats VALUES ('other', 'venue-1', 11, 1)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO show_seats VALUES ('show-01', 'missing', 'venue-1', NULL, NULL)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO show_seats VALUES ('show-01', 'seat-1-1', 'venue-1', NULL, NULL)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO holds VALUES ('invalid', 'user-alice', 'show-01', 'active', 100, 100)").run()).toThrow()
    db.exec(`
      INSERT INTO holds VALUES ('hold-1', 'user-alice', 'show-01', 'active', 100, 200);
      INSERT INTO holds VALUES ('hold-2', 'user-alice', 'show-02', 'active', 100, 200);
      INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
        VALUES ('booking-1', 'hold-1', 'user-alice', 'show-01', 150);
    `)
    expect(() => db.prepare("INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at) VALUES ('duplicate', 'hold-1', 'user-alice', 'show-01', 150)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at) VALUES ('wrong-owner', 'hold-2', 'user-bob', 'show-02', 150)").run()).toThrow()
    expect(() => db.prepare("UPDATE show_seats SET hold_id = 'hold-2' WHERE show_id = 'show-01'").run()).toThrow()
    expect(() => db.prepare("UPDATE show_seats SET booking_id = 'booking-1' WHERE show_id = 'show-02'").run()).toThrow()
    expect(() => db.prepare("UPDATE show_seats SET hold_id = 'hold-1', booking_id = 'booking-1' WHERE show_id = 'show-01'").run()).toThrow()
    expect(db.prepare('SELECT COUNT(*) AS count FROM show_seats WHERE hold_id IS NOT NULL OR booking_id IS NOT NULL').get()?.count).toBe(0)
  })

  it('upgrades a populated v1 database without changing domain data', () => {
    // Reconstruct the previously deployed v1 schema, preserving its seeded data.
    db.exec('DROP TABLE sessions; DELETE FROM migrations WHERE version = 2;')
    const before = db.prepare('SELECT * FROM users ORDER BY id').all()
    migrate(db)
    migrate(db)
    expect(db.prepare('SELECT * FROM users ORDER BY id').all()).toEqual(before)
    expect(db.prepare('SELECT COUNT(*) AS count FROM shows').get()?.count).toBe(50)
    expect(db.prepare('SELECT version FROM migrations ORDER BY version').all())
      .toEqual([{ version: 1 }, { version: 2 }])
    expect(() => db.prepare("INSERT INTO sessions VALUES ('hash', 'missing', 0, 1)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO sessions VALUES ('hash', 'user-alice', 1, 1)").run()).toThrow()
    db.prepare("INSERT INTO sessions VALUES ('hash', 'user-alice', 0, 1)").run()
    expect(() => db.prepare("INSERT INTO sessions VALUES ('hash', 'user-bob', 0, 1)").run()).toThrow()
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('rolls back a failed seed and allows retry', () => {
    db.close()
    db = openDatabase(join(directory, 'failed-seed.sqlite'))
    migrate(db)
    db.exec("CREATE TRIGGER reject_show BEFORE INSERT ON shows BEGIN SELECT RAISE(ABORT, 'test failure'); END")
    expect(() => seed(db, clock)).toThrow('test failure')
    for (const table of ['users', 'venues', 'seats', 'shows', 'show_seats', 'seed_runs']) {
      expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count).toBe(0)
    }
    db.exec('DROP TRIGGER reject_show')
    seed(db, clock)
    expect(db.prepare('SELECT COUNT(*) AS count FROM shows').get()?.count).toBe(50)
  })

  it('returns independent Date objects from the fake clock', () => {
    clock.now().setUTCFullYear(1990)
    expect(clock.now().toISOString()).toBe('2030-01-01T23:59:00.000Z')
    clock.advance(60_000)
    expect(clock.now().toISOString()).toBe('2030-01-02T00:00:00.000Z')
  })
})
