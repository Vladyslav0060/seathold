import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { writeTransaction } from './database.js'

const schema = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL
  ) STRICT;
  CREATE TABLE venues (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL
  ) STRICT;
  CREATE TABLE shows (
    id TEXT PRIMARY KEY NOT NULL,
    venue_id TEXT NOT NULL REFERENCES venues(id),
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('concert', 'theatre', 'cinema')),
    city TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    UNIQUE (id, venue_id)
  ) STRICT;
  CREATE TABLE seats (
    id TEXT PRIMARY KEY NOT NULL,
    venue_id TEXT NOT NULL REFERENCES venues(id),
    row_number INTEGER NOT NULL CHECK (row_number BETWEEN 1 AND 10),
    seat_number INTEGER NOT NULL CHECK (seat_number BETWEEN 1 AND 10),
    UNIQUE (venue_id, row_number, seat_number),
    UNIQUE (id, venue_id)
  ) STRICT;
  CREATE TABLE holds (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id),
    show_id TEXT NOT NULL REFERENCES shows(id),
    status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'confirmed')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
    UNIQUE (id, show_id),
    UNIQUE (id, user_id, show_id)
  ) STRICT;
  CREATE TABLE bookings (
    id TEXT PRIMARY KEY NOT NULL,
    hold_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id),
    show_id TEXT NOT NULL REFERENCES shows(id),
    booked_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status = 'confirmed'),
    FOREIGN KEY (hold_id, user_id, show_id) REFERENCES holds(id, user_id, show_id),
    UNIQUE (id, show_id)
  ) STRICT;
  CREATE TABLE show_seats (
    show_id TEXT NOT NULL,
    seat_id TEXT NOT NULL,
    venue_id TEXT NOT NULL,
    hold_id TEXT,
    booking_id TEXT,
    PRIMARY KEY (show_id, seat_id),
    FOREIGN KEY (show_id, venue_id) REFERENCES shows(id, venue_id),
    FOREIGN KEY (seat_id, venue_id) REFERENCES seats(id, venue_id),
    FOREIGN KEY (hold_id, show_id) REFERENCES holds(id, show_id),
    FOREIGN KEY (booking_id, show_id) REFERENCES bookings(id, show_id),
    CHECK (hold_id IS NULL OR booking_id IS NULL)
  ) STRICT;
  CREATE INDEX show_seats_hold ON show_seats(hold_id);
  CREATE INDEX show_seats_booking ON show_seats(booking_id);
  CREATE INDEX bookings_owner ON bookings(user_id);
  CREATE TABLE seed_runs (id TEXT PRIMARY KEY NOT NULL) STRICT;
`

export function migrate(db: DatabaseSync): void {
  writeTransaction(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY) STRICT')
    if (!db.prepare('SELECT version FROM migrations WHERE version = 1').get()) {
      db.exec(schema)
      db.prepare('INSERT INTO migrations (version) VALUES (1)').run()
    }
    if (!db.prepare('SELECT version FROM migrations WHERE version = 2').get()) {
      db.exec(`
        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id),
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
        ) STRICT;
      `)
      db.prepare('INSERT INTO migrations (version) VALUES (2)').run()
    }
  })

  migrateHolds(db)

  writeTransaction(db, () => {
    if (db.prepare('SELECT version FROM migrations WHERE version = 4').get()) return
    db.exec(`
      ALTER TABLE show_seats ADD COLUMN ticket_token TEXT
        CHECK (ticket_token IS NULL OR booking_id IS NOT NULL);
      CREATE UNIQUE INDEX show_seats_ticket_token ON show_seats(ticket_token);
    `)
    const sold = db.prepare(`SELECT show_id, seat_id FROM show_seats
      WHERE booking_id IS NOT NULL ORDER BY show_id, seat_id`).all() as { show_id: string; seat_id: string }[]
    const assignToken = db.prepare('UPDATE show_seats SET ticket_token = ? WHERE show_id = ? AND seat_id = ?')
    for (const seat of sold) {
      assignToken.run(randomBytes(32).toString('base64url'), seat.show_id, seat.seat_id)
    }
    db.prepare('INSERT INTO migrations (version) VALUES (4)').run()
  })
}

function migrateHolds(db: DatabaseSync) {
  // Rebuilding a referenced table requires disabling foreign keys outside the transaction.
  // Validate all references before committing and restore enforcement even on failure.
  if (db.prepare('SELECT version FROM migrations WHERE version = 3').get()) return
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get()?.foreign_keys === 1
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    writeTransaction(db, () => {
      if (db.prepare('SELECT version FROM migrations WHERE version = 3').get()) return
      db.exec(`
        CREATE TABLE holds_v3 (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id),
          show_id TEXT NOT NULL REFERENCES shows(id),
          status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'confirmed', 'cancelled')),
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
          UNIQUE (id, show_id),
          UNIQUE (id, user_id, show_id)
        ) STRICT;
        INSERT INTO holds_v3 SELECT id, user_id, show_id, status, created_at, expires_at FROM holds;
        DROP TABLE holds;
        ALTER TABLE holds_v3 RENAME TO holds;
      `)
      if (db.prepare('PRAGMA foreign_key_check').all().length) {
        throw new Error('Hold migration violates foreign key constraints')
      }
      db.prepare('INSERT INTO migrations (version) VALUES (3)').run()
    })
  } finally {
    if (foreignKeys) db.exec('PRAGMA foreign_keys = ON')
  }
}
