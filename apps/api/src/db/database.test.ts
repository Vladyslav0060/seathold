import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scryptSync } from 'node:crypto'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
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

  function restoreV4Shows() {
    // Reconstruct the original catalogue with its deployed v4 type constraint.
    db.exec(`PRAGMA foreign_keys = OFF;
      CREATE TABLE shows_v4 (
        id TEXT PRIMARY KEY NOT NULL,
        venue_id TEXT NOT NULL REFERENCES venues(id),
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('concert', 'theatre', 'cinema')),
        city TEXT NOT NULL,
        starts_at INTEGER NOT NULL,
        UNIQUE (id, venue_id)
      ) STRICT;
      INSERT INTO shows_v4
        SELECT id, venue_id,
          CASE WHEN type = 'sport' THEN replace(name, 'Sports Match', 'Movie Night')
               WHEN type = 'stand-up' THEN replace(name, 'Comedy Night', 'Movie Night')
               ELSE name END,
          CASE WHEN type IN ('sport', 'stand-up') THEN 'cinema' ELSE type END,
          city, starts_at
        FROM shows ORDER BY rowid;
      DROP TABLE shows;
      ALTER TABLE shows_v4 RENAME TO shows;
      DELETE FROM migrations WHERE version = 5;
      PRAGMA foreign_keys = ON;
    `)
  }

  function restoreV3Seats() {
    restoreV4Shows()
    db.exec(`DROP INDEX show_seats_ticket_token;
      ALTER TABLE show_seats DROP COLUMN ticket_token;
      DELETE FROM migrations WHERE version = 4;
    `)
  }

  function restoreV2Holds() {
    restoreV3Seats()
    // Reconstruct the deployed table including its original status constraint.
    db.exec(`PRAGMA foreign_keys = OFF;
      CREATE TABLE holds_v2 (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id),
        show_id TEXT NOT NULL REFERENCES shows(id),
        status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'confirmed')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
        UNIQUE (id, show_id),
        UNIQUE (id, user_id, show_id)
      ) STRICT;
      INSERT INTO holds_v2 SELECT * FROM holds;
      DROP TABLE holds;
      ALTER TABLE holds_v2 RENAME TO holds;
      DELETE FROM migrations WHERE version = 3;
      PRAGMA foreign_keys = ON;
    `)
  }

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
    expect(db.prepare('SELECT DISTINCT type FROM shows ORDER BY type').all())
      .toEqual([{ type: 'concert' }, { type: 'sport' }, { type: 'stand-up' }, { type: 'theatre' }])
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
    expect(() => db.prepare("UPDATE shows SET type = 'cinema' WHERE id = 'show-01'").run()).toThrow()
    expect(() => db.prepare("UPDATE shows SET venue_id = 'missing' WHERE id = 'show-01'").run()).toThrow()
    expect(() => db.prepare("INSERT INTO users VALUES ('other', 'ALICE@example.com', 'hash')").run()).toThrow()
    expect(() => db.prepare("INSERT INTO seats VALUES ('other', 'venue-1', 1, 1)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO seats VALUES ('other', 'venue-1', 11, 1)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO show_seats (show_id, seat_id, venue_id) VALUES ('show-01', 'missing', 'venue-1')").run()).toThrow()
    expect(() => db.prepare("INSERT INTO show_seats (show_id, seat_id, venue_id) VALUES ('show-01', 'seat-1-1', 'venue-1')").run()).toThrow()
    expect(() => db.exec("UPDATE show_seats SET ticket_token = 'invalid' WHERE show_id = 'show-01'")).toThrow()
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
    restoreV2Holds()
    db.exec('DROP TABLE sessions; DELETE FROM migrations WHERE version = 2;')
    const before = db.prepare('SELECT * FROM users ORDER BY id').all()
    migrate(db)
    migrate(db)
    expect(db.prepare('SELECT * FROM users ORDER BY id').all()).toEqual(before)
    expect(db.prepare('SELECT COUNT(*) AS count FROM shows').get()?.count).toBe(50)
    expect(db.prepare('SELECT version FROM migrations ORDER BY version').all())
      .toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }])
    expect(() => db.prepare("INSERT INTO sessions VALUES ('hash', 'missing', 0, 1)").run()).toThrow()
    expect(() => db.prepare("INSERT INTO sessions VALUES ('hash', 'user-alice', 1, 1)").run()).toThrow()
    db.prepare("INSERT INTO sessions VALUES ('hash', 'user-alice', 0, 1)").run()
    expect(() => db.prepare("INSERT INTO sessions VALUES ('hash', 'user-bob', 0, 1)").run()).toThrow()
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('upgrades a populated v2 database without losing active, expired or confirmed hold references', () => {
    restoreV2Holds()
    db.exec(`
      INSERT INTO holds VALUES
        ('active-hold', 'user-alice', 'show-01', 'active', 100, 200),
        ('expired-hold', 'user-alice', 'show-01', 'expired', 100, 200),
        ('confirmed-hold', 'user-bob', 'show-01', 'confirmed', 100, 200);
      INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
        VALUES ('booking-1', 'confirmed-hold', 'user-bob', 'show-01', 150);
      UPDATE show_seats SET hold_id = 'active-hold' WHERE show_id = 'show-01' AND seat_id = 'seat-1-1';
      UPDATE show_seats SET hold_id = 'expired-hold' WHERE show_id = 'show-01' AND seat_id = 'seat-1-2';
      UPDATE show_seats SET booking_id = 'booking-1' WHERE show_id = 'show-01' AND seat_id = 'seat-1-3';
      INSERT INTO sessions VALUES ('hash', 'user-alice', 100, 200);
    `)
    expect(() => db.prepare("UPDATE holds SET status = 'cancelled' WHERE id = 'active-hold'").run()).toThrow()
    const snapshot = () => ['users', 'shows', 'seats', 'holds', 'bookings', 'show_seats', 'sessions']
      .map(table => {
        const columns = table === 'show_seats' ? 'show_id, seat_id, venue_id, hold_id, booking_id'
          : table === 'shows' ? 'id, venue_id, city, starts_at' : '*'
        return db.prepare(`SELECT ${columns} FROM ${table} ORDER BY rowid`).all()
      })
    const before = snapshot()
    db.close()
    db = openDatabase(join(directory, 'test.sqlite'))
    migrate(db)
    migrate(db)
    expect(snapshot()).toEqual(before)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    expect(db.prepare('SELECT version FROM migrations ORDER BY version').all())
      .toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }])
    expect(() => db.prepare("UPDATE holds SET status = 'invalid' WHERE id = 'active-hold'").run()).toThrow()
    expect(() => db.prepare("UPDATE show_seats SET hold_id = 'missing' WHERE show_id = 'show-01' AND seat_id = 'seat-1-1'").run()).toThrow()
    expect(db.prepare("UPDATE holds SET status = 'cancelled' WHERE id = 'active-hold'").run().changes).toBe(1)
  })

  it('backfills unique ticket tokens for existing sold seats and preserves them after reopening', () => {
    restoreV3Seats()
    db.exec(`
      INSERT INTO holds VALUES ('paid', 'user-alice', 'show-01', 'confirmed', 100, 200),
        ('held', 'user-bob', 'show-01', 'active', 100, 200);
      INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
        VALUES ('booking-1', 'paid', 'user-alice', 'show-01', 150);
      UPDATE show_seats SET booking_id = 'booking-1' WHERE show_id = 'show-01' AND seat_id IN ('seat-1-1', 'seat-1-2');
      UPDATE show_seats SET hold_id = 'held' WHERE show_id = 'show-01' AND seat_id = 'seat-1-3';
    `)
    const assignments = () => db.prepare('SELECT show_id, seat_id, hold_id, booking_id FROM show_seats ORDER BY show_id, seat_id').all()
    const tickets = () => db.prepare('SELECT seat_id, ticket_token FROM show_seats WHERE ticket_token IS NOT NULL ORDER BY seat_id').all()
    const before = assignments()
    migrate(db)
    const issued = tickets()
    expect(issued).toEqual(['seat-1-1', 'seat-1-2'].map(seat_id => ({
      seat_id, ticket_token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    })))
    expect(new Set(issued.map(ticket => ticket.ticket_token)).size).toBe(2)
    expect(assignments()).toEqual(before)
    expect(() => db.prepare("UPDATE show_seats SET ticket_token = ? WHERE show_id = 'show-01' AND seat_id = 'seat-1-2'")
      .run(issued[0].ticket_token)).toThrow()
    expect(() => db.prepare("UPDATE show_seats SET ticket_token = 'invalid' WHERE show_id = 'show-01' AND seat_id = 'seat-1-3'").run()).toThrow()
    db.close()
    db = openDatabase(join(directory, 'test.sqlite'))
    migrate(db)
    expect(tickets()).toEqual(issued)
    expect(assignments()).toEqual(before)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('rolls back the ticket migration if backfill fails and allows retry', () => {
    restoreV3Seats()
    db.exec(`
      INSERT INTO holds VALUES ('paid', 'user-alice', 'show-01', 'confirmed', 100, 200);
      INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
        VALUES ('booking-1', 'paid', 'user-alice', 'show-01', 150);
      UPDATE show_seats SET booking_id = 'booking-1' WHERE show_id = 'show-01' AND seat_id IN ('seat-1-1', 'seat-1-2');
      CREATE TRIGGER reject_ticket_backfill BEFORE UPDATE ON show_seats
        WHEN OLD.seat_id = 'seat-1-2' AND OLD.booking_id IS NOT NULL
        BEGIN SELECT RAISE(ABORT, 'test backfill failure'); END;
    `)
    expect(() => migrate(db)).toThrow('test backfill failure')
    expect(db.prepare('SELECT version FROM migrations WHERE version = 4').get()).toBeUndefined()
    expect(db.prepare("SELECT name FROM pragma_table_info('show_seats') WHERE name = 'ticket_token'").get()).toBeUndefined()
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'show_seats_ticket_token'").get()).toBeUndefined()
    expect(db.prepare("SELECT COUNT(*) AS count FROM show_seats WHERE booking_id = 'booking-1'").get()).toEqual({ count: 2 })
    db.exec('DROP TRIGGER reject_ticket_backfill')
    migrate(db)
    expect(db.prepare('SELECT COUNT(*) AS count FROM show_seats WHERE ticket_token IS NOT NULL').get()).toEqual({ count: 2 })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('upgrades a populated v4 catalogue while preserving reservations and issued tickets', () => {
    const catalogue = () => db.prepare('SELECT * FROM shows ORDER BY id').all()
    const expected = catalogue()
    restoreV4Shows()
    db.exec(`
      INSERT INTO holds VALUES
        ('held', 'user-alice', 'show-03', 'active', 100, 200),
        ('paid', 'user-bob', 'show-06', 'confirmed', 100, 200),
        ('expired', 'user-alice', 'show-03', 'expired', 100, 200),
        ('cancelled', 'user-alice', 'show-06', 'cancelled', 100, 200);
      INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
        VALUES ('booking-1', 'paid', 'user-bob', 'show-06', 150);
      UPDATE show_seats SET hold_id = 'held' WHERE show_id = 'show-03' AND seat_id = 'seat-1-1';
      UPDATE show_seats SET hold_id = 'expired' WHERE show_id = 'show-03' AND seat_id = 'seat-1-2';
      UPDATE show_seats SET booking_id = 'booking-1',
        ticket_token = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
        WHERE show_id = 'show-06' AND seat_id = 'seat-1-1';
      UPDATE show_seats SET booking_id = 'booking-1',
        ticket_token = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
        WHERE show_id = 'show-06' AND seat_id = 'seat-1-2';
      INSERT INTO sessions VALUES ('hash', 'user-bob', 100, 200);
    `)
    const snapshot = () => ['users', 'venues', 'seats', 'holds', 'bookings', 'show_seats', 'sessions', 'seed_runs']
      .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
    const before = snapshot()
    expect(() => db.exec("UPDATE shows SET type = 'sport' WHERE id = 'show-03'")).toThrow()
    migrate(db)
    db.close()
    db = openDatabase(join(directory, 'test.sqlite'))
    migrate(db)
    clock.advance(90 * 86_400_000)
    seed(db, clock)
    expect(catalogue()).toEqual(expected)
    expect(snapshot()).toEqual(before)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    expect(() => db.exec("UPDATE shows SET type = 'cinema' WHERE id = 'show-03'")).toThrow()
    db.exec("INSERT INTO venues VALUES ('venue-2', 'Other venue')")
    expect(() => db.exec("UPDATE shows SET venue_id = 'venue-2' WHERE id = 'show-03'")).toThrow()
    expect(db.prepare('SELECT version FROM migrations ORDER BY version').all())
      .toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }])
  })

  it.each([2, 4])('serializes competing migrations from v%i across independent connections', async version => {
    if (version === 2) restoreV2Holds()
    else restoreV4Shows()
    db.exec(`
      INSERT INTO holds VALUES ('held', 'user-alice', 'show-01', 'active', 100, 200);
      UPDATE show_seats SET hold_id = 'held' WHERE show_id = 'show-01' AND seat_id = 'seat-1-1';
      INSERT INTO holds VALUES ('paid', 'user-bob', 'show-01', 'confirmed', 100, 200);
      INSERT INTO bookings (id, hold_id, user_id, show_id, booked_at)
        VALUES ('booking-1', 'paid', 'user-bob', 'show-01', 150);
      UPDATE show_seats SET booking_id = 'booking-1' WHERE show_id = 'show-01' AND seat_id = 'seat-1-2';
    `)
    const issuedTicket = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    if (version === 4) {
      db.prepare("UPDATE show_seats SET ticket_token = ? WHERE booking_id = 'booking-1'").run(issuedTicket)
    }
    const workers: Worker[] = []
    const barrier = new Int32Array(new SharedArrayBuffer(4))
    try {
      for (let index = 0; index < 2; index++) {
        workers.push(new Worker(`
          const { parentPort, workerData } = require('node:worker_threads')
          async function upgrade() {
            const { tsImport } = await import('tsx/esm/api')
            const { openDatabase } = await tsImport(workerData.database, workerData.database)
            const { migrate } = await tsImport(workerData.schema, workerData.schema)
            const db = openDatabase(workerData.path)
            try {
              parentPort.postMessage('ready')
              Atomics.wait(workerData.barrier, 0, 0)
              migrate(db)
              parentPort.postMessage({ foreignKeys: db.prepare('PRAGMA foreign_keys').get().foreign_keys,
                ticket: db.prepare("SELECT ticket_token FROM show_seats WHERE booking_id = 'booking-1'").get().ticket_token })
            } finally { db.close() }
          }
          upgrade()
        `, {
          eval: true, execArgv: [], workerData: {
            database: new URL('./database.ts', import.meta.url).href,
            schema: new URL('./schema.ts', import.meta.url).href,
            path: join(directory, 'test.sqlite'), barrier,
          },
        }))
      }
      expect(await Promise.all(workers.map(worker => once(worker, 'message')))).toEqual([['ready'], ['ready']])
      const done = Promise.all(workers.map(worker => once(worker, 'message')))
      Atomics.store(barrier, 0, 1)
      Atomics.notify(barrier, 0)
      const results = (await done).flat()
      const ticket = db.prepare("SELECT ticket_token FROM show_seats WHERE booking_id = 'booking-1'").get()?.ticket_token
      expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/)
      if (version === 4) expect(ticket).toBe(issuedTicket)
      expect(results).toEqual([{ foreignKeys: 1, ticket }, { foreignKeys: 1, ticket }])
      expect(db.prepare('SELECT version FROM migrations ORDER BY version').all())
        .toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }])
      expect(db.prepare('SELECT id, status FROM holds ORDER BY id').all()).toEqual([
        { id: 'held', status: 'active' }, { id: 'paid', status: 'confirmed' },
      ])
      expect(db.prepare('SELECT seat_id FROM show_seats WHERE hold_id = ?').all('held'))
        .toEqual([{ seat_id: 'seat-1-1' }])
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally { await Promise.all(workers.map(worker => worker.terminate())) }
  }, 15_000)

  it('rolls back v3 migration on invalid references and re-enables foreign keys', () => {
    restoreV2Holds()
    db.exec(`PRAGMA foreign_keys = OFF;
      UPDATE show_seats SET hold_id = 'missing' WHERE show_id = 'show-01' AND seat_id = 'seat-1-1';
      PRAGMA foreign_keys = ON;
    `)
    expect(() => migrate(db)).toThrow('Hold migration violates foreign key constraints')
    expect(db.prepare('SELECT version FROM migrations ORDER BY version').all()).toEqual([{ version: 1 }, { version: 2 }])
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'holds_v3'").get()).toBeUndefined()
    db.exec("UPDATE show_seats SET hold_id = NULL WHERE hold_id = 'missing'")
    migrate(db)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it.each([0, 1])('rolls back v5 migration on invalid references and restores foreign_keys=%i', foreignKeys => {
    restoreV4Shows()
    const before = db.prepare('SELECT * FROM shows ORDER BY id').all()
    db.exec(`PRAGMA foreign_keys = OFF;
      INSERT INTO holds VALUES ('orphan', 'user-alice', 'missing', 'active', 100, 200);
      PRAGMA foreign_keys = ${foreignKeys};
    `)
    expect(() => migrate(db)).toThrow('Show migration violates foreign key constraints')
    expect(db.prepare('SELECT version FROM migrations WHERE version = 5').get()).toBeUndefined()
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'shows_v5'").get()).toBeUndefined()
    expect(db.prepare('SELECT * FROM shows ORDER BY id').all()).toEqual(before)
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: foreignKeys })
    db.exec("DELETE FROM holds WHERE id = 'orphan'")
    migrate(db)
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: foreignKeys })
    expect(db.prepare("SELECT type, name FROM shows WHERE id = 'show-03'").get())
      .toEqual({ type: 'sport', name: 'Sports Match 3' })
    expect(db.prepare("SELECT type, name FROM shows WHERE id = 'show-06'").get())
      .toEqual({ type: 'stand-up', name: 'Comedy Night 6' })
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
